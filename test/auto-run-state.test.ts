import { describe, expect, it } from "vitest";
import type { RunEvent, RunRecord } from "../packages/cli/src/auto-run/run-store.ts";
import {
	conditionKey,
	countEvents,
	deriveRunState,
	inLimitWait,
	isParked,
	rawOutcome,
	STALL_MS,
	WAIT_EXIT_CODES,
	type RunObservation,
	type WorkflowSnapshot,
} from "../packages/cli/src/auto-run/run-state.ts";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");

function record(over: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: "ar_20261129120000_0a1",
		name: "run",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/run",
		branch: "auto/run",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 3,
		setupCommand: null,
		createdAt: "2026-11-29T10:00:00.000Z",
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: "w1",
		...over,
	};
}

function workflow(over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
	return {
		status: "running",
		haltReason: null,
		updatedAt: "2026-11-29T11:59:00.000Z",
		phaseName: "implement",
		round: 1,
		latestPhaseRun: null,
		...over,
	};
}

function obs(over: Partial<RunObservation> = {}): RunObservation {
	return {
		record: record(),
		events: [],
		workflow: workflow(),
		hostAlive: true,
		lastActivityMs: NOW - 1000,
		nowMs: NOW,
		...over,
	};
}

const ev = (type: RunEvent["type"], extra: Record<string, unknown> = {}): RunEvent => ({
	at: "2026-11-29T11:00:00.000Z",
	type,
	...extra,
});

describe("constants", () => {
	it("pins exit codes and stall threshold", () => {
		expect(WAIT_EXIT_CODES).toEqual({
			done: 0,
			halted: 10,
			canceled: 11,
			pair_lost: 12,
			stalled: 13,
			setup_failed: 14,
		});
		expect(STALL_MS).toBe(45 * 60_000);
	});
});

describe("rawOutcome", () => {
	it("setup_failed event wins over everything", () => {
		const o = obs({
			events: [ev("setup_failed")],
			workflow: workflow({ status: "done" }),
			hostAlive: false,
		});
		expect(rawOutcome(o)?.outcome).toBe("setup_failed");
	});

	it("setup_failed reports the latest setup_failed event's detail, and a fallback without one", () => {
		const events = [
			ev("setup_failed", { detail: "setup command exited 1: npm ERR!" }),
			ev("setup_failed", { detail: "claude mount did not bind within 120000 ms" }),
		];
		expect(rawOutcome(obs({ events }))).toEqual({
			outcome: "setup_failed",
			detail: "claude mount did not bind within 120000 ms",
		});
		expect(rawOutcome(obs({ events: [ev("setup_failed")] }))).toEqual({
			outcome: "setup_failed",
			detail: "setup failed",
		});
	});

	it("a stopped run reads canceled even after a setup failure", () => {
		const o = obs({ events: [ev("setup_failed", { detail: "x" }), ev("stopped")], hostAlive: false });
		expect(rawOutcome(o)).toEqual({ outcome: "canceled", detail: "run was canceled" });
		expect(deriveRunState(o)).toBe("canceled");
	});

	it("done workflow is done", () => {
		expect(rawOutcome(obs({ workflow: workflow({ status: "done" }) }))?.outcome).toBe("done");
	});

	it("canceled workflow is canceled", () => {
		expect(rawOutcome(obs({ workflow: workflow({ status: "canceled" }) }))?.outcome).toBe(
			"canceled",
		);
	});

	it("a stopped event is canceled", () => {
		expect(rawOutcome(obs({ events: [ev("stopped")] }))?.outcome).toBe("canceled");
	});

	it("a finished workflow with a dead host is done, not pair_lost", () => {
		const o = obs({ workflow: workflow({ status: "done" }), hostAlive: false });
		expect(rawOutcome(o)?.outcome).toBe("done");
	});

	it("a live pid with a different start time is not alive", () => {
		expect(rawOutcome(obs({ hostAlive: false }))?.outcome).toBe("pair_lost");
	});

	it("a dead host before the workflow exists is pair_lost", () => {
		const o = obs({ hostAlive: false, workflow: null });
		expect(rawOutcome(o)).toEqual({ outcome: "pair_lost", detail: "workflow is none" });
	});

	it("a paused workflow whose host is dead is pair_lost", () => {
		const o = obs({ hostAlive: false, workflow: workflow({ status: "paused" }) });
		expect(rawOutcome(o)).toEqual({ outcome: "pair_lost", detail: "workflow is paused" });
	});

	it("a halted workflow whose host is dead is pair_lost, and the detail carries the halt reason", () => {
		const o = obs({
			hostAlive: false,
			workflow: workflow({ status: "halted", haltReason: "review loop" }),
		});
		expect(rawOutcome(o)).toEqual({
			outcome: "pair_lost",
			detail: "workflow is halted; halted: review loop",
		});
	});

	it("a halted workflow with a live host is halted with the reason as detail", () => {
		const o = obs({ workflow: workflow({ status: "halted", haltReason: "review loop" }) });
		expect(rawOutcome(o)).toEqual({ outcome: "halted", detail: "review loop" });
	});

	it("a halted workflow with a live host and an active limit_wait is not an outcome", () => {
		const halted = workflow({ status: "halted", haltReason: "usage limit" });
		const events = [ev("limit_wait")];
		expect(rawOutcome(obs({ workflow: halted, events }))).toBeNull();
		const expired = [...events, ev("limit_wait_expired")];
		expect(rawOutcome(obs({ workflow: halted, events: expired }))?.outcome).toBe("halted");
	});

	it("stalled when running and idle for STALL_MS", () => {
		const o = obs({ lastActivityMs: NOW - STALL_MS });
		expect(rawOutcome(o)?.outcome).toBe("stalled");
	});

	it("not stalled just under the threshold", () => {
		expect(rawOutcome(obs({ lastActivityMs: NOW - STALL_MS + 1 }))).toBeNull();
	});

	it("stalled is not reported during a limit wait", () => {
		const o = obs({ lastActivityMs: NOW - STALL_MS * 2, events: [ev("limit_wait")] });
		expect(rawOutcome(o)).toBeNull();
	});

	it("a paused workflow with a live host is never an outcome", () => {
		const o = obs({ workflow: workflow({ status: "paused" }), lastActivityMs: NOW - STALL_MS * 2 });
		expect(rawOutcome(o)).toBeNull();
	});

	it("a healthy run has no outcome", () => {
		expect(rawOutcome(obs())).toBeNull();
	});
});

describe("inLimitWait", () => {
	it("is true only when the last limit event is limit_wait", () => {
		expect(inLimitWait([])).toBe(false);
		expect(inLimitWait([ev("limit_wait")])).toBe(true);
		expect(inLimitWait([ev("limit_wait"), ev("limit_resumed")])).toBe(false);
		expect(inLimitWait([ev("limit_wait"), ev("limit_wait_abandoned")])).toBe(false);
		expect(inLimitWait([ev("limit_wait"), ev("host_started"), ev("workflow_status")])).toBe(true);
	});
});

describe("countEvents", () => {
	it("counts events of one type", () => {
		expect(countEvents([ev("restart"), ev("stopped"), ev("restart")], "restart")).toBe(2);
	});
});

describe("conditionKey", () => {
	it("joins outcome, workflow status, updatedAt and host pid", () => {
		expect(conditionKey(obs(), "halted")).toBe("halted|running|2026-11-29T11:59:00.000Z|100");
	});

	it("uses none placeholders", () => {
		const o = obs({ workflow: null, record: record({ host: null }) });
		expect(conditionKey(o, "pair_lost")).toBe("pair_lost|none|none|none");
	});
});

describe("parking", () => {
	const halted = () => workflow({ status: "halted", haltReason: "stuck" });
	const parkedOn = (o: RunObservation, extra: RunEvent[] = []): RunEvent[] => [
		ev("parked", { condition: conditionKey(o, "halted") }),
		...extra,
	];

	it("is parked when the latest parked event matches the current condition", () => {
		const base = obs({ workflow: halted() });
		const o = obs({ workflow: halted(), events: parkedOn(base) });
		expect(isParked(o)).toBe(true);
		expect(deriveRunState(o)).toBe("parked");
	});

	it("a parked halted run stops being parked after an operator_resume event", () => {
		const base = obs({ workflow: halted() });
		const o = obs({ workflow: halted(), events: parkedOn(base, [ev("operator_resume")]) });
		expect(isParked(o)).toBe(false);
		expect(deriveRunState(o)).toBe("halted");
	});

	it("a parked run stops being parked when workflow.updatedAt changes", () => {
		const base = obs({ workflow: halted() });
		const o = obs({
			workflow: { ...halted(), updatedAt: "2026-11-29T11:59:30.000Z" },
			events: parkedOn(base),
		});
		expect(isParked(o)).toBe(false);
	});

	it("a run parked as pair_lost is still parked on the next observation with the same host pid", () => {
		const lost = () => obs({ hostAlive: false, workflow: workflow({ status: "paused" }) });
		const events = [ev("parked", { condition: conditionKey(lost(), "pair_lost") })];
		const o = { ...lost(), events };
		expect(isParked(o)).toBe(true);
		expect(deriveRunState(o)).toBe("parked");
	});

	it("is not parked when there is no outcome", () => {
		const o = obs({ events: [ev("parked", { condition: "x" })] });
		expect(isParked(o)).toBe(false);
	});

	it.each(["judgement_resume", "restart", "stopped"] as const)(
		"%s after parked clears parking",
		(type) => {
			const base = obs({ workflow: halted() });
			const o = obs({ workflow: halted(), events: parkedOn(base, [ev(type)]) });
			expect(isParked(o)).toBe(false);
		},
	);

	it("a parked event after a resume parks again", () => {
		const base = obs({ workflow: halted() });
		const o = obs({
			workflow: halted(),
			events: [ev("operator_resume"), ...parkedOn(base)],
		});
		expect(isParked(o)).toBe(true);
	});
});

describe("deriveRunState", () => {
	it("starting when there is no workflow id", () => {
		expect(deriveRunState(obs({ record: record({ workflowId: null }), workflow: null }))).toBe(
			"starting",
		);
	});

	it("running when healthy", () => {
		expect(deriveRunState(obs())).toBe("running");
	});

	it("limit_wait when waiting on a limit", () => {
		const o = obs({
			workflow: workflow({ status: "halted", haltReason: "limit" }),
			events: [ev("limit_wait")],
		});
		expect(deriveRunState(o)).toBe("limit_wait");
	});

	it("reports the raw outcome name", () => {
		expect(deriveRunState(obs({ workflow: workflow({ status: "done" }) }))).toBe("done");
		expect(deriveRunState(obs({ events: [ev("setup_failed")] }))).toBe("setup_failed");
	});
});
