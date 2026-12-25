import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAutoRunResume } from "../packages/cli/src/commands/auto-run/resume.ts";
import { isParked, type WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import {
	appendRunEvent,
	readRunEvents,
	writeRunRecord,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import type { StateReader } from "../packages/cli/src/auto-run/state-reader.ts";
import { observeRun } from "../packages/cli/src/auto-run/wait.ts";

const T0 = "2026-11-29T12:00:00.000Z";

function snapshot(over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
	return {
		status: "halted",
		haltReason: "reviewer rejected twice",
		updatedAt: T0,
		phaseName: "implement",
		round: 2,
		latestPhaseRun: null,
		...over,
	};
}

function readerOf(workflow: WorkflowSnapshot | null): StateReader {
	return {
		readCollabForWorkspace: () => null,
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: () => workflow,
	};
}

function makeRecord(over: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: "ar_20261129120000_0a1",
		name: "nightly",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/nightly",
		branch: "feat/nightly",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: T0,
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: "w1",
		...over,
	};
}

describe("auto-run resume", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-resume-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	function resume(
		over: Partial<Parameters<typeof runAutoRunResume>[0]> = {},
		workflow: WorkflowSnapshot | null = snapshot(),
		withoutReason = false,
	) {
		const resumeWorkflow = vi.fn(async () => {});
		const input: Parameters<typeof runAutoRunResume>[0] = {
			run: "ar_20261129120000_0a1",
			message: "Use the existing helper.",
			reason: "Stays within the approved spec.",
			by: "supervisor",
			origin: null,
			reader: readerOf(workflow),
			isHostAlive: () => true,
			resumeWorkflow,
			now: () => T0,
			...over,
		};
		if (withoutReason) delete input.reason;
		const promise = runAutoRunResume(input);
		return { promise, resumeWorkflow };
	}

	function judgementResumes(count: number): void {
		for (let i = 0; i < count; i++) {
			appendRunEvent("ar_20261129120000_0a1", { at: T0, type: "judgement_resume" });
		}
	}

	beforeEach(() => {
		writeRunRecord(makeRecord());
	});

	it("refuses an empty message", async () => {
		const { promise, resumeWorkflow } = resume({ message: "  " });
		await expect(promise).rejects.toThrow("--message is required.");
		expect(resumeWorkflow).not.toHaveBeenCalled();
	});

	it("refuses a supervisor resume without a reason", async () => {
		const { promise } = resume({ reason: " " });
		await expect(promise).rejects.toThrow(
			"--reason is required for a judgement resume: say why this stays within the approved input (spec, brief, bug report or goal).",
		);
		await expect(resume({}, snapshot(), true).promise).rejects.toThrow("--reason is required");
	});

	it("refuses a supervisor resume while the run waits for a usage limit", async () => {
		appendRunEvent("ar_20261129120000_0a1", { at: T0, type: "limit_wait" });
		const { promise } = resume();
		await expect(promise).rejects.toThrow(
			"auto-run nightly is waiting for a usage limit to reset; the host resumes it.",
		);
	});

	it("an operator resume during a limit wait resumes the paused workflow and records operator_resume", async () => {
		appendRunEvent("ar_20261129120000_0a1", { at: T0, type: "limit_wait", agent: "codex" });
		const { promise, resumeWorkflow } = resume(
			{ by: "operator", message: "The limit has reset; continue." },
			snapshot({ status: "paused", haltReason: null }),
			true,
		);
		await expect(promise).resolves.toBe("Resumed auto-run nightly with the operator's decision.");
		expect(resumeWorkflow).toHaveBeenCalledWith(
			expect.objectContaining({ runId: "ar_20261129120000_0a1" }),
			"The limit has reset; continue.",
		);
		expect(readRunEvents("ar_20261129120000_0a1").at(-1)).toMatchObject({
			type: "operator_resume",
			message: "The limit has reset; continue.",
		});
	});

	it("an operator resume during a limit wait also resumes a halted workflow", async () => {
		appendRunEvent("ar_20261129120000_0a1", { at: T0, type: "limit_wait", agent: "codex" });
		const { promise, resumeWorkflow } = resume({ by: "operator" }, snapshot(), true);
		await expect(promise).resolves.toBe("Resumed auto-run nightly with the operator's decision.");
		expect(resumeWorkflow).toHaveBeenCalledTimes(1);
	});

	it("an operator resume during a limit wait refuses a workflow that is already running", async () => {
		appendRunEvent("ar_20261129120000_0a1", { at: T0, type: "limit_wait", agent: "codex" });
		const { promise, resumeWorkflow } = resume(
			{ by: "operator" },
			snapshot({ status: "running", haltReason: null }),
			true,
		);
		await expect(promise).rejects.toThrow(
			"auto-run nightly is not paused or halted (workflow is running).",
		);
		expect(resumeWorkflow).not.toHaveBeenCalled();
	});

	it("refuses when the run has no live pair, after the limit-wait check and before the halted check", async () => {
		const { promise, resumeWorkflow } = resume({ isHostAlive: () => false });
		await expect(promise).rejects.toThrow(
			"auto-run nightly has no live pair; restart it before resuming.",
		);
		expect(resumeWorkflow).not.toHaveBeenCalled();
		expect(readRunEvents("ar_20261129120000_0a1")).toEqual([]);
		// Not halted and no live pair: the missing pair is what is reported.
		await expect(resume({ isHostAlive: () => false }, snapshot({ status: "running" })).promise).rejects.toThrow(
			"has no live pair",
		);
		appendRunEvent("ar_20261129120000_0a1", { at: T0, type: "limit_wait" });
		await expect(resume({ isHostAlive: () => false }).promise).rejects.toThrow(
			"is waiting for a usage limit to reset",
		);
	});

	it("refuses a workflow that is not halted", async () => {
		const { promise } = resume({}, snapshot({ status: "running" }));
		await expect(promise).rejects.toThrow(
			"auto-run nightly is not halted (workflow is running).",
		);
	});

	it("refuses a workflow that has not started", async () => {
		await expect(resume({}, null).promise).rejects.toThrow(
			"auto-run nightly is not halted (workflow is not started).",
		);
		writeRunRecord(makeRecord({ workflowId: null }));
		await expect(resume({}, snapshot()).promise).rejects.toThrow(
			"auto-run nightly is not halted (workflow is not started).",
		);
	});

	it("the third judgement resume is refused when the cap is 2", async () => {
		judgementResumes(2);
		const { promise, resumeWorkflow } = resume();
		await expect(promise).rejects.toThrow(
			"auto-run nightly has used its 2 judgement resumes. Park it for the operator.",
		);
		expect(resumeWorkflow).not.toHaveBeenCalled();
		expect(readRunEvents("ar_20261129120000_0a1")).toHaveLength(2);
	});

	it("reports the resume count on success", async () => {
		judgementResumes(1);
		const { promise, resumeWorkflow } = resume();
		await expect(promise).resolves.toBe("Resumed auto-run nightly (judgement resume 2 of 2).");
		expect(resumeWorkflow).toHaveBeenCalledWith(
			expect.objectContaining({ runId: "ar_20261129120000_0a1" }),
			"Use the existing helper.",
		);
	});

	it("operator resumes are not counted and need no reason", async () => {
		judgementResumes(2);
		const { promise } = resume({ by: "operator" }, snapshot(), true);
		await expect(promise).resolves.toBe(
			"Resumed auto-run nightly with the operator's decision.",
		);
		const events = readRunEvents("ar_20261129120000_0a1");
		expect(events.at(-1)).toEqual({
			at: T0,
			type: "operator_resume",
			message: "Use the existing helper.",
			origin: null,
		});
		await expect(resume({ by: "supervisor" }).promise).rejects.toThrow("judgement resumes");
	});

	it("limit and restart events are not counted", async () => {
		// The restart's new pair is bound (pair_bound), so the resume is not refused as restarting.
		for (const type of ["limit_wait", "limit_resumed", "restart", "pair_bound", "limit_wait_expired"] as const) {
			appendRunEvent("ar_20261129120000_0a1", { at: T0, type });
		}
		await expect(resume().promise).resolves.toBe(
			"Resumed auto-run nightly (judgement resume 1 of 2).",
		);
	});

	it("no event is appended when resumeWorkflow throws", async () => {
		const { promise } = resume({
			resumeWorkflow: async () => {
				throw new Error("broker unreachable");
			},
		});
		await expect(promise).rejects.toThrow("broker unreachable");
		expect(readRunEvents("ar_20261129120000_0a1")).toEqual([]);
	});

	it("a judgement resume ends parking", async () => {
		const reader = readerOf(snapshot());
		const observe = () =>
			observeRun("ar_20261129120000_0a1", { reader, nowMs: Date.parse(T0), isHostAlive: () => true });
		const raw = observe();
		appendRunEvent("ar_20261129120000_0a1", {
			at: T0,
			type: "parked",
			reason: "needs a decision",
			outcome: "halted",
			condition: `halted|halted|${T0}|100`,
		});
		expect(isParked(observe())).toBe(true);
		expect(raw.workflow?.status).toBe("halted");
		await resume({ reader }).promise;
		expect(isParked(observe())).toBe(false);
	});

	it("the judgement_resume event carries the halt reason, reason and message", async () => {
		await resume().promise;
		expect(readRunEvents("ar_20261129120000_0a1")).toEqual([
			{
				at: T0,
				type: "judgement_resume",
				haltReason: "reviewer rejected twice",
				reason: "Stays within the approved spec.",
				message: "Use the existing helper.",
				origin: null,
			},
		]);
	});
});
