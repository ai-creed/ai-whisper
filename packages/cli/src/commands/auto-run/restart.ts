import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { countEvents, deriveRunState, inLimitWait, rawOutcome } from "../../auto-run/run-state.js";
import {
	appendRunEvent,
	patchRunRecord,
	readRunEvents,
	resolveRun,
	type RunRecord,
} from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { observeRun } from "../../auto-run/wait.js";
import { getSharedSqlitePath } from "../../runtime/state-root.js";

const RESUMABLE_STATUSES: readonly string[] = ["running", "paused"];
const KILL_GRACE_MS = 15_000;
const KILL_POLL_MS = 250;

export async function runAutoRunRestart(input: {
	run: string;
	reader: StateReader;
	nowMs: number;
	isHostAlive(h: RunRecord["host"]): boolean;
	killHost(host: NonNullable<RunRecord["host"]>): Promise<void>;
	killStrayMounts(record: RunRecord): Promise<void>;
	launchHost(runId: string, mode: "restart"): void;
}): Promise<string> {
	const record = resolveRun(input.run);
	const observation = observeRun(record.runId, input);
	const raw = rawOutcome(observation);
	if (raw?.outcome !== "pair_lost" && raw?.outcome !== "stalled") {
		throw new Error(
			`auto-run ${record.name} is ${deriveRunState(observation)}; restart applies to a lost or stalled pair.`,
		);
	}

	const collab = input.reader.readCollabForWorkspace(record.worktree);
	if (collab === null || collab.collabId !== record.collabId || collab.status !== "active") {
		throw new Error(
			`auto-run ${record.name}: its collab ${record.collabId ?? "(none)"} is no longer active, so its workflow cannot be continued. Park it for the operator.`,
		);
	}

	if (record.workflowId === null) {
		throw new Error(
			`auto-run ${record.name} has no workflow to continue. Park it for the operator.`,
		);
	}

	if (record.host && input.isHostAlive(record.host)) await input.killHost(record.host);
	await input.killStrayMounts(record);

	const events = readRunEvents(record.runId);
	const limitWait = inLimitWait(events);
	const status = observation.workflow?.status ?? "none";
	const resume = RESUMABLE_STATUSES.includes(status) || (status === "halted" && limitWait);
	const at = new Date(input.nowMs).toISOString();
	if (limitWait) appendRunEvent(record.runId, { at, type: "limit_wait_abandoned" });
	appendRunEvent(record.runId, {
		at,
		type: "restart",
		resume,
		workflowWas: status,
		reason: raw.outcome === "stalled" ? "stalled" : "pair lost",
	});
	patchRunRecord(record.runId, { host: null });
	input.launchHost(record.runId, "restart");

	const count = countEvents(readRunEvents(record.runId), "restart");
	return `Restarted auto-run ${record.name} (restart ${count}).`;
}

interface ProcessDeps {
	signal(pid: number, signal: NodeJS.Signals): void;
	now(): number;
	sleep(ms: number): Promise<void>;
}

const realProcessDeps: ProcessDeps = {
	signal: (pid, signal) => {
		try {
			process.kill(pid, signal);
		} catch {
			// Already gone.
		}
	},
	now: () => Date.now(),
	sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** SIGTERM, wait up to 15 s, then SIGKILL; each signal only while `isOurs` still holds for the pid. */
async function terminate(pid: number, isOurs: () => boolean, deps: ProcessDeps): Promise<void> {
	if (!isOurs()) return;
	deps.signal(pid, "SIGTERM");
	const deadline = deps.now() + KILL_GRACE_MS;
	while (isOurs() && deps.now() < deadline) await deps.sleep(KILL_POLL_MS);
	if (isOurs()) deps.signal(pid, "SIGKILL");
}

/** Ends an old run host, signalling it only while its pid and start time still match the record. */
export async function killRunHost(
	host: NonNullable<RunRecord["host"]>,
	isHostAlive: (host: RunRecord["host"]) => boolean,
	deps: ProcessDeps = realProcessDeps,
): Promise<void> {
	await terminate(host.pid, () => isHostAlive(host), deps);
}

export interface MountKillDeps extends ProcessDeps {
	/** The pids the collab recorded for its mounted sessions. */
	readMountPids(collabId: string): number[];
	/** The pid's command line, or null when no such process exists. */
	commandOf(pid: number): string | null;
}

function readMountPidsFromDb(collabId: string): number[] {
	const sqlitePath = getSharedSqlitePath();
	if (!existsSync(sqlitePath)) return [];
	const db = new Database(sqlitePath, { readonly: true, fileMustExist: true });
	try {
		db.pragma("busy_timeout = 2000");
		return (
			db
				.prepare(
					"SELECT pid FROM session_attachment WHERE collab_id = ? AND attachment_kind = 'mounted' AND pid IS NOT NULL",
				)
				.all(collabId) as Array<{ pid: number }>
		).map((row) => row.pid);
	} finally {
		db.close();
	}
}

function commandOf(pid: number): string | null {
	try {
		return (
			execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
			}).trim() || null
		);
	} catch {
		return null;
	}
}

/**
 * Ends the mounts the run's collab still records. The collab stores each mount's pid (without a start
 * time), so a pid is signalled only while its command line is a `collab mount` for this worktree.
 */
export async function killRecordedMounts(
	record: RunRecord,
	deps: MountKillDeps = { ...realProcessDeps, readMountPids: readMountPidsFromDb, commandOf },
): Promise<void> {
	if (record.collabId === null) return;
	const isMountOfRun = (pid: number): boolean => {
		const command = deps.commandOf(pid);
		if (command === null || !command.includes("collab mount")) return false;
		// The exact argument: a sibling worktree whose path starts with this one must not match.
		const workspace = `--workspace ${record.worktree}`;
		return command.endsWith(workspace) || command.includes(`${workspace} `);
	};
	await Promise.all(
		deps.readMountPids(record.collabId).map((pid) => terminate(pid, () => isMountOfRun(pid), deps)),
	);
}
