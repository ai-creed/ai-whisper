import { describe, expect, it } from "vitest";
import {
	ENDED_STATES,
	isLive,
	isQuiet,
	runEndTime,
	stateSince,
} from "../packages/cli/src/auto-run/run-facts.ts";
import {
	conditionKey,
	deriveRunState,
	STALL_MS,
	type RunObservation,
	type RunState,
	type WorkflowSnapshot,
} from "../packages/cli/src/auto-run/run-state.ts";
import type { RunEvent, RunEventType, RunRecord } from "../packages/cli/src/auto-run/run-store.ts";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const CAP = 15 * 60_000;
const min = (n: number) => new Date(NOW - n * 60_000).toISOString();

const event = (minutesAgo: number, type: RunEventType, over: Record<string, unknown> = {}): RunEvent => ({
	at: min(minutesAgo),
	type,
	...over,
});

function workflow(over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
	return {
		status: "running",
		haltReason: null,
		updatedAt: min(100),
		phaseName: "implement",
		round: 1,
		latestPhaseRun: null,
		...over,
	};
}

const record: RunRecord = {
	runId: "ar_20261129100000_a1b2c3",
	name: "topic",
	repoRoot: "/repo",
	worktree: "/work/topic",
	branch: "feat/topic",
	baseCommit: "abc",
	specPath: "spec.md",
	specSha256: "sha",
	implementer: "claude",
	reviewer: "codex",
	maxJudgementResumes: 2,
	setupCommand: null,
	createdAt: min(500),
	host: { pid: 100, startTime: "t0" },
	collabId: "c1",
	workflowId: "w1",
};

function observation(over: Partial<RunObservation> = {}): RunObservation {
	return {
		record,
		events: [],
		workflow: workflow(),
		hostAlive: true,
		lastActivityMs: NOW,
		nowMs: NOW,
		...over,
	};
}

const since = (o: RunObservation) => stateSince(deriveRunState(o), o);

describe("isLive", () => {
	it("is false only for the ended states", () => {
		expect(ENDED_STATES).toEqual(["done", "canceled", "setup_failed"]);
		const states: RunState[] = [
			"starting",
			"running",
			"limit_wait",
			"parked",
			"halted",
			"pair_lost",
			"stalled",
			"setup_failed",
			"done",
			"canceled",
		];
		expect(states.filter(isLive)).toEqual(states.slice(0, 7));
	});
});

describe("isQuiet", () => {
	it.each([
		["30 min silent, turn 1 min old", min(30), min(1), false],
		["30 min silent, turn 16 min old", min(30), min(16), true],
		["no activity, turn 16 min old", null, min(16), true],
		["no activity, turn 1 min old", null, min(1), false],
		["active 1 min ago, turn 3 h old", min(1), min(180), false],
		["exactly the cap", min(15), min(40), false],
	])("%s", (_n, at, turnSince, expected) => {
		expect(
			isQuiet({
				state: "running",
				workflowStatus: "running",
				turnSince,
				holderActivity: { at, known: true },
				nowMs: NOW,
				capMs: CAP,
			}),
		).toBe(expected);
	});

	it("with unknown holder activity: null for a turn older than the cap, false for a younger one", () => {
		const unknown = { at: null, known: false };
		const base = { state: "running", workflowStatus: "running", holderActivity: unknown, nowMs: NOW, capMs: CAP } as const;
		expect(isQuiet({ ...base, turnSince: min(16) })).toBeNull();
		expect(isQuiet({ ...base, turnSince: min(1) })).toBe(false);
	});

	it("is false with no open turn, for a paused workflow and for a state other than running", () => {
		const base = {
			state: "running",
			workflowStatus: "running",
			turnSince: min(60),
			holderActivity: { at: null, known: true },
			nowMs: NOW,
			capMs: CAP,
		} as const;
		expect(isQuiet(base)).toBe(true);
		expect(isQuiet({ ...base, turnSince: null })).toBe(false);
		expect(isQuiet({ ...base, workflowStatus: "paused" })).toBe(false);
		expect(isQuiet({ ...base, state: "halted", workflowStatus: "halted" })).toBe(false);
		expect(isQuiet({ ...base, state: "stalled" })).toBe(false);
	});
});

const DONE = observation({ workflow: workflow({ status: "done", updatedAt: min(50) }) });

describe("runEndTime", () => {
	const stopped = [event(40, "stopped"), event(20, "stopped")];
	it.each<[string, Partial<RunObservation>, string | null]>([
		["done takes the workflow's update", { workflow: workflow({ status: "done", updatedAt: min(50) }) }, min(50)],
		["stopped and canceled takes the first stop", { workflow: workflow({ status: "canceled", updatedAt: min(5) }), events: stopped }, min(40)],
		["a failed cancel takes the first stop", { workflow: workflow({ updatedAt: min(5) }), events: stopped }, min(40)],
		[
			"setup failed then stopped takes the stop",
			{ workflow: null, events: [event(60, "setup_failed"), event(40, "stopped")] },
			min(40),
		],
		["canceled without a stop takes the workflow's update", { workflow: workflow({ status: "canceled", updatedAt: min(30) }) }, min(30)],
		[
			"setup_failed takes the latest failure",
			{ workflow: null, events: [event(60, "setup_failed"), event(45, "setup_failed")] },
			min(45),
		],
		["halted has none", { workflow: workflow({ status: "halted" }) }, null],
	])("%s", (_n, over, expected) => {
		const o = observation(over);
		expect(runEndTime(deriveRunState(o), o)).toBe(expected);
	});

	it("a later event does not move an ended run's stateSince", () => {
		const o = observation({ workflow: null, events: [event(40, "stopped")] });
		expect(since(o)).toBe(min(40));
		const later = observation({ workflow: null, events: [...o.events, event(10, "host_exited")] });
		expect(since(later)).toBe(min(40));
		expect(since(DONE)).toBe(min(50));
		expect(since({ ...DONE, events: [event(1, "host_exited")] })).toBe(min(50));
	});
});

const HALTED = workflow({ status: "halted", haltReason: "escalated", updatedAt: min(30) });

describe("stateSince", () => {
	it.each<[string, RunState, Partial<RunObservation>, string | null]>([
		["halted takes the workflow's update", "halted", { workflow: HALTED, events: [event(60, "pair_bound")] }, min(30)],
		[
			"a halt held back by a limit wait dates from its end",
			"halted",
			{ workflow: HALTED, events: [event(40, "limit_wait"), event(10, "limit_wait_expired")] },
			min(10),
		],
		[
			"a halt held back by a restart dates from the new pair",
			"halted",
			{ workflow: HALTED, events: [event(20, "restart"), event(15, "pair_bound")] },
			min(15),
		],
		["limit_wait takes the last wait", "limit_wait", { events: [event(40, "limit_wait"), event(30, "limit_resumed"), event(20, "limit_wait")] }, min(20)],
		[
			"running after a resume",
			"running",
			{ events: [event(90, "workflow_started"), event(20, "judgement_resume"), event(10, "host_exited")] },
			min(20),
		],
		["running with no such event", "running", {}, null],
		["starting takes the creation", "starting", { record: { ...record, workflowId: null }, workflow: null }, min(500)],
		["starting after a restart", "starting", { workflow: null, events: [event(20, "restart")] }, min(20)],
		["pair_lost takes the host's exit", "pair_lost", { hostAlive: false, events: [event(90, "host_started"), event(20, "host_exited")] }, min(20)],
		[
			"pair_lost of a host that left no event",
			"pair_lost",
			{ hostAlive: false, events: [event(90, "host_started"), event(60, "host_exited"), event(20, "restart")] },
			null,
		],
		[
			"stalled dates from when the stall rule was met",
			"stalled",
			{ lastActivityMs: NOW - 50 * 60_000 },
			new Date(NOW - 50 * 60_000 + STALL_MS).toISOString(),
		],
	])("%s", (_n, state, over, expected) => {
		expect(stateSince(state, observation(over))).toBe(expected);
	});

	const status = (minutesAgo: number, value: string) =>
		event(minutesAgo, "workflow_status", { status: value, statusAt: min(minutesAgo) });

	it.each<[string, RunEvent[], string]>([
		[
			"resumed outside auto-run",
			[event(180, "workflow_started"), status(180, "running"), status(120, "halted"), status(60, "running")],
			min(60),
		],
		[
			"the status recorded after a judgement_resume with an earlier time",
			[status(120, "halted"), event(20, "judgement_resume"), status(21, "running")],
			min(20),
		],
		[
			"resumed outside auto-run after an earlier judgement_resume",
			[status(120, "halted"), event(90, "judgement_resume"), status(80, "halted"), status(10, "running")],
			min(10),
		],
		[
			"resumed outside auto-run after a restart that left it halted",
			[
				status(120, "halted"),
				event(40, "restart", { resume: false }),
				event(35, "pair_bound"),
				status(10, "running"),
			],
			min(10),
		],
		[
			"resumed outside auto-run after a limit wait that expired",
			[status(120, "halted"), event(119, "limit_wait"), event(40, "limit_wait_expired"), status(10, "running")],
			min(10),
		],
		[
			"a pause that ends is not a new run",
			[event(180, "workflow_started"), status(180, "running"), status(120, "paused"), status(60, "running")],
			min(180),
		],
	])("running since: %s", (_n, events, expected) => {
		const o = observation({ events });
		expect(deriveRunState(o)).toBe("running");
		expect(since(o)).toBe(expected);
	});

	it.each<[string, RunEvent[]]>([
		["an operator_resume", [event(20, "operator_resume")]],
		["a judgement_resume", [event(20, "judgement_resume")]],
		["the host ends a limit wait", [event(110, "limit_wait"), event(20, "limit_resumed")]],
		[
			"a restart that resumes the workflow",
			[
				event(100, "host_exited"),
				event(20, "restart", { resume: true }),
				event(15, "pair_bound"),
				event(12, "restart_resumed"),
			],
		],
	])("the running status seen after %s does not move stateSince", (_n, events) => {
		const resumed = [status(120, "halted"), ...events];
		for (const o of [
			observation({ events: resumed }),
			observation({ events: [...resumed, status(10, "running")] }),
		]) {
			expect(deriveRunState(o)).toBe("running");
			expect(since(o)).toBe(min(20));
		}
	});

	it("a resume outside auto-run while a restarted pair binds does not move stateSince", () => {
		const binding = [status(120, "halted"), event(20, "restart", { resume: false })];
		const bound = [...binding, event(15, "pair_bound"), status(17, "running")];
		for (const o of [
			observation({ events: binding, workflow: HALTED }),
			observation({ events: binding }),
			observation({ events: bound }),
		]) {
			expect(deriveRunState(o)).toBe("running");
			expect(since(o)).toBe(min(20));
		}
	});

	it("halted then judgement_resume takes the resume's time", () => {
		const o = observation({ events: [event(90, "workflow_started"), event(5, "judgement_resume")] });
		expect(deriveRunState(o)).toBe("running");
		expect(since(o)).toBe(min(5));
	});

	it("two readings a minute apart give the same stateSince", () => {
		const cases: Partial<RunObservation>[] = [
			{ events: [event(90, "workflow_started")] },
			{ workflow: HALTED },
			{ lastActivityMs: NOW - 50 * 60_000 },
		];
		const states = cases.map((over) => {
			const first = observation(over);
			const second = observation({ ...over, nowMs: NOW + 60_000 });
			expect(since(second)).toBe(since(first));
			expect(since(first)).not.toBeNull();
			return deriveRunState(first);
		});
		expect(states).toEqual(["running", "halted", "stalled"]);
	});

	it("parking the same condition again keeps stateSince; a park after a resume moves it", () => {
		const at = (time: string) => `2026-11-29T${time}:00.000Z`;
		const condition = conditionKey(observation({ workflow: HALTED }), "halted");
		const park = (time: string): RunEvent => ({ at: at(time), type: "parked", condition });
		const events = [park("10:00"), park("10:20")];
		expect(since(observation({ workflow: HALTED, events }))).toBe(at("10:00"));
		const again = [...events, { at: at("11:00"), type: "operator_resume" } as RunEvent, park("11:30")];
		expect(since(observation({ workflow: HALTED, events: again }))).toBe(at("11:30"));
	});
});
