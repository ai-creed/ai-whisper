import { appendFileSync, closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { LIMIT_HALT_RESUME_MESSAGE } from "./limit-constants.js";
import { buildMountEnv } from "./mount-env.js";
import type { WorkflowSnapshot } from "./run-state.js";
import {
	appendRunEvent,
	patchRunRecord,
	readRunEvents,
	runDir,
	runWorkflowType,
	type AutoRunAgent,
	type RunEventType,
	type RunRecord,
} from "./run-store.js";
import { tolerantReader, type StateReader } from "./state-reader.js";
import { mountTrustPaths } from "./trust.js";

export interface HostPty {
	write(data: string): void;
	onData(cb: (data: string) => void): void;
	onExit(cb: (e: { exitCode: number }) => void): void;
	kill(signal?: string): void;
}

export interface HostDeps {
	runId: string;
	spawnMount(agent: AutoRunAgent, cwd: string, env: NodeJS.ProcessEnv): HostPty;
	runWhisper(
		args: string[],
		cwd: string,
		env: NodeJS.ProcessEnv,
	): { exitCode: number; stdout: string; stderr?: string };
	runSetup(command: string, cwd: string): { exitCode: number; output: string };
	grantTrust(paths: readonly string[]): void;
	/** The broker folder the mounts are handed with `--add-dir`; trusted with the worktree when given. */
	brokerTempRoot?: string;
	reader: StateReader;
	now(): number;
	sleep(ms: number): Promise<void>;
	env: NodeJS.ProcessEnv;
	hostIdentity: { pid: number; startTime: string };
	onTick?(ctx: HostTickContext): Promise<void>;
	/** Every chunk of terminal output, as it arrives. */
	onOutput?(agent: AutoRunAgent, chunk: string): void;
	/** Checked at the top of every poll and while waiting for an agent to bind. */
	shouldStop?(): boolean;
	/**
	 * Asked when `shouldStop` turns true: true when the stop did not come from `auto-run stop` (for
	 * example `auto-run restart` replacing this host). The host then exits `terminated` and keeps the
	 * collab, so the new host can mount into the collab that owns the workflow.
	 */
	stopKeepsCollab?(): boolean;
	/** Rewrites the run's timeline; called when the workflow halts and when the host exits. */
	onRebuildTimeline?(runId: string): void;
	/** `restart`: continue the recorded workflow in the recorded collab instead of starting one. */
	mode?: "start" | "restart";
	resumeWorkflow?(workflowId: string, message?: string): Promise<void>;
	haltForRecovery?(workflowId: string, reason: string): Promise<void>;
	pollMs?: number;
	bindTimeoutMs?: number;
}

export interface HostTickContext {
	record: RunRecord;
	workflow: WorkflowSnapshot | null;
	ptys: Record<AutoRunAgent, HostPty>;
	/** The last 4000 characters of that terminal's output. */
	recentOutput(agent: AutoRunAgent): string;
	lastOutputAt(agent: AutoRunAgent): number;
}

/**
 * Runs each tick in turn, each in its own try/catch: a tick that throws is logged and never skips
 * the ticks after it or ends the host loop.
 */
export function isolatedTicks(
	ticks: ReadonlyArray<{ name: string; tick: (ctx: HostTickContext) => Promise<void> | void }>,
	log: (line: string) => void,
): (ctx: HostTickContext) => Promise<void> {
	return async (ctx) => {
		for (const { name, tick } of ticks) {
			try {
				await tick(ctx);
			} catch (error) {
				log(`${name} tick failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	};
}

export type HostExit =
	| "done"
	| "canceled"
	| "setup_failed"
	| "agent_exited"
	| "stopped"
	| "terminated"
	| "restart_failed";

const DEFAULT_POLL_MS = 2000;
const DEFAULT_BIND_TIMEOUT_MS = 120_000;
const BIND_POLL_MS = 500;
const KILL_GRACE_MS = 10_000;
const KILL_POLL_MS = 200;
const RECENT_OUTPUT_CHARS = 4000;
const SETUP_OUTPUT_CHARS = 2000;
const WORKFLOW_ID_PATTERN = /Workflow started: (wf_[a-z0-9]+)/;
const RECOVERY_HALT_STATUSES: readonly string[] = ["running", "paused"];

/**
 * Exits after which the collab is stopped. After `agent_exited`, `terminated` or a thrown error the
 * collab stays active, so that a restart can mount into the collab that owns the workflow.
 */
const STOPS_COLLAB: readonly HostExit[] = ["done", "canceled", "stopped", "setup_failed"];

interface Terminal {
	pty: HostPty;
	exited: boolean;
	recent: string;
	lastOutputAt: number;
	logFd: number | null;
}

class SetupFailure extends Error {}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Restart mode: the new mounts bound a collab other than the run's. */
class ForeignCollab extends SetupFailure {}

/**
 * The run host's lifetime: setup, trust, the pair, the workflow start, then a poll loop that lasts until
 * the workflow finishes, an agent exits, or the host is asked to stop.
 */
export async function runAutoRunHost(deps: HostDeps): Promise<HostExit> {
	const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
	const bindTimeoutMs = deps.bindTimeoutMs ?? DEFAULT_BIND_TIMEOUT_MS;
	const terminals = new Map<AutoRunAgent, Terminal>();
	const mountEnv = buildMountEnv(deps.env, deps.runId);
	const shouldStop = (): boolean => deps.shouldStop?.() ?? false;
	// A bare signal keeps the collab only once it owns the run's workflow; before that nothing could
	// continue in it, so it is stopped as before.
	const stopExit = (): HostExit =>
		deps.stopKeepsCollab?.() && record.workflowId ? "terminated" : "stopped";
	const event = (type: RunEventType, fields: Record<string, unknown> = {}): void => {
		appendRunEvent(deps.runId, { at: new Date(deps.now()).toISOString(), type, ...fields });
	};

	const hostLog = (line: string): void => {
		try {
			appendFileSync(
				join(runDir(deps.runId), "host.log"),
				`${new Date(deps.now()).toISOString()} ${line}\n`,
			);
		} catch {
			// Nothing more to do.
		}
	};

	// The database is shared with other hosts, daemons and waits: a failed read is logged and counts
	// as "no data this poll", never as the end of a healthy pair.
	const reader = tolerantReader(deps.reader, (error) =>
		hostLog(`state read failed: ${errorText(error)}`),
	);

	const rebuildTimeline = (): void => {
		if (!deps.onRebuildTimeline) return;
		try {
			deps.onRebuildTimeline(deps.runId);
		} catch (error) {
			// The timeline is a report; failing to write it must never stop the host.
			hostLog(`timeline rebuild failed: ${errorText(error)}`);
		}
	};

	// Seeded from the run's earlier events, so a restarted host does not record a status twice.
	const earlierStatuses = readRunEvents(deps.runId).filter((e) => e.type === "workflow_status");
	let lastStatus: unknown = earlierStatuses.at(-1)?.status ?? null;
	const usedPhaseRunIds = new Set(earlierStatuses.map((e) => e.phaseRunId).filter(Boolean));

	/** Appends a `workflow_status` event when the status differs from the last one recorded. */
	const recordStatus = (workflow: WorkflowSnapshot): void => {
		if (workflow.status === lastStatus) return;
		lastStatus = workflow.status;
		const latest = workflow.latestPhaseRun;
		const phaseRunId =
			workflow.status === "halted" &&
			latest?.outcome === "escalated" &&
			!usedPhaseRunIds.has(latest.phaseRunId)
				? latest.phaseRunId
				: null;
		if (phaseRunId) usedPhaseRunIds.add(phaseRunId);
		event("workflow_status", {
			status: workflow.status,
			haltReason: workflow.haltReason,
			statusAt: workflow.updatedAt,
			phaseRunId,
		});
		if (workflow.status === "halted") rebuildTimeline();
	};

	let record = patchRunRecord(deps.runId, { host: deps.hostIdentity });
	event("host_started", { pid: deps.hostIdentity.pid });

	const spawnTerminal = (agent: AutoRunAgent): void => {
		const dir = runDir(deps.runId);
		mkdirSync(dir, { recursive: true });
		// The log is opened before the spawn, so nothing can throw between spawning a terminal and
		// registering it for teardown.
		const logFd = openSync(join(dir, `mount-${agent}.log`), "a");
		let pty: HostPty;
		try {
			pty = deps.spawnMount(agent, record.worktree, mountEnv);
		} catch (error) {
			closeSync(logFd);
			throw error;
		}
		const terminal: Terminal = {
			pty,
			exited: false,
			recent: "",
			lastOutputAt: deps.now(),
			logFd,
		};
		terminals.set(agent, terminal);
		pty.onData((data) => {
			terminal.recent = (terminal.recent + data).slice(-RECENT_OUTPUT_CHARS);
			terminal.lastOutputAt = deps.now();
			if (terminal.logFd !== null) writeSync(terminal.logFd, data);
			deps.onOutput?.(agent, data);
		});
		pty.onExit(() => {
			terminal.exited = true;
		});
	};

	const exitedAgent = (): AutoRunAgent | null => {
		for (const [agent, terminal] of terminals) {
			if (terminal.exited) return agent;
		}
		return null;
	};

	/**
	 * True when `agent`'s binding in `collabId` was made by a mount spawned at `spawnedAtMs` or later. A
	 * dead mount never unbinds, so a `bound` row alone may be the previous pair's; the mount that binds
	 * rewrites the row with its own session id and time.
	 */
	const boundSince = (collabId: string, agent: AutoRunAgent, spawnedAtMs: number): boolean => {
		const binding = reader.readBinding(collabId, agent);
		if (binding?.state !== "bound") return false;
		const updatedAtMs = Date.parse(binding.updatedAt);
		return !Number.isNaN(updatedAtMs) && updatedAtMs >= spawnedAtMs;
	};

	/** Resolves to the collab id once the mount of `agent` spawned at `spawnedAtMs` is bound, or null when asked to stop. */
	const waitBound = async (agent: AutoRunAgent, spawnedAtMs: number): Promise<string | null> => {
		const deadline = deps.now() + bindTimeoutMs;
		for (;;) {
			if (shouldStop()) return null;
			const gone = exitedAgent();
			if (gone) throw new SetupFailure(`${gone} mount exited before the pair was bound`);
			const collab = reader.readCollabForWorkspace(record.worktree);
			if (collab && boundSince(collab.collabId, agent, spawnedAtMs)) return collab.collabId;
			if (deps.now() >= deadline) {
				throw new SetupFailure(`${agent} mount did not bind within ${bindTimeoutMs} ms`);
			}
			await deps.sleep(Math.min(pollMs, BIND_POLL_MS));
		}
	};

	/** Starts both mounts in order; resolves to the collab id once both are bound, or null when asked to stop. */
	const startPair = async (): Promise<string | null> => {
		deps.grantTrust(
			deps.brokerTempRoot === undefined
				? [record.worktree]
				: mountTrustPaths(record.worktree, deps.brokerTempRoot),
		);
		let collabId: string | null = null;
		for (const agent of [record.implementer, record.reviewer]) {
			const spawnedAtMs = deps.now();
			spawnTerminal(agent);
			collabId = await waitBound(agent, spawnedAtMs);
			if (collabId === null) return null;
		}
		return collabId;
	};

	/** Restart mode: rejoin the recorded collab; resolves to the recorded workflow id. */
	const rejoinPair = async (): Promise<string | null> => {
		const workflowId = record.workflowId;
		if (!workflowId) throw new SetupFailure("restart has no workflow to continue");
		const collabId = await startPair();
		if (collabId === null) return null;
		if (collabId !== record.collabId) {
			throw new ForeignCollab("restart bound a different collab");
		}
		event("pair_bound", { collabId });
		return workflowId;
	};

	/** Restart mode, once the new pair is bound: brings the workflow back as the restart event decided. */
	const continueWorkflow = async (workflowId: string): Promise<void> => {
		const restart = readRunEvents(deps.runId)
			.filter((e) => e.type === "restart")
			.at(-1);
		const reason = typeof restart?.reason === "string" ? restart.reason : "pair lost";
		// Decided by what the restart saw, not the live status: a workflow that was halted may have been
		// resumed by the supervisor since, and must not be halted again.
		const status = deps.reader.readWorkflow(workflowId)?.status;
		const was = typeof restart?.workflowWas === "string" ? restart.workflowWas : null;
		if (
			was &&
			RECOVERY_HALT_STATUSES.includes(was) &&
			status &&
			RECOVERY_HALT_STATUSES.includes(status)
		) {
			if (!deps.haltForRecovery) throw new Error("restart mode needs haltForRecovery");
			await deps.haltForRecovery(workflowId, reason);
		}
		if (restart?.resume !== true) return;
		if (!deps.resumeWorkflow) throw new Error("restart mode needs resumeWorkflow");
		await deps.resumeWorkflow(
			workflowId,
			restart.workflowWas === "halted" ? LIMIT_HALT_RESUME_MESSAGE : undefined,
		);
		event("restart_resumed", { workflowId });
	};

	const startPairAndWorkflow = async (): Promise<string | null> => {
		if (record.setupCommand) {
			const setup = deps.runSetup(record.setupCommand, record.worktree);
			if (setup.exitCode !== 0) {
				throw new SetupFailure(
					`setup command exited ${setup.exitCode}: ${setup.output.slice(-SETUP_OUTPUT_CHARS)}`,
				);
			}
		}
		const collabId = await startPair();
		if (collabId === null) return null;
		record = patchRunRecord(deps.runId, { collabId });
		event("pair_bound", { collabId });

		const start = deps.runWhisper(
			[
				"workflow",
				"start",
				"--type",
				runWorkflowType(record),
				"--spec",
				join(record.worktree, record.specPath),
				"--implementer",
				record.implementer,
				"--reviewer",
				record.reviewer,
			],
			record.worktree,
			mountEnv,
		);
		const workflowId = WORKFLOW_ID_PATTERN.exec(start.stdout)?.[1];
		if (!workflowId) {
			const output = `${start.stdout}${start.stderr ?? ""}`.trim();
			throw new SetupFailure(
				`workflow start printed no workflow id (exit ${start.exitCode}): ${output.slice(-SETUP_OUTPUT_CHARS)}`,
			);
		}
		record = patchRunRecord(deps.runId, { workflowId });
		event("workflow_started", { workflowId });
		return workflowId;
	};

	const tickContext = (workflow: WorkflowSnapshot | null): HostTickContext => {
		const terminal = (agent: AutoRunAgent): Terminal => {
			const found = terminals.get(agent);
			if (!found) throw new Error(`No terminal for ${agent}`);
			return found;
		};
		return {
			record,
			workflow,
			ptys: {
				[record.implementer]: terminal(record.implementer).pty,
				[record.reviewer]: terminal(record.reviewer).pty,
			} as Record<AutoRunAgent, HostPty>,
			recentOutput: (agent) => terminal(agent).recent,
			lastOutputAt: (agent) => terminal(agent).lastOutputAt,
		};
	};

	const restarting = deps.mode === "restart";
	const run = async (): Promise<HostExit> => {
		let workflowId: string | null;
		try {
			workflowId = restarting ? await rejoinPair() : await startPairAndWorkflow();
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			// On a restart only a foreign collab is a setup failure (that collab is the one stopped).
			// Any other failure keeps the run's collab: the run reads as a lost pair and can be
			// restarted again.
			if (restarting && !(error instanceof ForeignCollab)) {
				event("restart_failed", { detail });
				return "restart_failed";
			}
			// Any error before the workflow started is a setup failure, so the collab is stopped.
			event("setup_failed", { detail });
			return "setup_failed";
		}
		if (workflowId === null) return stopExit();
		// A failure here leaves the workflow as it was and the collab active: the run reads as a lost
		// pair and can be restarted again.
		if (restarting) await continueWorkflow(workflowId);

		for (;;) {
			if (shouldStop()) return stopExit();
			// A finished workflow wins over a mount that exited in the same pass: it must stop its
			// collab and must not look restartable.
			const workflow = reader.readWorkflow(workflowId);
			if (workflow) recordStatus(workflow);
			if (workflow?.status === "done") return "done";
			if (workflow?.status === "canceled") return "canceled";
			const gone = exitedAgent();
			if (gone) {
				event("agent_exited", { agent: gone });
				return "agent_exited";
			}
			await deps.onTick?.(tickContext(workflow));
			await deps.sleep(pollMs);
		}
	};

	const killTerminals = async (): Promise<void> => {
		const kill = (terminal: Terminal, signal?: string): void => {
			try {
				terminal.pty.kill(signal);
			} catch {
				// Already gone.
			}
		};
		for (const terminal of terminals.values()) kill(terminal);
		const alive = (): Terminal[] => [...terminals.values()].filter((t) => !t.exited);
		const deadline = deps.now() + KILL_GRACE_MS;
		while (alive().length > 0 && deps.now() < deadline) await deps.sleep(KILL_POLL_MS);
		for (const terminal of alive()) kill(terminal, "SIGKILL");
		for (const terminal of terminals.values()) {
			if (terminal.logFd === null) continue;
			closeSync(terminal.logFd);
			terminal.logFd = null;
		}
	};

	let exit: HostExit | null = null;
	let failure: unknown = null;
	try {
		exit = await run();
		return exit;
	} catch (error) {
		failure = error;
		throw error;
	} finally {
		await killTerminals();
		if (exit !== null && STOPS_COLLAB.includes(exit)) {
			try {
				deps.runWhisper(["collab", "stop"], record.worktree, mountEnv);
			} catch {
				// Best effort: the run's outcome is already decided.
			}
		}
		event(
			"host_exited",
			exit !== null
				? { exit }
				: { exit: "error", error: failure instanceof Error ? failure.message : String(failure) },
		);
		rebuildTimeline();
	}
}
