import { describe, expect, it, vi } from "vitest";
import type { HostTickContext } from "../packages/cli/src/auto-run/host.ts";
import {
	createPermissionController,
	PERMISSION_DENIAL_LIMIT,
} from "../packages/cli/src/auto-run/permission-controller.ts";
import type { RunEvent, RunRecord } from "../packages/cli/src/auto-run/run-store.ts";
import type { WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";

const RUN_ID = "ar_20261206100000_abc123";
const WF = "wf_1";
const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const at = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString();

const WAITING_REASON =
	"blocked on a Claude Code permission prompt (subagent ag1: Bash: rm x); the deny hook did not answer it. Answer it in the claude mount terminal, then resume.";
const WAITING_NO_DETAILS_REASON =
	"blocked on a Claude Code permission prompt (details unavailable); the deny hook did not answer it. Answer it in the claude mount terminal, then resume.";
const denialReason = (subject: string): string =>
	`agent was denied 3 permission prompts in one turn (last: main: Bash: ${subject})`;

type Status = WorkflowSnapshot["status"];

function denied(seconds: number, subject: string): RunEvent {
	return { at: at(seconds), type: "permission_denied", tool: "Bash", agentId: null, subject };
}

function waiting(seconds: number, fields: Partial<Record<"tool" | "agentId" | "subject", string | null>> = {}): RunEvent {
	return {
		at: at(seconds),
		type: "permission_prompt_waiting",
		tool: "Bash",
		agentId: "ag1",
		subject: "rm x",
		...fields,
	};
}

/** One host's view of the run; `events` and the workflow state are shared with any later "restarted" host. */
function makeWorld(initial: RunEvent[] = []) {
	const events: RunEvent[] = [...initial];
	const state: { status: Status; workflowId: string | null; turnChangeAt: string | null } = {
		status: "running",
		workflowId: WF,
		turnChangeAt: null,
	};
	const clock = { t: T0 + 3_600_000 };
	const haltForRecovery = vi.fn(async (_id: string, _reason: string) => {
		state.status = "halted";
	});
	const lastTurnChangeAt = vi.fn((_id: string) => state.turnChangeAt);
	const log = vi.fn((_line: string) => undefined);
	const newController = () =>
		createPermissionController({
			runId: RUN_ID,
			now: () => clock.t,
			haltForRecovery,
			lastTurnChangeAt,
			readEvents: () => events,
			appendEvent: (event) => {
				events.push(event);
			},
			log,
		});
	const ctx = (): HostTickContext => ({
		record: { workflowId: state.workflowId, implementer: "claude", reviewer: "codex" } as RunRecord,
		workflow: {
			status: state.status,
			haltReason: null,
			updatedAt: new Date(clock.t).toISOString(),
			phaseName: "plan-execution",
			round: 1,
			latestPhaseRun: null,
		},
		ptys: {} as HostTickContext["ptys"],
		recentOutput: () => "",
		lastOutputAt: () => clock.t,
	});
	const halts = () => events.filter((event) => event.type === "permission_halt");
	const resume = () => {
		state.status = "running";
	};
	return { events, state, clock, haltForRecovery, lastTurnChangeAt, log, newController, ctx, halts, resume };
}

describe("createPermissionController", () => {
	it("uses a denial limit of 3", () => {
		expect(PERMISSION_DENIAL_LIMIT).toBe(3);
	});

	it("halts once on a waiting prompt with details, and records the halt", async () => {
		const w = makeWorld([waiting(1)]);
		const controller = w.newController();
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		expect(w.haltForRecovery).toHaveBeenCalledWith(WF, WAITING_REASON);
		expect(w.halts()).toEqual([
			expect.objectContaining({ reason: WAITING_REASON, kind: "waiting", eventIndex: 0, status: "pending" }),
			expect.objectContaining({ reason: WAITING_REASON, kind: "waiting", eventIndex: 0, status: "done" }),
		]);
		w.resume();
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
	});

	it("halts with the details-unavailable reason on a waiting prompt without details", async () => {
		const w = makeWorld([waiting(1, { tool: null, agentId: null, subject: null })]);
		await w.newController().tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledWith(WF, WAITING_NO_DETAILS_REASON);
	});

	it("halts on the third denial after the turn change, naming the third", async () => {
		const w = makeWorld([denied(1, "rm x"), denied(2, "rm y"), denied(3, "rm z")]);
		await w.newController().tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		expect(w.haltForRecovery).toHaveBeenCalledWith(WF, denialReason("rm z"));
		expect(w.halts().at(-1)).toMatchObject({ kind: "denials", eventIndex: 2, status: "done" });
	});

	it("does not count denials from before the turn change", async () => {
		const w = makeWorld([denied(1, "rm x"), denied(2, "rm y"), denied(4, "rm z")]);
		w.state.turnChangeAt = at(3);
		await w.newController().tick(w.ctx());
		expect(w.haltForRecovery).not.toHaveBeenCalled();
	});

	it("halts when a third denial arrives on a later tick", async () => {
		const w = makeWorld([denied(1, "rm x"), denied(2, "rm y")]);
		const controller = w.newController();
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).not.toHaveBeenCalled();
		w.events.push(denied(3, "rm z"));
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledWith(WF, denialReason("rm z"));
	});

	it("restarts the denial count after each denial halt", async () => {
		const w = makeWorld([denied(1, "rm x"), denied(2, "rm y"), denied(3, "rm z")]);
		const controller = w.newController();
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.resume();
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.events.push(denied(10, "rm 4"), denied(11, "rm 5"));
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.events.push(denied(12, "rm 6"));
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(2);
		expect(w.haltForRecovery).toHaveBeenLastCalledWith(WF, denialReason("rm 6"));
	});

	it("does not halt a workflow that is not running or not started, and counts only post-turn-change denials later", async () => {
		const w = makeWorld([denied(1, "rm x"), waiting(2)]);
		const controller = w.newController();
		for (const status of ["paused", "halted", "done", "canceled"] as const) {
			w.state.status = status;
			await controller.tick(w.ctx());
		}
		w.state.status = "running";
		w.state.workflowId = null;
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).not.toHaveBeenCalled();
		expect(w.halts()).toEqual([]);

		// While paused: two more denials; the turn changed between the first and the rest.
		w.state.workflowId = WF;
		w.state.status = "paused";
		w.events.splice(1, 1); // drop the waiting prompt; this case is about denials
		w.events.push(denied(5, "rm y"), denied(6, "rm z"));
		w.state.turnChangeAt = at(3);
		await controller.tick(w.ctx());
		w.state.status = "running";
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).not.toHaveBeenCalled();
		w.events.push(denied(7, "rm w"));
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledWith(WF, denialReason("rm w"));
	});

	it("records a failed halt, logs it, and retries on the next tick", async () => {
		const w = makeWorld([waiting(1)]);
		w.haltForRecovery.mockRejectedValueOnce(new Error("broker unreachable"));
		const controller = w.newController();
		await controller.tick(w.ctx());
		expect(w.log).toHaveBeenCalledWith(expect.stringContaining("broker unreachable"));
		expect(w.halts().at(-1)).toMatchObject({ kind: "waiting", eventIndex: 0, status: "failed" });
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(2);
		expect(w.halts().at(-1)).toMatchObject({ kind: "waiting", eventIndex: 0, status: "done" });
	});

	it("does not re-halt after a host restart that follows a denial halt", async () => {
		const w = makeWorld([denied(1, "rm x"), denied(2, "rm y"), denied(3, "rm z")]);
		await w.newController().tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.resume();
		const restarted = w.newController();
		await restarted.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.events.push(denied(10, "rm 4"), denied(11, "rm 5"), denied(12, "rm 6"));
		await restarted.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(2);
		w.resume();
		await restarted.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(2);
	});

	it("does not re-halt after a host restart that follows a waiting halt", async () => {
		const w = makeWorld([waiting(1)]);
		await w.newController().tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.resume();
		const restarted = w.newController();
		await restarted.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.events.push(waiting(10, { subject: "rm y" }));
		await restarted.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(2);
		expect(w.haltForRecovery).toHaveBeenLastCalledWith(WF, WAITING_REASON.replace("rm x", "rm y"));
	});

	it("re-runs a halt whose pending record was never completed", async () => {
		const reason = WAITING_REASON;
		const w = makeWorld([
			waiting(1),
			{ at: at(2), type: "permission_halt", reason, kind: "waiting", eventIndex: 0, status: "pending" },
		]);
		await w.newController().tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		expect(w.haltForRecovery).toHaveBeenCalledWith(WF, reason);
		expect(w.halts().at(-1)).toMatchObject({ eventIndex: 0, status: "done" });
	});

	it("does nothing on restart while the workflow is still halted, then behaves as after a halt once resumed", async () => {
		const w = makeWorld([denied(1, "rm x"), denied(2, "rm y"), denied(3, "rm z")]);
		await w.newController().tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		const restarted = w.newController();
		await restarted.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.resume();
		await restarted.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		w.events.push(denied(10, "rm 4"), denied(11, "rm 5"), denied(12, "rm 6"));
		await restarted.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(2);
	});

	it("logs, rather than throws, when recording the halt fails", async () => {
		const w = makeWorld([waiting(1)]);
		const controller = createPermissionController({
			runId: RUN_ID,
			now: () => w.clock.t,
			haltForRecovery: w.haltForRecovery,
			lastTurnChangeAt: w.lastTurnChangeAt,
			readEvents: () => w.events,
			appendEvent: (event) => {
				if (event.status === "done") throw new Error("disk full");
				w.events.push(event);
			},
			log: w.log,
		});
		await expect(controller.tick(w.ctx())).resolves.toBeUndefined();
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
		expect(w.log).toHaveBeenCalledWith(expect.stringContaining("disk full"));
	});

	it("skips the tick and logs when the turn-change lookup fails, then retries", async () => {
		const w = makeWorld([denied(1, "rm x"), denied(2, "rm y"), denied(3, "rm z")]);
		w.lastTurnChangeAt.mockImplementationOnce(() => {
			throw new Error("SQLITE_BUSY");
		});
		const controller = w.newController();
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).not.toHaveBeenCalled();
		expect(w.log).toHaveBeenCalledWith(expect.stringContaining("SQLITE_BUSY"));
		await controller.tick(w.ctx());
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
	});

	it("does not start a second halt while one is in flight", async () => {
		const w = makeWorld([waiting(1)]);
		let release!: () => void;
		w.haltForRecovery.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					release = () => {
						w.state.status = "halted";
						resolve();
					};
				}),
		);
		const controller = w.newController();
		const first = controller.tick(w.ctx());
		await controller.tick(w.ctx());
		release();
		await first;
		expect(w.haltForRecovery).toHaveBeenCalledTimes(1);
	});
});
