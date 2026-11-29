import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import * as pty from "node-pty";
import { runAutoRunHost, type HostPty } from "../../auto-run/host.js";
import { readRunEvents, runDir, type AutoRunAgent } from "../../auto-run/run-store.js";
import { createStateReader } from "../../auto-run/state-reader.js";
import { rebuildTimeline } from "../../auto-run/timeline.js";
import { grantFolderTrust } from "../../auto-run/trust.js";
import { readProcessStartTime } from "../../runtime/process-start-time.js";

const WHISPER_TIMEOUT_MS = 60_000;

function spawnMount(agent: AutoRunAgent, cwd: string, env: NodeJS.ProcessEnv): HostPty {
	const term = pty.spawn(
		process.execPath,
		[process.argv[1]!, "collab", "mount", agent, "--workspace", cwd],
		{ name: "xterm-color", cols: 120, rows: 40, cwd, env: env as Record<string, string> },
	);
	return {
		write: (data) => term.write(data),
		onData: (cb) => void term.onData(cb),
		onExit: (cb) => void term.onExit(({ exitCode }) => cb({ exitCode })),
		kill: (signal) => term.kill(signal),
	};
}

function runWhisper(
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): { exitCode: number; stdout: string } {
	try {
		const stdout = execFileSync(process.execPath, [process.argv[1]!, ...args], {
			cwd,
			env,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: WHISPER_TIMEOUT_MS,
		});
		return { exitCode: 0, stdout };
	} catch (error) {
		const failed = error as { status?: number | null; stdout?: string | null };
		return { exitCode: failed.status ?? 1, stdout: failed.stdout ?? "" };
	}
}

function runSetup(command: string, cwd: string): { exitCode: number; output: string } {
	const result = spawnSync(command, { cwd, shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	return {
		exitCode: result.status ?? 1,
		output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? result.error.message : ""}`,
	};
}

/** Entry point of the detached run host. Returns 0 when the run ended in done, canceled or stopped. */
export async function runAutoRunHostCommand(runId: string): Promise<number> {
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

	log(`host ${process.pid} starting run ${runId}`);
	const reader = createStateReader();
	try {
		const exit = await runAutoRunHost({
			runId,
			spawnMount,
			runWhisper,
			runSetup,
			grantTrust: (paths) => grantFolderTrust(paths),
			reader,
			onRebuildTimeline: (id) => void rebuildTimeline(id, { reader }),
			now: () => Date.now(),
			sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
			env: process.env,
			hostIdentity: { pid: process.pid, startTime: readProcessStartTime(process.pid) ?? "" },
			// `auto-run stop` before the host recorded its pid sends no signal; its event still counts.
			shouldStop: () =>
				stopRequested || readRunEvents(runId).some((event) => event.type === "stopped"),
		});
		log(`host exited: ${exit}`);
		return exit === "done" || exit === "canceled" || exit === "stopped" ? 0 : 1;
	} catch (error) {
		log(`host failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
		return 1;
	}
}
