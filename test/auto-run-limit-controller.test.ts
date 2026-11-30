import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostTickContext } from "../packages/cli/src/auto-run/host.ts";
import {
	CONTINUE_LINE,
	consecutiveLimitWaitMs,
	createLimitController,
	LIMIT_EXPIRED_REASON,
	LIMIT_HALT_RESUME_MESSAGE,
	LIMIT_NUDGE_AFTER_MS,
	LIMIT_RETRY_MS,
} from "../packages/cli/src/auto-run/limit-controller.ts";
import { inLimitWait, type WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import {
	appendRunEvent,
	readRunEvents,
	writeRunRecord,
	type AutoRunAgent,
	type RunEvent,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import { runEventEntries } from "../packages/cli/src/auto-run/timeline.ts";
import { createFakePty } from "./helpers/fake-pty.ts";

const RUN_ID = "ar_20261129130000_c0ffee";
const WORKFLOW_ID = "wf_limit";
const T0 = Date.parse("2026-11-29T13:00:00.000Z");
const RESET_AT = Date.parse("2026-11-29T15:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LIMIT_WITH_RESET = "You've hit your session limit · resets 3pm (UTC)\n";
const LIMIT_NO_RESET = "You've hit your session limit\n";

function makeRecord(): RunRecord {
	return {
		runId: RUN_ID,
		name: "limits",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/limits",
		branch: "feat/limits",
		baseCommit: "abc123",
		specPath: "docs/spec.md",
		specSha256: "deadbeef",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: new Date(T0).toISOString(),
		host: { pid: 1, startTime: "x" },
		collabId: "col_1",
		workflowId: WORKFLOW_ID,
	};
}

type Status = WorkflowSnapshot["status"];

function makeHarness() {
	const clock = { t: T0 };
	const status: { value: Status } = { value: "running" };
	const ptys = { claude: createFakePty(), codex: createFakePty() };
	const pauseWorkflow = vi.fn(async (_id: string) => {
		status.value = "paused";
	});
	const resumeWorkflow = vi.fn(async (_id: string, _message?: string) => {
		status.value = "running";
	});
	const haltForRecovery = vi.fn(async (_id: string, _reason: string) => {
		status.value = "halted";
	});
	/** The workflow's latest handback time, as the broker database would report it. */
	const handback: { at: string | null } = { at: null };
	const lastHandbackAt = vi.fn((_id: string) => handback.at);
	const log = vi.fn((_line: string) => undefined);
	const controller = createLimitController({
		runId: RUN_ID,
		now: () => clock.t,
		pauseWorkflow,
		resumeWorkflow,
		haltForRecovery,
		lastHandbackAt,
		log,
	});
	const ctx = (): HostTickContext => ({
		record: makeRecord(),
		workflow: {
			status: status.value,
			haltReason: status.value === "halted" ? "claude did not respond" : null,
			updatedAt: new Date(clock.t).toISOString(),
			phaseName: "plan-execution",
			round: 1,
			latestPhaseRun: null,
		},
		ptys,
		recentOutput: () => "",
		lastOutputAt: () => clock.t,
	});
	return {
		clock,
		status,
		ptys,
		pauseWorkflow,
		resumeWorkflow,
		haltForRecovery,
		handback,
		lastHandbackAt,
		log,
		controller,
		tick: () => controller.tick(ctx()),
		feed: (agent: AutoRunAgent, chunk: string) => controller.feed(agent, chunk),
		advance: (ms: number) => {
			clock.t += ms;
		},
	};
}

type Harness = ReturnType<typeof makeHarness>;

function types(): string[] {
	return readRunEvents(RUN_ID).map((event) => event.type);
}

function typed(h: Harness): string[] {
	return [...h.ptys.claude.writes, ...h.ptys.codex.writes];
}

/** Claude prints the limit, the next tick starts the wait and pauses the workflow. */
async function hitLimit(h: Harness, message = LIMIT_WITH_RESET): Promise<void> {
	h.feed("claude", message);
	await h.tick();
}

const TICK_MS = 2000;
const PAUSE_ATTEMPTS = 5;

/** Claude hits a limit and every pause attempt fails until the wait is abandoned. */
async function failPauseUntilAbandoned(h: Harness): Promise<void> {
	for (let i = 0; i < PAUSE_ATTEMPTS; i++) {
		h.pauseWorkflow.mockRejectedValueOnce(new Error("broker unreachable"));
	}
	await hitLimit(h, LIMIT_NO_RESET);
	for (let i = 1; i < PAUSE_ATTEMPTS; i++) {
		h.advance(TICK_MS);
		await h.tick();
	}
}

function ev(type: RunEvent["type"], atMs: number, fields: Record<string, unknown> = {}): RunEvent {
	return { at: new Date(atMs).toISOString(), type, ...fields };
}

describe("limit controller", () => {
	const originalRoot = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-limit-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
		writeRunRecord(makeRecord());
	});
	afterEach(() => {
		if (originalRoot !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalRoot;
		else delete process.env.AI_WHISPER_STATE_ROOT;
		rmSync(root, { recursive: true, force: true });
	});

	it("records limit_wait with the parsed reset time before calling pauseWorkflow", async () => {
		const h = makeHarness();
		let seenAtPause: RunEvent[] = [];
		h.pauseWorkflow.mockImplementation(async () => {
			seenAtPause = readRunEvents(RUN_ID);
			h.status.value = "paused";
		});
		await hitLimit(h);
		expect(h.pauseWorkflow).toHaveBeenCalledWith(WORKFLOW_ID);
		expect(seenAtPause).toEqual([
			expect.objectContaining({
				type: "limit_wait",
				agent: "claude",
				detail: expect.stringContaining("You've hit your session limit"),
				resetAt: new Date(RESET_AT).toISOString(),
				workflowWas: "running",
			}),
		]);
	});

	it("keeps the wait when pauseWorkflow throws because the workflow already left running", async () => {
		const h = makeHarness();
		h.pauseWorkflow.mockImplementation(async () => {
			h.status.value = "halted";
			throw new Error(
				`pauseWorkflow: workflow ${WORKFLOW_ID} is halted, only running workflows can be paused`,
			);
		});
		await hitLimit(h);
		expect(types()).toEqual(["limit_wait"]);
		// The status re-read finds the halt; at the reset the halted workflow is resumed with the fixed message.
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		expect(h.resumeWorkflow).toHaveBeenCalledWith(WORKFLOW_ID, LIMIT_HALT_RESUME_MESSAGE);
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
	});

	it("keeps the wait and retries the pause on the next tick when pauseWorkflow throws for another reason", async () => {
		const h = makeHarness();
		h.pauseWorkflow.mockRejectedValueOnce(new Error("broker unreachable"));
		await hitLimit(h);
		expect(types()).toEqual(["limit_wait"]);
		expect(h.status.value).toBe("running");
		h.advance(TICK_MS);
		await h.tick();
		expect(h.pauseWorkflow).toHaveBeenCalledTimes(2);
		expect(h.status.value).toBe("paused");
		expect(types()).toEqual(["limit_wait"]);
		// The wait goes on as usual: the workflow is resumed at the reset.
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
		expect(h.status.value).toBe("running");
	});

	it("abandons the wait after 5 consecutive pause failures", async () => {
		const h = makeHarness();
		await failPauseUntilAbandoned(h);
		expect(h.pauseWorkflow).toHaveBeenCalledTimes(PAUSE_ATTEMPTS);
		expect(types()).toEqual(["limit_wait", "limit_wait_abandoned"]);
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({
			agent: "claude",
			reason: "could not pause the workflow: broker unreachable",
		});
		// Idle again: the next limit sighting retries.
		h.advance(5 * MINUTE);
		await hitLimit(h, LIMIT_NO_RESET);
		expect(h.pauseWorkflow).toHaveBeenCalledTimes(PAUSE_ATTEMPTS + 1);
		expect(types()).toEqual(["limit_wait", "limit_wait_abandoned", "limit_wait"]);
		expect(h.status.value).toBe("paused");
	});

	it("at the reset time, resumes the workflow and types nothing", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t - 1);
		await h.tick();
		expect(h.resumeWorkflow).not.toHaveBeenCalled();
		h.advance(1);
		await h.tick();
		expect(h.resumeWorkflow).toHaveBeenCalledTimes(1);
		expect(h.resumeWorkflow.mock.calls[0]).toEqual([WORKFLOW_ID, undefined]);
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
		expect(typed(h)).toEqual([]);
	});

	it("agent output after the resume ends the watch with nothing typed", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		h.advance(MINUTE);
		h.feed("claude", "Continuing with the plan.\n");
		await h.tick();
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		expect(typed(h)).toEqual([]);
		expect(types()).not.toContain("limit_nudge");
	});

	it("with no agent output for 10 minutes after the resume, types the continue line into the limited agent only, once, and records limit_nudge", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		h.advance(LIMIT_NUDGE_AFTER_MS - 1);
		await h.tick();
		expect(typed(h)).toEqual([]);
		h.advance(1);
		await h.tick();
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		expect(h.ptys.claude.writes).toEqual([CONTINUE_LINE, "\r"]);
		expect(h.ptys.codex.writes).toEqual([]);
		expect(readRunEvents(RUN_ID).filter((e) => e.type === "limit_nudge")).toEqual([
			expect.objectContaining({ agent: "claude" }),
		]);
	});

	it("agent output after the resume records limit_agent_continued", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		// A blank redraw and the mount's own lines are not the agent continuing.
		h.feed("claude", "\x1b[?25h\r\n  \x1b[0m");
		h.feed("claude", "\x1b[2K\r[ai-whisper] Reminder: handoff ho_1 is still unread.\r\n");
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
		h.advance(MINUTE);
		h.feed("claude", "Continuing with the plan.\n");
		await h.tick();
		expect(readRunEvents(RUN_ID).at(-1)).toEqual({
			at: new Date(h.clock.t).toISOString(),
			type: "limit_agent_continued",
			agent: "claude",
		});
		// Recorded once: later output is ordinary work.
		h.advance(MINUTE);
		h.feed("claude", "Running the tests.\n");
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_agent_continued"]);
	});

	it("after a nudge, agent output still records limit_agent_continued and no second nudge is typed", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_nudge"]);
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		h.advance(MINUTE);
		h.feed("claude", "Picking the task up again.\n");
		await h.tick();
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_nudge", "limit_agent_continued"]);
		expect(h.ptys.claude.writes).toEqual([CONTINUE_LINE, "\r"]);
	});

	it("a halted resume also watches and records limit_agent_continued", async () => {
		const h = makeHarness();
		h.status.value = "halted";
		await hitLimit(h);
		expect(readRunEvents(RUN_ID)[0]).toMatchObject({ type: "limit_wait", workflowWas: "halted" });
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		expect(h.resumeWorkflow).toHaveBeenCalledWith(WORKFLOW_ID, LIMIT_HALT_RESUME_MESSAGE);
		// A halted resume sends a fresh handoff: no nudge, however long the agent is silent.
		h.advance(2 * LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		expect(typed(h)).toEqual([]);
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
		h.feed("claude", "Starting the phase again.\n");
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_agent_continued"]);
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({ agent: "claude" });
	});

	it("a paused-workflow wait also watches and records limit_agent_continued", async () => {
		const h = makeHarness();
		h.status.value = "paused";
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		h.advance(MINUTE);
		h.feed("claude", "Continuing.\n");
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_agent_continued"]);
	});

	it("a fresh limit during the watch starts a new wait instead of recording limit_agent_continued", async () => {
		const h = makeHarness();
		await hitLimit(h, LIMIT_NO_RESET);
		h.advance(LIMIT_RETRY_MS);
		await h.tick();
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		await hitLimit(h, LIMIT_NO_RESET);
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_nudge", "limit_wait"]);
		expect(h.status.value).toBe("paused");
	});

	it("the mount's own [ai-whisper] lines and blank redraws are not agent output", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		h.advance(MINUTE);
		h.feed("claude", "\x1b[2K\r[ai-whisper] Reminder: handoff ho_1 is still unread.\r\n");
		h.feed("claude", "\x1b[?25h\r\n  \x1b[0m");
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		expect(h.ptys.claude.writes).toEqual([CONTINUE_LINE, "\r"]);
	});

	it("does not nudge when the workflow is no longer running at the 10-minute mark", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		h.status.value = "paused";
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		h.status.value = "running";
		h.advance(LIMIT_NUDGE_AFTER_MS);
		await h.tick();
		expect(typed(h)).toEqual([]);
		expect(types()).not.toContain("limit_nudge");
	});

	it("retries after 15 minutes when no reset time is readable", async () => {
		const h = makeHarness();
		await hitLimit(h, LIMIT_NO_RESET);
		expect(readRunEvents(RUN_ID)[0]).toMatchObject({ type: "limit_wait", resetAt: null });
		h.advance(LIMIT_RETRY_MS - 1);
		await h.tick();
		expect(h.resumeWorkflow).not.toHaveBeenCalled();
		h.advance(1);
		await h.tick();
		expect(h.resumeWorkflow).toHaveBeenCalledTimes(1);
		expect(typed(h)).toEqual([]);
	});

	it("a second limit straight after the resume starts a new wait", async () => {
		const h = makeHarness();
		await hitLimit(h, LIMIT_NO_RESET);
		h.advance(LIMIT_RETRY_MS);
		await h.tick();
		expect(h.status.value).toBe("running");
		await hitLimit(h, LIMIT_NO_RESET);
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_wait"]);
		expect(h.pauseWorkflow).toHaveBeenCalledTimes(2);
		expect(h.status.value).toBe("paused");
	});

	it("a limit followed by a halt resumes the halted workflow with the fixed message and types nothing", async () => {
		const h = makeHarness();
		// The pause fails, so the wait is abandoned and the workflow keeps running.
		await failPauseUntilAbandoned(h);
		expect(types()).toEqual(["limit_wait", "limit_wait_abandoned"]);
		// The workflow then escalates the silent agent.
		h.advance(10 * MINUTE);
		h.status.value = "halted";
		await h.tick();
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({
			type: "limit_wait",
			agent: "claude",
			workflowWas: "halted",
		});
		h.advance(LIMIT_RETRY_MS);
		await h.tick();
		expect(h.resumeWorkflow).toHaveBeenCalledWith(WORKFLOW_ID, LIMIT_HALT_RESUME_MESSAGE);
		expect(types().at(-1)).toBe("limit_resumed");
		expect(typed(h)).toEqual([]);
	});

	it("a halt during the watch, with no agent output since the resume, is treated as a limit halt", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		h.advance(5 * MINUTE);
		h.status.value = "halted";
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_wait"]);
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({ agent: "claude", workflowWas: "halted" });
		await h.tick();
		expect(h.resumeWorkflow).toHaveBeenLastCalledWith(WORKFLOW_ID, LIMIT_HALT_RESUME_MESSAGE);
		expect(types().at(-1)).toBe("limit_resumed");
		expect(typed(h)).toEqual([]);
	});

	it("a halt with no preceding limit is left alone", async () => {
		const h = makeHarness();
		await h.tick();
		h.status.value = "halted";
		await h.tick();
		h.advance(HOUR);
		await h.tick();
		expect(types()).toEqual([]);
		expect(h.resumeWorkflow).not.toHaveBeenCalled();
	});

	it("a halt after the limited agent produced new output is left alone", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		h.advance(MINUTE);
		h.feed("claude", "Back at work: running the tests.\n");
		await h.tick();
		h.advance(5 * MINUTE);
		h.status.value = "halted";
		await h.tick();
		h.advance(HOUR);
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_agent_continued"]);
		expect(h.resumeWorkflow).toHaveBeenCalledTimes(1);
	});

	it("a limit shown after an unrelated halt leaves the halt alone", async () => {
		const h = makeHarness();
		await h.tick();
		// The evaluator escalates on max rounds; the halt waits for the supervisor.
		h.status.value = "halted";
		await h.tick();
		h.advance(MINUTE);
		await hitLimit(h);
		h.advance(HOUR);
		await h.tick();
		expect(types()).toEqual([]);
		expect(h.resumeWorkflow).not.toHaveBeenCalled();
	});

	it("after a halted resume, a halt with no new limit message is left alone", async () => {
		const h = makeHarness();
		await failPauseUntilAbandoned(h);
		h.advance(10 * MINUTE);
		h.status.value = "halted";
		await h.tick();
		h.advance(LIMIT_RETRY_MS);
		await h.tick();
		expect(h.resumeWorkflow).toHaveBeenCalledWith(WORKFLOW_ID, LIMIT_HALT_RESUME_MESSAGE);
		expect(h.status.value).toBe("running");
		await h.tick();
		const before = types();
		// The fresh handoff goes unanswered and the workflow halts again, with no new limit message.
		h.advance(10 * MINUTE);
		h.status.value = "halted";
		await h.tick();
		h.advance(HOUR);
		await h.tick();
		expect(types()).toEqual(before);
		expect(h.resumeWorkflow).toHaveBeenCalledTimes(1);
	});

	it("does not resume a halt that came after someone else paused the workflow", async () => {
		const h = makeHarness();
		h.status.value = "paused";
		await hitLimit(h);
		h.status.value = "halted";
		await h.tick();
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		expect(h.resumeWorkflow).not.toHaveBeenCalled();
		expect(h.status.value).toBe("halted");
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
	});

	it("does not resume a workflow that someone else paused", async () => {
		const h = makeHarness();
		h.status.value = "paused";
		await hitLimit(h);
		expect(h.pauseWorkflow).not.toHaveBeenCalled();
		expect(readRunEvents(RUN_ID)[0]).toMatchObject({ type: "limit_wait", workflowWas: "paused" });
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		expect(h.resumeWorkflow).not.toHaveBeenCalled();
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
		expect(h.status.value).toBe("paused");
	});

	it("after 24 hours of consecutive waits, halts for recovery with the expiry reason, records limit_wait_expired and types nothing", async () => {
		const h = makeHarness();
		const start = h.clock.t;
		await hitLimit(h, LIMIT_NO_RESET);
		while (h.haltForRecovery.mock.calls.length === 0) {
			h.advance(LIMIT_RETRY_MS);
			await h.tick();
			if (h.status.value === "running") await hitLimit(h, LIMIT_NO_RESET);
			expect(h.clock.t - start).toBeLessThanOrEqual(24 * HOUR);
		}
		expect(h.clock.t - start).toBe(24 * HOUR);
		expect(h.haltForRecovery).toHaveBeenCalledWith(WORKFLOW_ID, LIMIT_EXPIRED_REASON);
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({ type: "limit_wait_expired" });
		expect(typed(h)).toEqual([]);
		// Idle afterwards: nothing more happens to the halted workflow.
		h.advance(HOUR);
		await h.tick();
		expect(types().at(-1)).toBe("limit_wait_expired");
		expect(h.resumeWorkflow).toHaveBeenCalledTimes(95);
	});

	it("consecutiveLimitWaitMs counts across a limit_wait_abandoned and stops at a judgement_resume", () => {
		const events = [
			ev("limit_wait", T0),
			ev("limit_resumed", T0 + 2 * HOUR),
			ev("judgement_resume", T0 + 2 * HOUR + MINUTE),
			ev("limit_wait", T0 + 2 * HOUR + 10 * MINUTE),
			ev("limit_wait_abandoned", T0 + 5 * HOUR),
			ev("restart", T0 + 5 * HOUR),
			ev("limit_wait", T0 + 5 * HOUR + 10 * MINUTE),
		];
		// 2 h 50 min before the restart and 1 h after it; the wait before the judgement resume does not count.
		expect(consecutiveLimitWaitMs(events, T0 + 6 * HOUR + 10 * MINUTE)).toBe(3 * HOUR + 50 * MINUTE);
	});

	it("consecutiveLimitWaitMs keeps the count across a long restart gap with no progress", () => {
		const events = [
			ev("limit_wait", T0),
			ev("limit_wait_abandoned", T0 + 10 * HOUR),
			ev("restart", T0 + 10 * HOUR + 36 * MINUTE),
			ev("limit_wait", T0 + 10 * HOUR + 37 * MINUTE),
		];
		const now = T0 + 24 * HOUR + 37 * MINUTE;
		expect(consecutiveLimitWaitMs(events, now)).toBe(24 * HOUR);
	});

	it("consecutiveLimitWaitMs keeps the count across a long gap even without a restart event", () => {
		const events = [ev("limit_wait", T0), ev("limit_resumed", T0 + HOUR), ev("limit_wait", T0 + HOUR + 31 * MINUTE)];
		expect(consecutiveLimitWaitMs(events, T0 + 2 * HOUR + 31 * MINUTE)).toBe(2 * HOUR);
	});

	it("consecutiveLimitWaitMs restarts the count after limit_agent_continued between waits", () => {
		const events = [
			ev("limit_wait", T0),
			ev("limit_resumed", T0 + HOUR),
			ev("limit_agent_continued", T0 + HOUR + MINUTE, { agent: "claude" }),
			ev("limit_wait", T0 + HOUR + 2 * MINUTE),
		];
		expect(consecutiveLimitWaitMs(events, T0 + 3 * HOUR + 2 * MINUTE)).toBe(2 * HOUR);
	});

	it("a wait that outlasts a clock jump of 3 hours resumes on the next tick", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(3 * HOUR);
		await h.tick();
		expect(h.resumeWorkflow).toHaveBeenCalledTimes(1);
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
	});

	it("does not count the limit message's own redraw as output", async () => {
		const h = makeHarness();
		h.status.value = "halted";
		h.feed("claude", "You've hit your session limit");
		h.advance(1000);
		h.feed("claude", " · resets 3pm (UTC)\n");
		await h.tick();
		expect(readRunEvents(RUN_ID)).toEqual([
			expect.objectContaining({ type: "limit_wait", workflowWas: "halted" }),
		]);
	});

	it("limit_nudge neither opens nor closes a wait", () => {
		appendRunEvent(RUN_ID, ev("limit_wait", T0));
		appendRunEvent(RUN_ID, ev("limit_nudge", T0 + 1));
		expect(inLimitWait(readRunEvents(RUN_ID))).toBe(true);
		expect(
			inLimitWait([ev("limit_wait", T0), ev("limit_resumed", T0 + 1), ev("limit_nudge", T0 + 2)]),
		).toBe(false);
	});

	it("limit_agent_continued neither opens nor closes a wait and is not shown in the timeline", () => {
		const open = [ev("limit_wait", T0), ev("limit_agent_continued", T0 + MINUTE, { agent: "claude" })];
		expect(inLimitWait(open)).toBe(true);
		expect(consecutiveLimitWaitMs(open, T0 + HOUR)).toBe(HOUR);
		const closed = [
			ev("limit_wait", T0),
			ev("limit_resumed", T0 + HOUR),
			ev("limit_agent_continued", T0 + 2 * HOUR, { agent: "claude" }),
		];
		expect(inLimitWait(closed)).toBe(false);
		// The agent's own output after the resume is progress, so the finished wait no longer counts toward the next one.
		expect(consecutiveLimitWaitMs(closed, T0 + 2 * HOUR)).toBe(0);
		expect(runEventEntries([ev("limit_agent_continued", T0, { agent: "claude" })])).toEqual([]);
	});

	it("consecutiveLimitWaitMs restarts the count after limit_progress between waits; limit_progress is not a wait and not shown", () => {
		const events = [
			ev("limit_wait", T0),
			ev("limit_wait_abandoned", T0 + 10 * HOUR),
			ev("restart", T0 + 10 * HOUR),
			ev("limit_progress", T0 + 30 * HOUR, { handbackAt: new Date(T0 + 29 * HOUR).toISOString() }),
			ev("limit_wait", T0 + 40 * HOUR),
		];
		expect(consecutiveLimitWaitMs(events, T0 + 54 * HOUR)).toBe(14 * HOUR);
		expect(inLimitWait(events.slice(0, 4))).toBe(false);
		expect(runEventEntries([events[3]!])).toEqual([]);
	});

	/** The events a lost host and `auto-run restart` leave behind: 10 h of waiting, then an abandoned wait. */
	function seedRestartAfterWait(): void {
		appendRunEvent(RUN_ID, ev("workflow_started", T0 - HOUR, { workflowId: WORKFLOW_ID }));
		appendRunEvent(RUN_ID, ev("limit_wait", T0, { agent: "claude" }));
		appendRunEvent(RUN_ID, ev("limit_wait_abandoned", T0 + 10 * HOUR));
		appendRunEvent(RUN_ID, ev("restart", T0 + 10 * HOUR, { resume: true, workflowWas: "paused" }));
		appendRunEvent(RUN_ID, ev("restart_resumed", T0 + 10 * HOUR + MINUTE, { workflowId: WORKFLOW_ID }));
	}

	it("after a restart, a handback replied after the abandoned wait records limit_progress once, so a new wait starts a fresh count", async () => {
		seedRestartAfterWait();
		const h = makeHarness();
		h.advance(10 * HOUR + 2 * MINUTE);
		await h.tick();
		expect(types().at(-1)).toBe("restart_resumed");
		// The pair works for days and the workflow records a handback.
		h.advance(3 * 24 * HOUR);
		h.handback.at = new Date(h.clock.t - HOUR).toISOString();
		await h.tick();
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({ type: "limit_progress", handbackAt: h.handback.at });
		h.advance(TICK_MS);
		await h.tick();
		expect(types().filter((type) => type === "limit_progress")).toHaveLength(1);

		await hitLimit(h, LIMIT_NO_RESET);
		const waitStart = h.clock.t;
		while (h.clock.t - waitStart < 14 * HOUR) {
			h.advance(LIMIT_RETRY_MS);
			await h.tick();
			if (h.status.value === "running") await hitLimit(h, LIMIT_NO_RESET);
		}
		expect(h.haltForRecovery).not.toHaveBeenCalled();
		expect(consecutiveLimitWaitMs(readRunEvents(RUN_ID), h.clock.t)).toBe(14 * HOUR);
	});

	it("after a restart with no handback since the abandoned wait, a new wait adds to the old one and expires", async () => {
		seedRestartAfterWait();
		const h = makeHarness();
		// A handback from before the wait ended is not progress after it.
		h.handback.at = new Date(T0 - MINUTE).toISOString();
		h.advance(10 * HOUR + 2 * MINUTE);
		await hitLimit(h, LIMIT_NO_RESET);
		const waitStart = h.clock.t;
		while (h.haltForRecovery.mock.calls.length === 0) {
			h.advance(LIMIT_RETRY_MS);
			await h.tick();
			if (h.status.value === "running") await hitLimit(h, LIMIT_NO_RESET);
			expect(h.clock.t - waitStart).toBeLessThanOrEqual(14 * HOUR);
		}
		expect(h.clock.t - waitStart).toBe(14 * HOUR);
		expect(types()).not.toContain("limit_progress");
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({ type: "limit_wait_expired" });
	});

	it("a wait abandoned after failed pauses, followed by a handback, records limit_progress and resets the count", async () => {
		const h = makeHarness();
		await failPauseUntilAbandoned(h);
		expect(types()).toEqual(["limit_wait", "limit_wait_abandoned"]);
		h.advance(TICK_MS);
		await h.tick();
		expect(h.lastHandbackAt).toHaveBeenCalledWith(WORKFLOW_ID);
		expect(types()).toEqual(["limit_wait", "limit_wait_abandoned"]);
		h.advance(2 * HOUR);
		h.handback.at = new Date(h.clock.t).toISOString();
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_wait_abandoned", "limit_progress"]);
		await hitLimit(h, LIMIT_NO_RESET);
		h.advance(HOUR);
		expect(consecutiveLimitWaitMs(readRunEvents(RUN_ID), h.clock.t)).toBe(HOUR);
	});

	it("a normal resume whose agent works and hands back before the next tick records limit_agent_continued, not limit_progress", async () => {
		const h = makeHarness();
		await hitLimit(h);
		h.advance(RESET_AT - h.clock.t);
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed"]);
		// The open wait was checked for handbacks; once it ended, the watch is the agent's to settle.
		h.lastHandbackAt.mockClear();
		// The agent prints its work, then its handback reaches the database, all between two ticks.
		h.advance(MINUTE);
		h.feed("claude", "Back at work: running the tests.\n");
		h.handback.at = new Date(h.clock.t).toISOString();
		h.advance(TICK_MS);
		await h.tick();
		h.advance(TICK_MS);
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_resumed", "limit_agent_continued"]);
		expect(h.lastHandbackAt).not.toHaveBeenCalled();
	});

	/** Claude waits with no readable reset time, retrying every 15 minutes, until `hours` of waiting are done; ends resumed and watching. */
	async function waitHours(h: Harness, hours: number): Promise<void> {
		const start = h.clock.t;
		await hitLimit(h, LIMIT_NO_RESET);
		for (;;) {
			h.advance(LIMIT_RETRY_MS);
			await h.tick();
			if (h.clock.t - start >= hours * HOUR) return;
			await hitLimit(h, LIMIT_NO_RESET);
		}
	}

	it("work and a handback by the resumed agent, then the other agent's limit before the next tick, end the earlier chain", async () => {
		const h = makeHarness();
		await waitHours(h, 12);
		expect(types().at(-1)).toBe("limit_resumed");
		h.advance(MINUTE);
		h.feed("claude", "Back at work: running the tests.\n");
		h.handback.at = new Date(h.clock.t).toISOString();
		h.advance(MINUTE);
		h.feed("codex", LIMIT_NO_RESET);
		await h.tick();
		expect(types().slice(-3)).toEqual(["limit_resumed", "limit_agent_continued", "limit_wait"]);
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({ agent: "codex" });
		const waitStart = h.clock.t;
		while (h.clock.t - waitStart < 12 * HOUR) {
			h.advance(LIMIT_RETRY_MS);
			await h.tick();
			if (h.status.value === "running") {
				h.feed("codex", LIMIT_NO_RESET);
				await h.tick();
			}
		}
		expect(h.haltForRecovery).not.toHaveBeenCalled();
		expect(types()).not.toContain("limit_progress");
	});

	it("a handback lookup that fails as a new wait starts is retried during the wait and splits the count at the handback", async () => {
		seedRestartAfterWait();
		const h = makeHarness();
		h.advance(10 * HOUR + 2 * MINUTE);
		const handbackAt = new Date(h.clock.t - MINUTE).toISOString();
		h.handback.at = handbackAt;
		h.lastHandbackAt.mockImplementationOnce(() => {
			throw new Error("database is locked");
		});
		await hitLimit(h, LIMIT_NO_RESET);
		expect(types().at(-1)).toBe("limit_wait");
		const waitStart = h.clock.t;
		h.advance(TICK_MS);
		await h.tick();
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({ type: "limit_progress", handbackAt });
		while (h.clock.t - waitStart < 14 * HOUR) {
			h.advance(LIMIT_RETRY_MS);
			await h.tick();
			if (h.status.value === "running") await hitLimit(h, LIMIT_NO_RESET);
		}
		expect(h.haltForRecovery).not.toHaveBeenCalled();
		expect(types().filter((type) => type === "limit_progress")).toHaveLength(1);
		// Only the new wait counts: the 10 h before the restart ended at the handback.
		expect(consecutiveLimitWaitMs(readRunEvents(RUN_ID), h.clock.t)).toBe(h.clock.t - waitStart);
	});

	it("a handback during the run's first wait splits it at the handback, once", async () => {
		const h = makeHarness();
		await hitLimit(h, LIMIT_NO_RESET);
		const waitStart = h.clock.t;
		h.advance(5 * MINUTE);
		await h.tick();
		expect(types()).toEqual(["limit_wait"]);
		// The other agent's in-flight turn hands back while the workflow is paused.
		const handbackAt = new Date(h.clock.t).toISOString();
		h.handback.at = handbackAt;
		h.advance(TICK_MS);
		await h.tick();
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({ type: "limit_progress", handbackAt });
		h.handback.at = new Date(h.clock.t).toISOString();
		h.advance(TICK_MS);
		await h.tick();
		expect(types()).toEqual(["limit_wait", "limit_progress"]);
		expect(consecutiveLimitWaitMs(readRunEvents(RUN_ID), h.clock.t)).toBe(h.clock.t - Date.parse(handbackAt));
		expect(Date.parse(handbackAt)).toBeGreaterThan(waitStart);
	});

	it("logs a failing handback lookup once per failure streak and once when it recovers", async () => {
		const h = makeHarness();
		await failPauseUntilAbandoned(h);
		h.log.mockClear();
		h.lastHandbackAt.mockImplementation(() => {
			throw new Error("database is locked");
		});
		for (let i = 0; i < 5; i++) {
			h.advance(TICK_MS);
			await h.tick();
		}
		expect(h.log.mock.calls.map(([line]) => line)).toEqual([
			"limit wait: reading the workflow's handbacks failed: database is locked",
		]);
		h.lastHandbackAt.mockImplementation(() => h.handback.at);
		for (let i = 0; i < 3; i++) {
			h.advance(TICK_MS);
			await h.tick();
		}
		expect(h.log.mock.calls.map(([line]) => line)).toEqual([
			"limit wait: reading the workflow's handbacks failed: database is locked",
			"limit wait: reading the workflow's handbacks works again",
		]);
	});

	it("consecutiveLimitWaitMs places limit_progress at its handback time, not where it was appended", () => {
		const base = [
			ev("limit_wait", T0),
			ev("limit_wait_abandoned", T0 + 10 * HOUR),
			ev("limit_wait", T0 + 10 * HOUR + 2 * MINUTE),
		];
		const at = (ms: number) => ({ handbackAt: new Date(ms).toISOString() });
		const now = T0 + 24 * HOUR;
		// Appended during the new wait, for a handback in the gap before it: the earlier wait no longer counts.
		const inGap = [...base, ev("limit_progress", T0 + 10 * HOUR + 3 * MINUTE, at(T0 + 10 * HOUR + MINUTE))];
		expect(consecutiveLimitWaitMs(inGap, now)).toBe(now - (T0 + 10 * HOUR + 2 * MINUTE));
		// A handback during the open wait splits it at the handback.
		const inWait = [...base, ev("limit_progress", T0 + 12 * HOUR, at(T0 + 11 * HOUR))];
		expect(consecutiveLimitWaitMs(inWait, now)).toBe(now - (T0 + 11 * HOUR));
		// A handback inside the earlier wait splits that wait.
		const inEarlier = [...base, ev("limit_progress", T0 + 12 * HOUR, at(T0 + 9 * HOUR))];
		expect(consecutiveLimitWaitMs(inEarlier, now)).toBe(HOUR + (now - (T0 + 10 * HOUR + 2 * MINUTE)));
	});

	it("does not ask for handbacks while no finished wait awaits progress, and survives a failed read", async () => {
		const h = makeHarness();
		await h.tick();
		expect(h.lastHandbackAt).not.toHaveBeenCalled();
		await failPauseUntilAbandoned(h);
		h.lastHandbackAt.mockImplementationOnce(() => {
			throw new Error("database is locked");
		});
		h.advance(TICK_MS);
		await h.tick();
		expect(h.log).toHaveBeenCalledWith(expect.stringMatching(/database is locked/));
		h.handback.at = new Date(h.clock.t).toISOString();
		h.advance(TICK_MS);
		await h.tick();
		expect(types().at(-1)).toBe("limit_progress");
	});
});
