import { statSync } from "node:fs";
import path from "node:path";
import { isPidAlive } from "@ai-whisper/broker";
import { readProcessStartTime } from "../runtime/process-start-time.js";
import {
	isParked,
	rawOutcome,
	type RunObservation,
	type WaitOutcome,
} from "./run-state.js";
import {
	AUTO_RUN_AGENTS,
	readRunEvents,
	readRunRecord,
	runDir,
	type RunEvent,
	type RunRecord,
} from "./run-store.js";
import { tolerantReader, type StateReader } from "./state-reader.js";

const HOST_LAUNCH_GRACE_MS = 60_000;
const DEFAULT_POLL_MS = 5000;
/** `wait` gives up, as a command error, after the database has failed every read for this long. */
const READ_FAILURE_LIMIT_MS = 5 * 60_000;

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export interface HostLiveness {
	isPidAlive(pid: number): boolean;
	readStartTime(pid: number): string | null;
}

/**
 * A null host means the run host has not recorded itself yet; it counts as
 * alive for the first minute after `launch.createdAt`, and dead afterwards
 * (or when no launch info is given).
 *
 * A live pid is this host unless a start time is readable on both sides and
 * differs: a start time that could not be read (recorded as "" or unreadable
 * now) must not turn one failed `ps` into a lost pair.
 */
export function isHostAlive(
	host: RunRecord["host"],
	deps: HostLiveness = { isPidAlive, readStartTime: readProcessStartTime },
	launch?: { createdAt: string; nowMs: number },
): boolean {
	if (host === null) {
		if (!launch) return false;
		return launch.nowMs - Date.parse(launch.createdAt) < HOST_LAUNCH_GRACE_MS;
	}
	if (!deps.isPidAlive(host.pid)) return false;
	if (host.startTime === "") return true;
	const startTime = deps.readStartTime(host.pid);
	return startTime === null || startTime === host.startTime;
}

/**
 * Strict identity, for code that sends a signal: the pid is the run's host only when the recorded
 * start time is known and equals the pid's current, readable start time. Liveness (`isHostAlive`) is
 * deliberately more lenient; a signal must never go to a pid whose identity is only assumed.
 */
export function isConfirmedHost(
	host: NonNullable<RunRecord["host"]>,
	deps: HostLiveness = { isPidAlive, readStartTime: readProcessStartTime },
): boolean {
	if (host.startTime === "" || !deps.isPidAlive(host.pid)) return false;
	const startTime = deps.readStartTime(host.pid);
	return startTime !== null && startTime === host.startTime;
}

/**
 * Whether the run's host is alive: a recorded host by `alive`; a host not recorded yet by the launch
 * grace. A restart clears the host and launches a new one, so its grace runs from the restart.
 */
export function runHostAlive(
	record: RunRecord,
	events: RunEvent[],
	nowMs: number,
	alive: (host: NonNullable<RunRecord["host"]>) => boolean,
): boolean {
	if (record.host !== null) return alive(record.host);
	const launchedAt =
		events.filter((event) => event.type === "restart").at(-1)?.at ?? record.createdAt;
	return isHostAlive(null, undefined, { createdAt: launchedAt, nowMs });
}

function mtimeMs(file: string): number | null {
	try {
		return statSync(file).mtimeMs;
	} catch {
		return null;
	}
}

export function observeRun(
	runId: string,
	deps: {
		reader: StateReader;
		nowMs: number;
		isHostAlive(host: RunRecord["host"]): boolean;
	},
): RunObservation {
	const record = readRunRecord(runId);
	if (!record) throw new Error(`No auto-run ${runId}`);
	const workflow =
		record.workflowId === null ? null : deps.reader.readWorkflow(record.workflowId);
	const activity = [
		...AUTO_RUN_AGENTS.map((agent) => mtimeMs(path.join(runDir(runId), `mount-${agent}.log`))),
		workflow ? Date.parse(workflow.updatedAt) : null,
	].filter((ms): ms is number => ms !== null && !Number.isNaN(ms));
	const events = readRunEvents(runId);
	const hostAlive = runHostAlive(record, events, deps.nowMs, (host) => deps.isHostAlive(host));
	return {
		record,
		events,
		workflow,
		hostAlive,
		lastActivityMs: activity.length > 0 ? Math.max(...activity) : null,
		nowMs: deps.nowMs,
	};
}

export async function waitForRun(input: {
	runId: string;
	reader: StateReader;
	now(): number;
	sleep(ms: number): Promise<void>;
	isHostAlive(host: RunRecord["host"]): boolean;
	pollMs?: number;
}): Promise<{ outcome: WaitOutcome; detail: string }> {
	const pollMs = input.pollMs ?? DEFAULT_POLL_MS;
	let readError: unknown = null;
	const reader = tolerantReader(input.reader, (error) => {
		readError = error;
	});
	let failingSinceMs: number | null = null;
	let deadPolls = 0;
	for (;;) {
		readError = null;
		const nowMs = input.now();
		const observation = observeRun(input.runId, {
			reader,
			nowMs,
			isHostAlive: (host) => input.isHostAlive(host),
		});
		if (readError === null) {
			failingSinceMs = null;
			deadPolls = 0;
			const raw = rawOutcome(observation);
			if (raw && !isParked(observation)) return raw;
		} else {
			// The workflow row could not be read: only outcomes that come from the run's events or its
			// host's liveness are judged (the observation has no workflow, so rawOutcome cannot report
			// done, halted, stalled or a canceled workflow).
			failingSinceMs ??= nowMs;
			deadPolls = observation.hostAlive ? 0 : deadPolls + 1;
			const raw = rawOutcome(observation);
			if (raw && !isParked(observation)) {
				// One bad poll must not report a lost pair: the host must read dead twice in a row.
				if (raw.outcome !== "pair_lost") return raw;
				if (deadPolls >= 2) {
					return { outcome: "pair_lost", detail: "host is gone; the workflow state could not be read" };
				}
			}
			if (nowMs - failingSinceMs >= READ_FAILURE_LIMIT_MS) {
				throw new Error(
					`auto-run ${observation.record.name}: the workflow state could not be read for 5 minutes (${errorText(readError)})`,
				);
			}
		}
		await input.sleep(pollMs);
	}
}

export function formatWaitResult(
	record: RunRecord,
	r: { outcome: WaitOutcome; detail: string },
): string {
	const lines = [`auto-run ${record.name} (${record.runId}): ${r.outcome}`];
	if (r.detail) lines.push(`reason: ${r.detail}`);
	return lines.join("\n");
}
