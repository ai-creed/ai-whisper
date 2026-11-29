import type { RunEvent, RunEventType, RunRecord } from "./run-store.js";

export type WaitOutcome =
	| "done"
	| "halted"
	| "canceled"
	| "pair_lost"
	| "stalled"
	| "setup_failed";

export const WAIT_EXIT_CODES: Record<WaitOutcome, number> = {
	done: 0,
	halted: 10,
	canceled: 11,
	pair_lost: 12,
	stalled: 13,
	setup_failed: 14,
};

export const STALL_MS = 45 * 60_000;

export interface WorkflowSnapshot {
	status: "running" | "paused" | "halted" | "done" | "canceled";
	haltReason: string | null;
	updatedAt: string;
	phaseName: string | null;
	round: number | null;
	latestPhaseRun: { phaseRunId: string; outcome: string | null } | null;
}

export interface RunObservation {
	record: RunRecord;
	events: RunEvent[];
	/** null: not started or not readable. */
	workflow: WorkflowSnapshot | null;
	/** pid alive AND start time equal to record.host.startTime. */
	hostAlive: boolean;
	/** Newest of mount log mtimes and workflow.updatedAt. */
	lastActivityMs: number | null;
	nowMs: number;
}

export type RunState =
	| "starting"
	| "running"
	| "limit_wait"
	| "parked"
	| "halted"
	| "pair_lost"
	| "stalled"
	| "setup_failed"
	| "done"
	| "canceled";

const LIMIT_EVENTS: readonly RunEventType[] = [
	"limit_wait",
	"limit_resumed",
	"limit_wait_abandoned",
	"limit_wait_expired",
];

const RESUME_EVENTS: readonly RunEventType[] = [
	"judgement_resume",
	"operator_resume",
	"restart",
	"stopped",
];

function lastIndexWhere(events: RunEvent[], types: readonly RunEventType[]): number {
	for (let i = events.length - 1; i >= 0; i--) {
		if (types.includes(events[i]!.type)) return i;
	}
	return -1;
}

export function countEvents(events: RunEvent[], type: RunEventType): number {
	return events.filter((event) => event.type === type).length;
}

export function inLimitWait(events: RunEvent[]): boolean {
	return events[lastIndexWhere(events, LIMIT_EVENTS)]?.type === "limit_wait";
}

/**
 * True from a `restart` that will resume the workflow until the new host records that it did. The new
 * host halts the workflow for recovery and resumes it straight after; that halt is not an outcome.
 */
export function awaitingRestartResume(events: RunEvent[]): boolean {
	const restartAt = lastIndexWhere(events, ["restart"]);
	if (restartAt < 0 || events[restartAt]!.resume !== true) return false;
	return lastIndexWhere(events, ["restart_resumed"]) < restartAt;
}

/**
 * True from a `restart` until its new pair is bound (or its host exits). A halt in that window is
 * not reported and not resumable: the new host has yet to act on it.
 */
export function awaitingRestartBind(events: RunEvent[]): boolean {
	const restartAt = lastIndexWhere(events, ["restart"]);
	if (restartAt < 0) return false;
	return lastIndexWhere(events, ["pair_bound", "host_exited"]) < restartAt;
}

/** The outcome `wait` would report right now, ignoring parking; null while the run is healthy. */
export function rawOutcome(
	o: RunObservation,
): { outcome: WaitOutcome; detail: string } | null {
	const { workflow } = o;
	const stopped = countEvents(o.events, "stopped") > 0;
	// A stopped run reads canceled even after a setup failure: `stop` is the operator giving it up.
	const setupFailed = o.events[lastIndexWhere(o.events, ["setup_failed"])];
	if (setupFailed && !stopped) {
		const detail =
			typeof setupFailed.detail === "string" && setupFailed.detail.trim()
				? setupFailed.detail
				: "setup failed";
		return { outcome: "setup_failed", detail };
	}
	if (workflow?.status === "done") {
		return { outcome: "done", detail: "workflow is done" };
	}
	if (workflow?.status === "canceled" || stopped) {
		return { outcome: "canceled", detail: "run was canceled" };
	}
	if (!o.hostAlive) {
		const status = workflow?.status ?? "none";
		const reason = workflow?.status === "halted" ? `; halted: ${workflow.haltReason}` : "";
		return { outcome: "pair_lost", detail: `workflow is ${status}${reason}` };
	}
	const limitWait = inLimitWait(o.events);
	if (workflow?.status === "halted") {
		if (limitWait || awaitingRestartBind(o.events) || awaitingRestartResume(o.events)) {
			return null;
		}
		return { outcome: "halted", detail: workflow.haltReason ?? "halted" };
	}
	if (
		workflow?.status === "running" &&
		!limitWait &&
		o.lastActivityMs !== null &&
		o.nowMs - o.lastActivityMs >= STALL_MS
	) {
		return { outcome: "stalled", detail: "no activity" };
	}
	return null;
}

/** Identifies the condition a run was parked on. */
export function conditionKey(o: RunObservation, outcome: WaitOutcome): string {
	return `${outcome}|${o.workflow?.status ?? "none"}|${o.workflow?.updatedAt ?? "none"}|${o.record.host?.pid ?? "none"}`;
}

export function isParked(o: RunObservation): boolean {
	const raw = rawOutcome(o);
	if (!raw) return false;
	const parkedAt = lastIndexWhere(o.events, ["parked"]);
	if (parkedAt < 0) return false;
	const resumedAt = lastIndexWhere(o.events, RESUME_EVENTS);
	if (resumedAt > parkedAt) return false;
	return o.events[parkedAt]?.condition === conditionKey(o, raw.outcome);
}

export function deriveRunState(o: RunObservation): RunState {
	if (isParked(o)) return "parked";
	const raw = rawOutcome(o);
	if (raw) return raw.outcome;
	if (inLimitWait(o.events)) return "limit_wait";
	if (o.record.workflowId === null) return "starting";
	return "running";
}
