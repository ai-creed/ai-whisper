import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import * as pty from "node-pty";
import { ensureNodePtySpawnHelperExecutable } from "@ai-whisper/shared";
import { isolatedTicks, runAutoRunHost, type HostPty } from "../../auto-run/host.js";
import { createLimitController } from "../../auto-run/limit-controller.js";
import { MOUNT_SCREEN } from "../../auto-run/mount-screen.js";
import { createPermissionController } from "../../auto-run/permission-controller.js";
import {
	isRunId,
	readRunEvents,
	readRunRecord,
	runDir,
	type AutoRunAgent,
} from "../../auto-run/run-store.js";
import { createStateReader } from "../../auto-run/state-reader.js";
import { rebuildTimeline } from "../../auto-run/timeline.js";
import { grantFolderTrust } from "../../auto-run/trust.js";
import { getLiveSessionBrokerTempRoot } from "../../runtime/paths.js";
import { connectToWorkspaceBroker } from "../../runtime/broker-connect.js";
import { readProcessStartTime } from "../../runtime/process-start-time.js";
import { runWorkflowHaltForRecovery } from "../workflow/halt-for-recovery.js";
import { runWorkflowPause } from "../workflow/pause.js";
import { runWorkflowResume } from "../workflow/resume.js";

const WHISPER_TIMEOUT_MS = 60_000;

const require = createRequire(import.meta.url);

export interface SpawnMountCollaborators {
	ensureSpawnHelper: typeof ensureNodePtySpawnHelperExecutable;
	spawn: typeof pty.spawn;
}

const defaultSpawnMountCollaborators: SpawnMountCollaborators = {
	ensureSpawnHelper: ensureNodePtySpawnHelperExecutable,
	spawn: pty.spawn,
};

export function spawnMount(
	agent: AutoRunAgent,
	cwd: string,
	env: NodeJS.ProcessEnv,
	collaborators: SpawnMountCollaborators = defaultSpawnMountCollaborators,
): HostPty {
	// An install can leave node-pty's spawn-helper without its execute bit; every spawn then fails.
	collaborators.ensureSpawnHelper({
		unixTerminalPath: require.resolve("node-pty/lib/unixTerminal.js"),
	});
	const term = collaborators.spawn(
		process.execPath,
		[process.argv[1]!, "collab", "mount", agent, "--workspace", cwd],
		{ name: "xterm-color", ...MOUNT_SCREEN, cwd, env: env as Record<string, string> },
	);
	return {
		write: (data) => term.write(data),
		onData: (cb) => void term.onData(cb),
		onExit: (cb) => void term.onExit(({ exitCode }) => cb({ exitCode })),
		kill: (signal) => term.kill(signal),
	};
}

export function runWhisper(
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): { exitCode: number; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [process.argv[1]!, ...args], {
		cwd,
		env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: WHISPER_TIMEOUT_MS,
	});
	return {
		exitCode: result.status ?? 1,
		stdout: result.stdout ?? "",
		stderr: `${result.stderr ?? ""}${result.error ? result.error.message : ""}`,
	};
}

function runSetup(command: string, cwd: string): { exitCode: number; output: string } {
	const result = spawnSync(command, { cwd, shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	return {
		exitCode: result.status ?? 1,
		output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? result.error.message : ""}`,
	};
}

/**
 * A signal without a `stopped` event (`auto-run restart` replacing this host) keeps the collab; `auto-run
 * stop` records its event before it signals, so its stop still stops the collab.
 */
export function stopKeepsCollabFor(runId: string): boolean {
	return !readRunEvents(runId).some((event) => event.type === "stopped");
}

/** Runs `fn` against the broker of the worktree's collab and always releases the handle. */
async function withWorktreeBroker(
	worktree: string,
	fn: (broker: Awaited<ReturnType<typeof connectToWorkspaceBroker>>["broker"]) => Promise<unknown>,
): Promise<void> {
	const { broker } = await connectToWorkspaceBroker({ cwd: worktree });
	try {
		await fn(broker);
	} finally {
		await broker.stop();
	}
}

/** A positive whole number of milliseconds from a test-only variable, or undefined. */
function testOverrideMs(value: string | undefined): number | undefined {
	const ms = Number(value);
	return value && Number.isInteger(ms) && ms > 0 ? ms : undefined;
}

/** Entry point of the detached run host. Returns 0 when the run ended in done, canceled or stopped. */
export async function runAutoRunHostCommand(
	runId: string,
	opts: { restart?: boolean } = {},
): Promise<number> {
	if (!isRunId(runId)) throw new Error(`Invalid auto-run id: ${JSON.stringify(runId)}`);
	// The host must outlive the terminal of the supervisor that launched it.
	process.on("SIGHUP", () => undefined);
	let stopRequested = false;
	process.on("SIGTERM", () => {
		stopRequested = true;
	});

	mkdirSync(runDir(runId), { recursive: true });
	const logPath = join(runDir(runId), "host.log");
	const log = (line: string): void => {
		appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`);
	};

	log(`host ${process.pid} ${opts.restart ? "restarting" : "starting"} run ${runId}`);
	const reader = createStateReader();
	const worktree = (): string => {
		const record = readRunRecord(runId);
		if (!record) throw new Error(`No auto-run record for ${runId}`);
		return record.worktree;
	};
	const hasStoppedEvent = (): boolean =>
		readRunEvents(runId).some((event) => event.type === "stopped");
	const resumeWorkflow = (workflowId: string, message?: string): Promise<void> =>
		withWorktreeBroker(worktree(), (broker) =>
			runWorkflowResume({
				broker,
				workflowId,
				now: new Date().toISOString(),
				...(message !== undefined ? { message } : {}),
			}),
		);
	const haltForRecovery = (workflowId: string, reason: string): Promise<void> =>
		withWorktreeBroker(worktree(), (broker) =>
			runWorkflowHaltForRecovery({ broker, workflowId, reason, now: new Date().toISOString() }),
		);
	const nudgeAfterMs = testOverrideMs(process.env.AUTO_RUN_TEST_LIMIT_NUDGE_MS);
	const resetAfterMs = testOverrideMs(process.env.AUTO_RUN_TEST_LIMIT_RESET_MS);
	const limits = createLimitController({
		runId,
		now: () => Date.now(),
		pauseWorkflow: (workflowId) =>
			withWorktreeBroker(worktree(), (broker) =>
				runWorkflowPause({ broker, workflowId, now: new Date().toISOString() }),
			),
		resumeWorkflow,
		haltForRecovery,
		lastHandbackAt: (workflowId) => reader.readLastHandbackAt(workflowId),
		log,
		...(nudgeAfterMs !== undefined ? { nudgeAfterMs } : {}),
		...(resetAfterMs !== undefined ? { resetAfterMs } : {}),
	});
	const permissions = createPermissionController({
		runId,
		now: () => Date.now(),
		haltForRecovery,
		lastTurnChangeAt: (workflowId) => reader.readLastTurnChangeAt(workflowId),
		log,
	});
	try {
		const exit = await runAutoRunHost({
			runId,
			spawnMount,
			runWhisper,
			runSetup,
			grantTrust: (paths) => grantFolderTrust(paths),
			brokerTempRoot: getLiveSessionBrokerTempRoot(),
			reader,
			onRebuildTimeline: (id) => rebuildTimeline(id, { reader }),
			now: () => Date.now(),
			sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
			env: process.env,
			hostIdentity: { pid: process.pid, startTime: readProcessStartTime(process.pid) ?? "" },
			// `auto-run stop` before the host recorded its pid sends no signal; its event still counts.
			shouldStop: () => stopRequested || hasStoppedEvent(),
			stopKeepsCollab: () => stopKeepsCollabFor(runId),
			mode: opts.restart ? "restart" : "start",
			onOutput: (agent, chunk) => limits.feed(agent, chunk),
			onTick: isolatedTicks(
				[
					{ name: "limit controller", tick: (ctx) => limits.tick(ctx) },
					{ name: "permission controller", tick: (ctx) => permissions.tick(ctx) },
				],
				log,
			),
			haltForRecovery,
			resumeWorkflow,
		});
		log(`host exited: ${exit}`);
		return exit === "done" || exit === "canceled" || exit === "stopped" ? 0 : 1;
	} catch (error) {
		log(`host failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
		return 1;
	}
}
