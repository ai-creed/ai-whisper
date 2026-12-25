import { STALL_MS, type RunObservation, type RunState, type WorkflowSnapshot } from "./run-state.js";
import type { RunEvent, RunEventType } from "./run-store.js";
import type { RecordedResume } from "./state-reader.js";

export const ENDED_STATES: readonly RunState[] = ["done", "canceled", "setup_failed"];

export function isLive(state: RunState): boolean {
	return !ENDED_STATES.includes(state);
}

const WINDOW_UNIT_MS = { d: 86_400_000, h: 3_600_000 };

export function parseSinceWindow(value: string): number | "all" {
	if (value === "all") return "all";
	const [, count, unit] = /^(\d+)([dh])$/.exec(value) ?? [];
	if (Number(count) >= 1) return Number(count) * WINDOW_UNIT_MS[unit as keyof typeof WINDOW_UNIT_MS];
	throw new Error(`--since takes a number of days or hours such as 7d or 36h, or "all"; got "${value}".`);
}

/** A halt held back by a limit wait or a restart becomes the run's state only when one of these ends that. */
const HALT_REVEALING: readonly RunEventType[] = [
	"limit_wait_expired",
	"limit_wait_abandoned",
	"limit_resumed",
	"restart_resumed",
	"pair_bound",
];

const RUNNING_SINCE: readonly RunEventType[] = [
	"workflow_started",
	"restart",
	"limit_resumed",
	"limit_wait_abandoned",
	"limit_wait_expired",
];

const ENDS_A_PARK: readonly RunEventType[] = [
	"judgement_resume",
	"operator_resume",
	"restart",
	"stopped",
];

function lastOf(events: RunEvent[], types: readonly RunEventType[]): RunEvent | undefined {
	for (let i = events.length - 1; i >= 0; i--) {
		if (types.includes(events[i]!.type)) return events[i];
	}
	return undefined;
}

function newest(events: RunEvent[], types: readonly RunEventType[]): string | null {
	return lastOf(events, types)?.at ?? null;
}

export function runEndTime(state: RunState, o: RunObservation): string | null {
	if (state === "done") return o.workflow?.updatedAt ?? null;
	// `stop` records its event before it tries to cancel, so a stopped run's workflow time says nothing.
	if (state === "canceled") {
		return o.events.find((event) => event.type === "stopped")?.at ?? o.workflow?.updatedAt ?? null;
	}
	if (state === "setup_failed") return newest(o.events, ["setup_failed"]);
	return null;
}

/** The first park of the unbroken run of parks on the condition the last one named. */
function parkedSince(events: RunEvent[]): string | null {
	const parked = lastOf(events, ["parked"]);
	if (!parked) return null;
	let since = parked.at;
	for (let i = events.lastIndexOf(parked) - 1; i >= 0; i--) {
		const event = events[i]!;
		if (ENDS_A_PARK.includes(event.type)) break;
		if (event.type !== "parked") continue;
		if (event.condition !== parked.condition) break;
		since = event.at;
	}
	return since;
}

/**
 * Until a restart has taken over, the run reads `running` from the restart itself, also while its
 * host halts and resumes the workflow, so a resume before this time starts nothing.
 */
function takenOverMs(events: RunEvent[]): number {
	const restart = lastOf(events, ["restart"]);
	if (!restart) return -Infinity;
	const last = restart.resume === true ? "restart_resumed" : "pair_bound";
	const end = events.slice(events.lastIndexOf(restart)).find((event) => event.type === last);
	return end ? Date.parse(end.at) : Infinity;
}

/**
 * A paused workflow's run already reads `running`, so ending the pause starts nothing. The run's
 * events can show a halt that the database does not, for a resume an earlier version recorded.
 */
function endedHalt(resume: RecordedResume, events: RunEvent[]): boolean {
	if (resume.pausedAt === null) return true;
	const pausedMs = Date.parse(resume.pausedAt);
	const resumedMs = Date.parse(resume.at);
	return events.some((event) => {
		const halted =
			event.type === "limit_wait_expired"
				? event.at
				: event.type === "workflow_status" && event.status === "halted"
					? event.statusAt
					: null;
		if (typeof halted !== "string") return false;
		const haltedMs = Date.parse(halted);
		return haltedMs >= pausedMs && haltedMs <= resumedMs;
	});
}

/**
 * The broker records every resume, whoever made it, and does so before auto-run appends its own
 * event. That event's later time counts only when the broker has no record of the resume.
 */
function runningSince(events: RunEvent[], resumes: readonly RecordedResume[]): string | null {
	const settledMs = takenOverMs(events);
	let since = newest(events, RUNNING_SINCE);
	for (const resume of resumes) {
		if (Date.parse(resume.at) > settledMs && endedHalt(resume, events)) {
			since = later(since, resume.at);
		}
	}
	const own = lastOf(events, ["judgement_resume", "operator_resume"]);
	if (!own) return since;
	const recorded = resumes.filter(({ at }) => Date.parse(at) <= Date.parse(own.at)).at(-1);
	return recorded && endedHalt(recorded, events) ? since : later(since, own.at);
}

/** By time, not by file order: the host can record a status after a later event was appended. */
function later(a: string | null, b: string | null): string | null {
	if (a === null) return b;
	if (b === null) return a;
	return Date.parse(b) > Date.parse(a) ? b : a;
}

function haltedSince(o: RunObservation): string | null {
	const updatedAt = o.workflow?.updatedAt ?? null;
	return updatedAt === null ? null : later(updatedAt, newest(o.events, HALT_REVEALING));
}

export function stateSince(
	state: RunState,
	o: RunObservation,
	resumes: readonly RecordedResume[],
): string | null {
	switch (state) {
		case "done":
		case "canceled":
		case "setup_failed":
			return runEndTime(state, o);
		case "halted":
			return haltedSince(o);
		case "parked":
			return parkedSince(o.events);
		case "limit_wait":
			return newest(o.events, ["limit_wait"]);
		case "pair_lost": {
			const last = lastOf(o.events, ["host_exited", "host_started", "restart"]);
			// A host that died without an event left no time to report.
			return last?.type === "host_exited" ? last.at : null;
		}
		case "running":
			return runningSince(o.events, resumes);
		case "starting":
			return newest(o.events, ["restart"]) ?? o.record.createdAt;
		case "stalled":
			return o.lastActivityMs === null ? null : new Date(o.lastActivityMs + STALL_MS).toISOString();
	}
}

/** `holderActivity.known` false means the newest activity could not be read: the answer is null unless the turn alone settles it. */
export function isQuiet(input: {
	state: RunState;
	workflowStatus: WorkflowSnapshot["status"];
	turnSince: string | null;
	holderActivity: { at: string | null; known: boolean };
	nowMs: number;
	capMs: number;
}): boolean | null {
	const { state, workflowStatus, turnSince, holderActivity, nowMs, capMs } = input;
	if (state !== "running" || workflowStatus !== "running" || turnSince === null) return false;
	const turnMs = Date.parse(turnSince);
	if (nowMs - turnMs <= capMs) return false;
	if (!holderActivity.known) return null;
	const activityMs = holderActivity.at === null ? turnMs : Date.parse(holderActivity.at);
	return nowMs - Math.max(turnMs, activityMs) > capMs;
}
