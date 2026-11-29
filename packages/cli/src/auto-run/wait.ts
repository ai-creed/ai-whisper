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
	type RunRecord,
} from "./run-store.js";
import { tolerantReader, type StateReader } from "./state-reader.js";

const HOST_LAUNCH_GRACE_MS = 60_000;
const DEFAULT_POLL_MS = 5000;

interface HostLiveness {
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
	// A restart clears the host and launches a new one, so its grace runs from the restart.
	const launchedAt =
		events.filter((event) => event.type === "restart").at(-1)?.at ?? record.createdAt;
	const hostAlive =
		record.host === null
			? isHostAlive(null, undefined, { createdAt: launchedAt, nowMs: deps.nowMs })
			: deps.isHostAlive(record.host);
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
	// A failed read is "no data this poll": the run is judged again on the next one.
	let readFailed = false;
	const reader = tolerantReader(input.reader, () => {
		readFailed = true;
	});
	for (;;) {
		readFailed = false;
		const observation = observeRun(input.runId, {
			reader,
			nowMs: input.now(),
			isHostAlive: (host) => input.isHostAlive(host),
		});
		if (readFailed) {
			await input.sleep(pollMs);
			continue;
		}
		const raw = rawOutcome(observation);
		if (raw && !isParked(observation)) return raw;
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
