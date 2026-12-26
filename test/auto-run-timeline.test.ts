import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBrokerRuntime } from "../packages/broker/src/index.ts";
import {
	appendRunEvent,
	writeRunRecord,
	type RunEvent,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import {
	buildLifecycle,
	createStateReader,
	type LifecycleSources,
	type WorkflowHistory,
	type WorkflowHistoryReader,
} from "../packages/cli/src/auto-run/state-reader.ts";
import {
	HANDOFF_CUT,
	LAST_REVIEW_FILE,
	WORKSPACE_COPY_DIR,
	WORKSPACE_COPY_NOTE,
	mergeTimeline,
	rebuildTimeline,
	renderTimeline,
	runEventEntries,
	workflowEntries,
} from "../packages/cli/src/auto-run/timeline.ts";
import { parseClaudeTranscript, type TimelineEntry } from "../packages/cli/src/auto-run/transcripts.ts";
import { runAutoRunLog } from "../packages/cli/src/commands/auto-run/log.ts";

const RUN_ID = "ar_20261129100211_a1b2c3";
const SPEC = "docs/superpowers/specs/2026-11-29-auto-run-design.md";
const DAY = "2026-11-29";
const at = (time: string, day = DAY): string => `${day}T${time}.000Z`;

function makeRecord(overrides: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: RUN_ID,
		name: "topic",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/topic",
		branch: "feat/topic",
		baseCommit: "abc123",
		specPath: SPEC,
		specSha256: "deadbeef",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: at("10:02:00"),
		host: null,
		collabId: "collab_c1",
		workflowId: "wf_abc123",
		...overrides,
	};
}

function emptyHistory(overrides: Partial<WorkflowHistory> = {}): WorkflowHistory {
	return {
		workflow: { createdAt: at("10:02:11"), updatedAt: at("10:02:11"), status: "running", haltReason: null },
		phaseRuns: [],
		lifecycle: [],
		handoffs: [],
		...overrides,
	};
}

function sources(overrides: Partial<LifecycleSources>): LifecycleSources {
	return {
		workflow: emptyHistory().workflow,
		outbox: [{ eventName: "workflow.created", at: at("10:00:00") }],
		runEvents: [],
		escalatedRuns: [],
		...overrides,
	};
}

function statusEvent(
	status: string,
	statusAt: string,
	haltReason: string | null,
	phaseRunId: string | null,
): RunEvent {
	return { at: statusAt, type: "workflow_status", status, haltReason, statusAt, phaseRunId };
}

/** The lifecycle as rendered lines, for compact assertions. */
function lifecycleLines(input: Partial<LifecycleSources>): string[] {
	const lifecycle = buildLifecycle(sources(input));
	const history = emptyHistory({ lifecycle });
	return renderTimeline(workflowEntries(makeRecord(), history), []).trimEnd().split("\n");
}

function claudeLines(records: Array<Record<string, unknown>>): string[] {
	return records.map((r) => JSON.stringify(r));
}

let originalTz: string | undefined;
beforeAll(() => {
	originalTz = process.env.TZ;
	process.env.TZ = "UTC";
});
afterAll(() => {
	if (originalTz === undefined) delete process.env.TZ;
	else process.env.TZ = originalTz;
});

describe("timeline rendering", () => {
	it("the kickoff line names the type and its input", () => {
		const history = emptyHistory({
			lifecycle: [{ at: at("10:02:11"), name: "created", reason: null, key: null }],
		});
		const kickoff = (workflowType: string): string =>
			renderTimeline(workflowEntries(makeRecord({ workflowType }), history), []);
		expect(kickoff("complex-bug-fixing")).toContain(`kickoff complex-bug-fixing · bug report ${SPEC}`);
		expect(kickoff("ralph-loop")).toContain(`kickoff ralph-loop · goal ${SPEC}`);
		expect(kickoff("quick-task")).toContain(`kickoff quick-task · brief ${SPEC}`);
		expect(kickoff("future-type")).toContain(`kickoff future-type · input ${SPEC}`);
	});

	it("orders entries from the three sources by timestamp", () => {
		const history = emptyHistory({
			lifecycle: [{ at: at("10:02:11"), name: "created", reason: null, key: null }],
			handoffs: [
				{
					handoffId: "ho_1",
					phaseName: "plan-writing",
					round: 1,
					step: "implement",
					sender: "codex",
					target: "claude",
					requestText: "Write the implementation plan for the spec.",
					createdAt: at("10:02:14"),
					handbackText: null,
					handedBackAt: null,
					verdict: null,
					verdictAt: null,
					phaseRunId: null,
					status: "pending",
					resolvedAt: null,
					lastActivityAt: at("10:02:14"),
				},
				{
					handoffId: "ho_2",
					phaseName: "plan-writing",
					round: 1,
					step: "review",
					sender: "claude",
					target: "codex",
					requestText: "Review the plan.",
					createdAt: at("10:14:02"),
					handbackText: "Not approved: task 3 has no test for the stale case.",
					handedBackAt: at("10:19:40"),
					verdict: "findings",
					verdictAt: at("10:19:41"),
					phaseRunId: null,
					status: "handed_back",
					resolvedAt: at("10:19:40"),
					lastActivityAt: at("10:14:02"),
				},
			],
		});
		const transcript = parseClaudeTranscript(
			claudeLines([
				{
					type: "assistant",
					timestamp: at("10:02:20"),
					message: { content: [{ type: "text", text: "I'll start by reading the spec and writing the plan." }] },
				},
				{
					type: "assistant",
					timestamp: at("10:02:31"),
					message: { content: [{ type: "tool_use", name: "Read", input: { file_path: SPEC } }] },
				},
				{
					type: "user",
					timestamp: at("10:02:32"),
					message: { content: [{ type: "tool_result", content: "# spec text" }] },
				},
				{
					type: "assistant",
					timestamp: at("10:09:48"),
					message: {
						content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test --filter broker" } }],
					},
				},
			]),
			"claude",
		);
		const events: RunEvent[] = [
			{ at: at("10:41:07"), type: "limit_wait", agent: "claude", resetAt: at("11:00:00") },
			{ at: at("11:00:30"), type: "limit_resumed" },
			{
				at: at("11:52:16"),
				type: "judgement_resume",
				haltReason: "plan review hit its round limit",
				reason: "Judged within spec §4.",
				message: "Add the stale-case test to task 3.",
			},
		];

		const rendered = renderTimeline(
			mergeTimeline([workflowEntries(makeRecord(), history), runEventEntries(events), transcript]),
			[],
		);

		expect(rendered).toBe(
			[
				`10:02:11 [ai-whisper] kickoff sdd · spec ${SPEC} · claude implements, codex reviews`,
				"10:02:14 [ai-whisper] handoff codex → claude · plan-writing, round 1",
				"10:02:14 [ai-whisper → claude] Write the implementation plan for the spec.",
				"10:02:20 [claude] I'll start by reading the spec and writing the plan.",
				`10:02:31 [claude] Run Read(${SPEC})`,
				"10:09:48 [claude] Run Bash(pnpm test --filter broker)",
				"10:14:02 [ai-whisper] handoff claude → codex · plan-writing, round 1",
				"10:14:02 [ai-whisper → codex] Review the plan.",
				"10:19:40 [codex] Not approved: task 3 has no test for the stale case.",
				"10:19:41 [ai-whisper] verdict: findings",
				"10:41:07 [ai-whisper] limit wait: claude hit its usage limit, resets 11:00",
				"11:00:30 [ai-whisper] resumed after limit reset",
				'11:52:16 [supervisor] halted: "plan review hit its round limit". Judged within spec §4. Resumed with: "Add the stale-case test to task 3."',
				"",
			].join("\n"),
		);
	});

	it("a limit wait that ended without a resume of the host's own does not claim one", () => {
		const entries = runEventEntries([
			{ at: at("10:00:00"), type: "limit_resumed", agent: "claude" },
			{ at: at("11:00:00"), type: "limit_resumed", agent: "claude", by: "external" },
		]);
		expect(entries.map((entry) => entry.text)).toEqual([
			"resumed after limit reset",
			"limit wait ended: the workflow was already running",
		]);
	});

	it("workflowEntries marks handoff, request, handback and phase-start entries", () => {
		const history = emptyHistory({
			lifecycle: [{ at: at("10:00:00"), name: "created", reason: null, key: null }],
			phaseRuns: [
				{ phaseRunId: "wfp_1", phaseIndex: 0, phaseName: "plan-writing", startedAt: at("10:00:01"), endedAt: at("10:09:00"), outcome: "done" },
			],
			handoffs: [
				{
					handoffId: "ho_1",
					phaseName: "plan-writing",
					round: 1,
					step: "implement",
					sender: "codex",
					target: "claude",
					requestText: "Write the plan.",
					createdAt: at("10:00:02"),
					handbackText: "Done.",
					handedBackAt: at("10:05:00"),
					verdict: "approve",
					verdictAt: at("10:06:00"),
					phaseRunId: "wfp_1",
					status: "handed_back",
					resolvedAt: at("10:05:00"),
					lastActivityAt: at("10:05:00"),
				},
			],
		});
		expect(workflowEntries(makeRecord(), history).map((entry) => entry.ref)).toEqual([
			undefined,
			{ phaseRunId: "wfp_1" },
			{ handoffId: "ho_1", part: "header" },
			{ handoffId: "ho_1", part: "request" },
			{ handoffId: "ho_1", part: "handback" },
			undefined,
			undefined,
		]);
	});

	it("keeps source order for equal timestamps", () => {
		const entry = (text: string, time: string): TimelineEntry => ({
			at: at(time),
			actor: "ai-whisper",
			kind: "event",
			text,
		});
		const merged = mergeTimeline([
			[entry("first source", "10:00:05")],
			[entry("second source", "10:00:05"), entry("earlier", "10:00:01")],
			[entry("third source", "10:00:05")],
		]);
		expect(merged.map((e) => e.text)).toEqual(["earlier", "first source", "second source", "third source"]);
	});

	it("renders a tool call on one line with no result", () => {
		const entries = parseClaudeTranscript(
			claudeLines([
				{
					type: "assistant",
					timestamp: at("10:09:48"),
					message: {
						content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test --filter broker" } }],
					},
				},
				{
					type: "user",
					timestamp: at("10:09:59"),
					message: { content: [{ type: "tool_result", content: "PASS 12 tests\nall green" }] },
				},
			]),
			"claude",
		);
		expect(renderTimeline(entries, [])).toBe("10:09:48 [claude] Run Bash(pnpm test --filter broker)\n");
	});

	it("cuts a handoff block at 4,000 characters and adds the pointer with the handoff id", () => {
		const body = `Review the plan.\n${"x".repeat(HANDOFF_CUT)}`;
		const history = emptyHistory({
			handoffs: [
				{
					handoffId: "ho_long",
					phaseName: "plan-writing",
					round: 2,
					step: "review",
					sender: "claude",
					target: "codex",
					requestText: body,
					createdAt: at("10:14:02"),
					handbackText: "short reply",
					handedBackAt: at("10:15:00"),
					verdict: null,
					verdictAt: null,
					phaseRunId: null,
					status: "handed_back",
					resolvedAt: at("10:15:00"),
					lastActivityAt: at("10:14:02"),
				},
			],
		});
		const lines = renderTimeline(workflowEntries(makeRecord(), history), []).trimEnd().split("\n");
		expect(lines).toEqual([
			"10:14:02 [ai-whisper] handoff claude → codex · plan-writing, round 2",
			"10:14:02 [ai-whisper → codex] Review the plan.",
			`    ${"x".repeat(HANDOFF_CUT - "Review the plan.\n".length)}`,
			"    … (cut; run whisper handoff show ho_long for the rest)",
			"10:15:00 [codex] short reply",
		]);
	});

	it("writes a date line when the day changes", () => {
		const entries: TimelineEntry[] = [
			{ at: at("23:59:58"), actor: "ai-whisper", kind: "event", text: "before midnight" },
			{ at: at("00:00:03", "2026-11-30"), actor: "ai-whisper", kind: "event", text: "after midnight" },
			{ at: at("00:10:00", "2026-11-30"), actor: "ai-whisper", kind: "event", text: "same day" },
		];
		expect(renderTimeline(entries, [])).toBe(
			[
				"23:59:58 [ai-whisper] before midnight",
				"── 2026-11-30 ──",
				"00:00:03 [ai-whisper] after midnight",
				"00:10:00 [ai-whisper] same day",
				"",
			].join("\n"),
		);
	});

	it("words each run event", () => {
		const events: RunEvent[] = [
			{ at: at("10:00:00"), type: "host_started", pid: 1 },
			{ at: at("10:00:01"), type: "limit_wait", agent: "codex", resetAt: null },
			{ at: at("10:00:02"), type: "limit_wait_expired" },
			{ at: at("10:00:03"), type: "limit_wait_abandoned" },
			{ at: at("10:00:04"), type: "operator_resume", message: "use the v2 schema" },
			{ at: at("10:00:05"), type: "parked", reason: "spec does not say" },
			{ at: at("10:00:06"), type: "agent_exited", agent: "codex" },
			{ at: at("10:00:07"), type: "restart" },
			{ at: at("10:00:08"), type: "workflow_status", status: "running" },
			{ at: at("10:00:09"), type: "stopped" },
			{ at: at("10:00:10"), type: "host_exited", exit: "stopped" },
		];
		expect(renderTimeline(runEventEntries(events), []).trimEnd().split("\n")).toEqual([
			"10:00:00 [ai-whisper] host started",
			"10:00:01 [ai-whisper] limit wait: codex hit its usage limit, reset time unknown",
			"10:00:02 [ai-whisper] limit wait expired after 24 hours",
			"10:00:03 [ai-whisper] limit wait abandoned (host restarted)",
			'10:00:04 [supervisor] operator decision passed on: "use the v2 schema"',
			"10:00:05 [supervisor] parked for the operator: spec does not say",
			"10:00:06 [ai-whisper] codex exited",
			"10:00:07 [ai-whisper] restart",
			"10:00:09 [ai-whisper] stopped",
			"10:00:10 [ai-whisper] host exited",
		]);
	});

	it("words permission denials, waiting prompts and the halts they cause", () => {
		const reason = "agent was denied 3 permission prompts in one turn (last: main: Bash: rm x)";
		const halt = { type: "permission_halt" as const, reason, kind: "denials", eventIndex: 0 };
		const events: RunEvent[] = [
			{ at: at("10:00:00"), type: "permission_denied", tool: "Bash", agentId: null, subject: "rm x" },
			{ at: at("10:00:01"), type: "permission_prompt_waiting", tool: null, agentId: null, subject: null },
			{ at: at("10:00:02"), ...halt, status: "pending" },
			{ at: at("10:00:03"), ...halt, status: "failed" },
			{ at: at("10:00:04"), ...halt, status: "pending" },
			{ at: at("10:00:05"), ...halt, status: "done" },
		];
		const entries = runEventEntries(events);
		expect(entries.every((entry) => entry.actor === "ai-whisper")).toBe(true);
		expect(renderTimeline(entries, []).trimEnd().split("\n")).toEqual([
			"10:00:00 [ai-whisper] permission denied: main: Bash: rm x",
			"10:00:01 [ai-whisper] permission prompt waiting: details unavailable",
			`10:00:03 [ai-whisper] halt failed: ${reason}`,
			`10:00:05 [ai-whisper] halted: ${reason}`,
		]);
	});

	it("words the host's limit nudge and a wait it abandoned itself", () => {
		const events: RunEvent[] = [
			{ at: at("10:00:00"), type: "limit_nudge", agent: "claude" },
			{
				at: at("10:00:01"),
				type: "limit_wait_abandoned",
				agent: "claude",
				reason: "could not pause the workflow: broker unreachable",
			},
		];
		expect(renderTimeline(runEventEntries(events), []).trimEnd().split("\n")).toEqual([
			"10:00:00 [ai-whisper] limit nudge: typed the continue line to claude",
			"10:00:01 [ai-whisper] limit wait abandoned: could not pause the workflow: broker unreachable",
		]);
	});

	it("shows an unhandled halt with its reason, the following resume and the final outcome in timestamp order", () => {
		const lifecycle = buildLifecycle(
			sources({
				workflow: { createdAt: at("10:00:00"), updatedAt: at("10:40:00"), status: "done", haltReason: null },
				outbox: [
					{ eventName: "workflow.created", at: at("10:00:00") },
					{ eventName: "workflow.resumed", at: at("10:20:00") },
				],
				runEvents: [
					statusEvent("halted", at("10:10:00"), "evaluator escalated after 3 rounds", "wfp_1"),
				],
				escalatedRuns: [
					{ phaseRunId: "wfp_1", endedAt: at("10:10:00"), reason: "evaluator escalated after 3 rounds" },
				],
			}),
		);
		const history = emptyHistory({
			lifecycle,
			phaseRuns: [
				{ phaseRunId: "wfp_1", phaseIndex: 0, phaseName: "spec-refining", startedAt: at("10:00:01"), endedAt: at("10:10:00"), outcome: "escalated" },
				{ phaseRunId: "wfp_2", phaseIndex: 0, phaseName: "spec-refining", startedAt: at("10:20:01"), endedAt: at("10:40:00"), outcome: "done" },
			],
			handoffs: [
				{
					handoffId: "ho_1",
					phaseName: "spec-refining",
					round: 1,
					step: "review",
					sender: "claude",
					target: "codex",
					requestText: "Review the spec.",
					createdAt: at("10:00:01"),
					handbackText: null,
					handedBackAt: null,
					verdict: null,
					verdictAt: null,
					phaseRunId: null,
					status: "pending",
					resolvedAt: null,
					lastActivityAt: at("10:00:01"),
				},
			],
		});
		expect(renderTimeline(workflowEntries(makeRecord(), history), [])).toBe(
			[
				`10:00:00 [ai-whisper] kickoff sdd · spec ${SPEC} · claude implements, codex reviews`,
				"10:00:01 [ai-whisper] phase spec-refining started",
				"10:00:01 [ai-whisper] handoff claude → codex · spec-refining, round 1",
				"10:00:01 [ai-whisper → codex] Review the spec.",
				"10:10:00 [ai-whisper] phase spec-refining ended: escalated",
				"10:10:00 [ai-whisper] halted: evaluator escalated after 3 rounds",
				"10:20:00 [ai-whisper] workflow resumed",
				"10:20:01 [ai-whisper] phase spec-refining started",
				"10:40:00 [ai-whisper] phase spec-refining ended: done",
				"10:40:00 [ai-whisper] workflow done",
				"",
			].join("\n"),
		);
	});

	it("shows a resume made outside auto-run as \"workflow resumed\"", () => {
		const lines = lifecycleLines({
			outbox: [
				{ eventName: "workflow.created", at: at("10:00:00") },
				{ eventName: "workflow.resumed", at: at("10:20:00") },
			],
			runEvents: [statusEvent("halted", at("10:10:00"), "stuck", null)],
		});
		expect(lines.slice(1)).toEqual([
			"10:10:00 [ai-whisper] halted: stuck",
			"10:20:00 [ai-whisper] workflow resumed",
		]);
		expect(lines.join("\n")).not.toContain("[supervisor]");
	});
});

describe("lifecycle sources", () => {
	it("shows a halt that happened before any handoff existed", () => {
		const lines = lifecycleLines({
			workflow: {
				createdAt: at("10:00:00"),
				updatedAt: at("10:00:02"),
				status: "halted",
				haltReason: 'implementer agent "claude" is not bound',
			},
		});
		expect(lines).toEqual([
			`10:00:00 [ai-whisper] kickoff sdd · spec ${SPEC} · claude implements, codex reviews`,
			'10:00:02 [ai-whisper] halted: implementer agent "claude" is not bound',
		]);
	});

	it("takes a natural halt from the host's workflow_status event, with its reason", () => {
		const lifecycle = buildLifecycle(
			sources({ runEvents: [statusEvent("halted", at("10:05:00"), "max-rounds-reached (3/3)", "wfp_1")] }),
		);
		expect(lifecycle.filter((row) => row.name === "halted")).toEqual([
			{ at: at("10:05:00"), name: "halted", reason: "max-rounds-reached (3/3)", key: "run:wfp_1" },
		]);
	});

	it("takes a halt from an escalated chain when the host recorded nothing", () => {
		const lifecycle = buildLifecycle(
			sources({ escalatedRuns: [{ phaseRunId: "wfp_1", endedAt: at("10:05:00"), reason: "max-rounds-reached (3/3)" }] }),
		);
		expect(lifecycle.filter((row) => row.name === "halted")).toEqual([
			{ at: at("10:05:00"), name: "halted", reason: "max-rounds-reached (3/3)", key: "run:wfp_1" },
		]);
	});

	it("does not show one halt twice when the host event and the escalated chain both describe it", () => {
		const lifecycle = buildLifecycle(
			sources({
				runEvents: [statusEvent("halted", at("10:05:40"), null, "wfp_1")],
				escalatedRuns: [{ phaseRunId: "wfp_1", endedAt: at("10:05:00"), reason: "chain reason" }],
			}),
		);
		expect(lifecycle.filter((row) => row.name === "halted")).toEqual([
			{ at: at("10:05:40"), name: "halted", reason: "chain reason", key: "run:wfp_1" },
		]);
	});

	it("the current-row halt is dropped when a keyed halt already follows the last resume, and used when none does", () => {
		const dropped = buildLifecycle(
			sources({
				workflow: { createdAt: at("10:00:00"), updatedAt: at("10:30:00"), status: "halted", haltReason: "second" },
				outbox: [
					{ eventName: "workflow.created", at: at("10:00:00") },
					{ eventName: "workflow.resumed", at: at("10:20:00") },
				],
				runEvents: [statusEvent("halted", at("10:30:00"), "second", "wfp_2")],
				escalatedRuns: [
					{ phaseRunId: "wfp_1", endedAt: at("10:10:00"), reason: "first" },
					{ phaseRunId: "wfp_2", endedAt: at("10:29:59"), reason: "second" },
				],
			}),
		);
		expect(dropped.filter((row) => row.name === "halted").map((row) => [row.at, row.reason])).toEqual([
			[at("10:10:00"), "first"],
			[at("10:30:00"), "second"],
		]);

		const used = buildLifecycle(
			sources({
				workflow: { createdAt: at("10:00:00"), updatedAt: at("10:30:00"), status: "halted", haltReason: "unrecorded" },
				outbox: [
					{ eventName: "workflow.created", at: at("10:00:00") },
					{ eventName: "workflow.resumed", at: at("10:20:00") },
				],
				escalatedRuns: [{ phaseRunId: "wfp_1", endedAt: at("10:10:00"), reason: "first" }],
			}),
		);
		expect(used.filter((row) => row.name === "halted").map((row) => [row.at, row.reason])).toEqual([
			[at("10:10:00"), "first"],
			[at("10:30:00"), "unrecorded"],
		]);
	});

	it("a second halt before a new phase run began gets its own row", () => {
		const lifecycle = buildLifecycle(
			sources({
				workflow: { createdAt: at("10:00:00"), updatedAt: at("10:20:00"), status: "halted", haltReason: "second" },
				outbox: [
					{ eventName: "workflow.created", at: at("10:00:00") },
					{ eventName: "workflow.resumed", at: at("10:15:00") },
				],
				runEvents: [
					statusEvent("halted", at("10:10:00"), "first", "wfp_1"),
					statusEvent("running", at("10:15:00"), null, null),
					statusEvent("halted", at("10:20:00"), "second", null),
				],
				escalatedRuns: [{ phaseRunId: "wfp_1", endedAt: at("10:10:00"), reason: "first" }],
			}),
		);
		expect(lifecycle.filter((row) => row.name === "halted")).toEqual([
			{ at: at("10:10:00"), name: "halted", reason: "first", key: "run:wfp_1" },
			{ at: at("10:20:00"), name: "halted", reason: "second", key: `at:${at("10:20:00")}` },
		]);
	});

	it("natural completion comes from the workflow row, not the outbox", () => {
		const lifecycle = buildLifecycle(
			sources({
				workflow: { createdAt: at("10:00:00"), updatedAt: at("11:00:00"), status: "done", haltReason: null },
			}),
		);
		expect(lifecycle.map((row) => [row.name, row.at])).toEqual([
			["created", at("10:00:00")],
			["done", at("11:00:00")],
		]);
	});

	it("keeps one done row, preferring the outbox's mark-done over the host event and the workflow row", () => {
		const lifecycle = buildLifecycle(
			sources({
				workflow: { createdAt: at("10:00:00"), updatedAt: at("11:00:02"), status: "done", haltReason: null },
				outbox: [
					{ eventName: "workflow.created", at: at("10:00:00") },
					{ eventName: "workflow.done", at: at("11:00:00") },
				],
				runEvents: [statusEvent("done", at("11:00:01"), null, null)],
			}),
		);
		expect(lifecycle.filter((row) => row.name === "done").map((row) => row.at)).toEqual([at("11:00:00")]);
	});

	it("synthesises a created row when the outbox has none", () => {
		const lifecycle = buildLifecycle(sources({ outbox: [] }));
		expect(lifecycle).toEqual([{ at: at("10:02:11"), name: "created", reason: null, key: null }]);
	});
});

describe("rebuildTimeline", () => {
	const originalRoot = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;
	let home: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-timeline-"));
		home = path.join(root, "home");
		mkdirSync(home);
		process.env.AI_WHISPER_STATE_ROOT = path.join(root, "state");
	});
	afterEach(() => {
		if (originalRoot !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalRoot;
		else delete process.env.AI_WHISPER_STATE_ROOT;
		rmSync(root, { recursive: true, force: true });
	});

	const stubReader = (history: WorkflowHistory | null): WorkflowHistoryReader => ({
		readWorkflowHistory: () => history,
	});

	it("writes a note and still renders when one agent's transcript is unavailable", () => {
		const record = makeRecord();
		writeRunRecord(record);
		appendRunEvent(RUN_ID, { at: at("10:02:00"), type: "host_started", pid: 1 });
		const projectDir = path.join(home, ".claude", "projects", "topic");
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(
			path.join(projectDir, "session.jsonl"),
			`${claudeLines([
				{ type: "user", cwd: record.worktree, timestamp: at("10:02:19"), message: { content: "go" } },
				{
					type: "assistant",
					cwd: record.worktree,
					timestamp: at("10:02:20"),
					message: { content: [{ type: "text", text: "Reading the spec." }] },
				},
			]).join("\n")}\n`,
		);
		const history = emptyHistory({
			lifecycle: [{ at: at("10:02:11"), name: "created", reason: null, key: null }],
		});

		const file = rebuildTimeline(RUN_ID, { reader: stubReader(history), home });

		expect(readFileSync(file, "utf8")).toBe(
			[
				"note: codex's transcript is unavailable; its turns are not shown.",
				"",
				"10:02:00 [ai-whisper] host started",
				`10:02:11 [ai-whisper] kickoff sdd · spec ${SPEC} · claude implements, codex reviews`,
				"10:02:20 [claude] Reading the spec.",
				"",
			].join("\n"),
		);
	});

	it("renders with no workflow history at all", () => {
		writeRunRecord(makeRecord({ workflowId: null, collabId: null }));
		appendRunEvent(RUN_ID, { at: at("10:02:00"), type: "host_started", pid: 1 });
		appendRunEvent(RUN_ID, { at: at("10:02:05"), type: "setup_failed", detail: "setup command exited 1" });
		appendRunEvent(RUN_ID, { at: at("10:02:06"), type: "host_exited", exit: "setup_failed" });
		const reader: WorkflowHistoryReader = {
			readWorkflowHistory: () => {
				throw new Error("must not be called without a workflow");
			},
		};

		const file = rebuildTimeline(RUN_ID, { reader, home });

		expect(readFileSync(file, "utf8")).toBe(
			[
				"note: claude's transcript is unavailable; its turns are not shown.",
				"note: codex's transcript is unavailable; its turns are not shown.",
				"",
				"10:02:00 [ai-whisper] host started",
				"10:02:05 [ai-whisper] setup failed",
				"10:02:06 [ai-whisper] host exited",
				"",
			].join("\n"),
		);
	});

	it("writes what it has when the database cannot be read", () => {
		writeRunRecord(makeRecord());
		appendRunEvent(RUN_ID, { at: at("10:02:00"), type: "host_started", pid: 1 });
		const reader: WorkflowHistoryReader = {
			readWorkflowHistory: () => {
				throw new Error("database is locked");
			},
		};
		const text = readFileSync(rebuildTimeline(RUN_ID, { reader, home }), "utf8");
		expect(text).toContain("note: the workflow's history could not be read; its entries are not shown.");
		expect(text).toContain("10:02:00 [ai-whisper] host started");

		const missing = createStateReader(path.join(root, "no-such-dir", "state.db"));
		expect(readFileSync(rebuildTimeline(RUN_ID, { reader: missing, home }), "utf8")).toContain(
			"10:02:00 [ai-whisper] host started",
		);
	});

	describe("run folder copies", () => {
		let wt: string;
		beforeEach(() => {
			wt = path.join(root, "wt");
			writeRunRecord(makeRecord({ worktree: wt }));
		});

		const ws = () => path.join(wt, ".ai-whisper", "plan-execution", "plan");
		const rebuild = (
			reader: WorkflowHistoryReader = stubReader(emptyHistory()),
		): string => rebuildTimeline(RUN_ID, { reader, home });
		const runDir = (): string => path.dirname(rebuild());
		const review = (
			id: string,
			text: string | null,
			t: string,
		): WorkflowHistory["handoffs"][number] => ({
			handoffId: id,
			phaseName: "code-review",
			round: 1,
			step: "review",
			sender: "claude",
			target: "codex",
			requestText: "Review.",
			createdAt: at(t),
			handbackText: text,
			handedBackAt: text === null ? null : at(t),
			verdict: null,
			verdictAt: null,
			phaseRunId: null,
			status: text === null ? "pending" : "handed_back",
			resolvedAt: text === null ? null : at(t),
			lastActivityAt: at(t),
		});
		const withReviews = (
			...handoffs: WorkflowHistory["handoffs"]
		): WorkflowHistoryReader => stubReader(emptyHistory({ handoffs }));

		it("copies the plan-execution workspace", () => {
			mkdirSync(ws(), { recursive: true });
			writeFileSync(path.join(ws(), "progress.md"), "ledger v1");
			writeFileSync(path.join(ws(), "report.md"), "report");
			const dir = runDir();
			expect(
				readFileSync(
					path.join(dir, WORKSPACE_COPY_DIR, "plan", "progress.md"),
					"utf8",
				),
			).toBe("ledger v1");
			expect(
				readFileSync(
					path.join(dir, WORKSPACE_COPY_DIR, "plan", "report.md"),
					"utf8",
				),
			).toBe("report");
		});

		it("a second copy replaces changed files and deletes nothing", () => {
			mkdirSync(ws(), { recursive: true });
			writeFileSync(path.join(ws(), "progress.md"), "ledger v1");
			writeFileSync(path.join(ws(), "report.md"), "report");
			const dir = runDir();
			writeFileSync(path.join(ws(), "progress.md"), "ledger v2");
			rmSync(path.join(ws(), "report.md"));
			rebuild();
			expect(
				readFileSync(
					path.join(dir, WORKSPACE_COPY_DIR, "plan", "progress.md"),
					"utf8",
				),
			).toBe("ledger v2");
			expect(
				readFileSync(
					path.join(dir, WORKSPACE_COPY_DIR, "plan", "report.md"),
					"utf8",
				),
			).toBe("report");
		});

		it("keeps the earlier copy when the worktree is gone", () => {
			mkdirSync(ws(), { recursive: true });
			writeFileSync(path.join(ws(), "progress.md"), "ledger v1");
			const dir = runDir();
			rmSync(wt, { recursive: true });
			const timeline = readFileSync(rebuild(), "utf8");
			expect(
				readFileSync(
					path.join(dir, WORKSPACE_COPY_DIR, "plan", "progress.md"),
					"utf8",
				),
			).toBe("ledger v1");
			expect(timeline).not.toContain(WORKSPACE_COPY_NOTE);
		});

		it("a missing source is silent", () => {
			const file = rebuild();
			expect(readFileSync(file, "utf8")).not.toContain(WORKSPACE_COPY_NOTE);
			expect(
				existsSync(path.join(path.dirname(file), WORKSPACE_COPY_DIR)),
			).toBe(false);
		});

		it("never copies a symlink, so a later copy cannot write through one", () => {
			const outside = path.join(root, "outside.txt");
			writeFileSync(outside, "outside v1");
			mkdirSync(ws(), { recursive: true });
			symlinkSync(outside, path.join(ws(), "link.md"));
			const dir = runDir();
			rmSync(path.join(ws(), "link.md"));
			writeFileSync(path.join(ws(), "link.md"), "now a regular file");
			rebuild();
			expect(readFileSync(outside, "utf8")).toBe("outside v1");
			const copied = readdirSync(path.join(dir, WORKSPACE_COPY_DIR, "plan"), {
				withFileTypes: true,
			});
			expect(copied.some((entry) => entry.isSymbolicLink())).toBe(false);
		});

		it("treats a symlinked .ai-whisper or plan-execution folder as a missing source", () => {
			const elsewhere = path.join(root, "elsewhere");
			mkdirSync(path.join(elsewhere, "plan-execution", "plan"), {
				recursive: true,
			});
			writeFileSync(
				path.join(elsewhere, "plan-execution", "plan", "x.md"),
				"x",
			);
			mkdirSync(wt, { recursive: true });
			symlinkSync(elsewhere, path.join(wt, ".ai-whisper"), "dir");
			const file = rebuild();
			expect(
				existsSync(path.join(path.dirname(file), WORKSPACE_COPY_DIR)),
			).toBe(false);
			expect(readFileSync(file, "utf8")).not.toContain(WORKSPACE_COPY_NOTE);

			rmSync(path.join(wt, ".ai-whisper"));
			mkdirSync(path.join(wt, ".ai-whisper"));
			symlinkSync(
				path.join(elsewhere, "plan-execution"),
				path.join(wt, ".ai-whisper", "plan-execution"),
				"dir",
			);
			rebuild();
			expect(
				existsSync(path.join(path.dirname(file), WORKSPACE_COPY_DIR)),
			).toBe(false);
		});

		it("a copy error adds a note and does not throw", () => {
			mkdirSync(ws(), { recursive: true });
			writeFileSync(path.join(ws(), "progress.md"), "ledger v1");
			mkdirSync(path.join(root, "state", "auto-runs", RUN_ID), {
				recursive: true,
			});
			writeFileSync(
				path.join(root, "state", "auto-runs", RUN_ID, WORKSPACE_COPY_DIR),
				"not a folder",
			);
			expect(() => rebuild()).not.toThrow();
			expect(readFileSync(rebuild(), "utf8").split("\n")).toContain(
				WORKSPACE_COPY_NOTE,
			);
		});

		// Root ignores directory permissions, so the lookup cannot fail there.
		it.skipIf(process.getuid?.() === 0)(
			"a source that cannot be looked up adds a note",
			() => {
				mkdirSync(ws(), { recursive: true });
				writeFileSync(path.join(ws(), "progress.md"), "ledger v1");
				const base = path.join(wt, ".ai-whisper");
				chmodSync(base, 0o000);
				try {
					const file = rebuild();
					expect(readFileSync(file, "utf8").split("\n")).toContain(
						WORKSPACE_COPY_NOTE,
					);
				} finally {
					chmodSync(base, 0o755);
				}
			},
		);

		it("last-review.md holds the whole reply", () => {
			const block =
				"Owner checks outstanding:\n- AC7: run whisper login with a real account";
			const reply = `Review matrix:\n${"| r | e | t | Pass |\n".repeat(300)}\n${block}\n\nApproved. Two sentences here.\n`;
			expect(reply.indexOf(block)).toBeGreaterThan(HANDOFF_CUT);
			const file = rebuild(withReviews(review("ho_1", reply, "10:10:00")));
			const last = readFileSync(
				path.join(path.dirname(file), LAST_REVIEW_FILE),
				"utf8",
			);
			expect(last).toBe(
				`# Last review — handoff ho_1 · code-review, round 1\n\n${reply}\n`,
			);
			const timeline = readFileSync(file, "utf8");
			expect(timeline).not.toContain("AC7: run whisper login");
			expect(timeline).toContain(
				"… (cut; run whisper handoff show ho_1 for the rest)",
			);
		});

		it("holds the newer of two reviews", () => {
			const file = rebuild(
				withReviews(
					review("ho_1", "Findings:\n- x\n\nCannot approve.", "10:10:00"),
					review("ho_2", "Approved. Second review.", "10:30:00"),
				),
			);
			const last = readFileSync(
				path.join(path.dirname(file), LAST_REVIEW_FILE),
				"utf8",
			);
			expect(last).toContain("handoff ho_2");
			expect(last).toContain("Approved. Second review.");
			expect(last).not.toContain("Cannot approve");
		});

		it("ignores a later fix handoff that has a reply", () => {
			const fix = { ...review("ho_2", "Fixed it.", "10:30:00"), step: "fix" };
			const file = rebuild(
				withReviews(review("ho_1", "Approved. First.", "10:10:00"), fix),
			);
			const last = readFileSync(
				path.join(path.dirname(file), LAST_REVIEW_FILE),
				"utf8",
			);
			expect(last).toContain("handoff ho_1");
			expect(last).not.toContain("Fixed it.");
		});

		it("keeps the last answered review while a newer one has no reply", () => {
			const file = rebuild(
				withReviews(
					review("ho_1", "Approved. First.", "10:10:00"),
					review("ho_2", null, "10:30:00"),
				),
			);
			expect(
				readFileSync(path.join(path.dirname(file), LAST_REVIEW_FILE), "utf8"),
			).toContain("handoff ho_1");
		});

		it("an unreadable history leaves the earlier file", () => {
			const file = rebuild(
				withReviews(review("ho_1", "Approved. First.", "10:10:00")),
			);
			const throwing: WorkflowHistoryReader = {
				readWorkflowHistory: () => {
					throw new Error("database is locked");
				},
			};
			expect(() => rebuild(throwing)).not.toThrow();
			expect(
				readFileSync(path.join(path.dirname(file), LAST_REVIEW_FILE), "utf8"),
			).toContain("handoff ho_1");
		});

		it("a history with no review reply writes no file", () => {
			const file = rebuild(withReviews(review("ho_1", null, "10:10:00")));
			expect(existsSync(path.join(path.dirname(file), LAST_REVIEW_FILE))).toBe(
				false,
			);
		});
	});

	it("auto-run log rebuilds and prints the file, or only its path with --path", () => {
		writeRunRecord(makeRecord());
		const history = emptyHistory({
			lifecycle: [{ at: at("10:02:11"), name: "created", reason: null, key: null }],
		});
		const pathOnly = runAutoRunLog({ run: "topic", path: true, reader: stubReader(history), home });
		expect(pathOnly).toBe(path.join(root, "state", "auto-runs", RUN_ID, "timeline.md"));
		const text = runAutoRunLog({ run: "topic", reader: stubReader(history), home });
		expect(text).toBe(readFileSync(pathOnly, "utf8").trimEnd());
		expect(text).toContain("kickoff sdd");
	});
});

// ---------------------------------------------------------------------------------------------
// Against a real broker database.
// ---------------------------------------------------------------------------------------------

const COLLAB_ID = "collab_c1";

function openBroker(dir: string) {
	const sqlitePath = path.join(dir, "state.db");
	const broker = createBrokerRuntime({ sqlitePath, host: "127.0.0.1", port: 4321, runWorkflowDriver: false });
	broker.control.startCollab({
		collabId: COLLAB_ID,
		workspaceRoot: "/repo/.worktrees/topic",
		displayName: "c1",
		orchestratorEnabled: true,
		orchestratorMaxRounds: 3,
		now: at("10:00:00"),
	});
	for (const agent of ["claude", "codex"] as const) {
		broker.control.setSessionBinding({
			collabId: COLLAB_ID,
			agentType: agent,
			sessionId: `session_${agent}`,
			bindingSource: "adopted",
			now: at("10:00:00"),
		});
	}
	const { workflowId } = broker.control.createWorkflow({
		collabId: COLLAB_ID,
		workflowType: "spec-driven-development",
		specPath: SPEC,
		roleBindings: { implementer: "claude", reviewer: "codex" },
		now: at("10:00:00"),
	});
	return { broker, sqlitePath, workflowId };
}

type Broker = ReturnType<typeof openBroker>["broker"];

function beginReview(broker: Broker, workflowId: string, now: string) {
	return broker.control.beginPhaseRun({
		workflowId,
		phaseIndex: 0,
		phaseName: "spec-refining",
		initialHandoffStep: "review",
		kickoffText: "Review the spec.",
		sender: "claude",
		target: "codex",
		maxRounds: 1,
		now,
	});
}

/** Accepts and hands back a handoff, then applies the verdict. */
function answer(
	broker: Broker,
	handoffId: string,
	handback: string,
	verdict: string,
	times: { accepted: string; handedBack: string; verdict: string },
) {
	const handoff = broker.control.getRelayHandoff(handoffId)!;
	broker.control.acceptRelayHandoff({ handoffId, acceptedAt: times.accepted });
	broker.control.handoffBackRelay({
		handoffId,
		senderAgent: handoff.targetAgent,
		targetAgent: handoff.senderAgent,
		requestText: handback,
		now: times.handedBack,
	});
	return broker.control.applyOrchestratorVerdict({
		handoffId,
		verdict: verdict as "findings",
		confidence: 0.9,
		reason: `${verdict} reason`,
		workspaceHeadSha: "a".repeat(40),
		now: times.verdict,
	});
}

/** Escalates a fresh spec-refining run: maxRounds 1, so a findings verdict halts the workflow. */
function escalateRun(broker: Broker, workflowId: string, start: string, end: string): string {
	const { handoffId, phaseRunId } = beginReview(broker, workflowId, start);
	answer(broker, handoffId, "still failing", "findings", { accepted: start, handedBack: start, verdict: end });
	return phaseRunId;
}

/** Drives every pending handoff with the verdict its step expects until the workflow is done. */
function driveToDone(broker: Broker, workflowId: string, startMinute: number): void {
	const verdictFor: Record<string, string> = {
		review: "approve",
		implement: "delivered",
		fix: "delivered",
		execute: "execution-pass",
	};
	for (let step = 0; step < 20; step++) {
		if (broker.control.getWorkflow(workflowId)?.status === "done") return;
		const row = broker.db
			.prepare(
				"SELECT handoff_id, handoff_step FROM relay_handoff WHERE workflow_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
			)
			.get(workflowId) as { handoff_id: string; handoff_step: string } | undefined;
		if (!row) throw new Error(`no pending handoff at step ${step}`);
		const now = at(`11:${String(startMinute + step).padStart(2, "0")}:00`);
		answer(broker, row.handoff_id, `done step ${step}`, verdictFor[row.handoff_step]!, {
			accepted: now,
			handedBack: now,
			verdict: now,
		});
	}
	throw new Error("workflow did not finish");
}

describe("timeline against a real database", () => {
	const originalRoot = process.env.AI_WHISPER_STATE_ROOT;
	let dir: string;
	let home: string;

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), "auto-run-timeline-db-"));
		home = path.join(dir, "home");
		mkdirSync(home);
		process.env.AI_WHISPER_STATE_ROOT = path.join(dir, "state");
	});
	afterEach(() => {
		if (originalRoot !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalRoot;
		else delete process.env.AI_WHISPER_STATE_ROOT;
		rmSync(dir, { recursive: true, force: true });
	});

	/** The host's workflow_status event for the workflow's current state. */
	function recordHostStatus(sqlitePath: string, workflowId: string): void {
		const snapshot = createStateReader(sqlitePath).readWorkflow(workflowId)!;
		const latest = snapshot.latestPhaseRun;
		appendRunEvent(RUN_ID, {
			...statusEvent(
				snapshot.status,
				snapshot.updatedAt,
				snapshot.haltReason,
				snapshot.status === "halted" && latest?.outcome === "escalated" ? latest.phaseRunId : null,
			),
		});
	}

	function timelineLines(sqlitePath: string): string[] {
		const file = rebuildTimeline(RUN_ID, { reader: createStateReader(sqlitePath), home });
		return readFileSync(file, "utf8").trimEnd().split("\n");
	}

	const haltLines = (lines: string[]): string[] => lines.filter((line) => line.includes("] halted"));

	/** A review handoff on a fresh phase run, accepted and handed back; no verdict applied yet. */
	function handedBackReview(broker: Broker, workflowId: string) {
		const run = broker.control.beginPhaseRun({
			workflowId,
			phaseIndex: 0,
			phaseName: "spec-refining",
			initialHandoffStep: "review",
			kickoffText: "Review the spec.",
			sender: "claude",
			target: "codex",
			maxRounds: 3,
			now: at("10:01:00"),
		});
		broker.control.acceptRelayHandoff({ handoffId: run.handoffId, acceptedAt: at("10:01:05") });
		broker.control.handoffBackRelay({
			handoffId: run.handoffId,
			senderAgent: "codex",
			targetAgent: "claude",
			requestText: "Not approved: section 2 is vague.",
			now: at("10:05:00"),
		});
		return run;
	}

	function applyFindings(broker: Broker, handoffId: string): void {
		broker.control.applyOrchestratorVerdict({
			handoffId,
			verdict: "findings",
			confidence: 0.9,
			reason: "vague",
			followUpMessage: "Make section 2 concrete.",
			now: at("10:05:03"),
		});
	}

	function recordDiagnostic(
		broker: Broker,
		workflowId: string,
		run: { handoffId: string; phaseRunId: string; chainId: string },
		verdict: string,
		now: string,
	): void {
		broker.control.recordEvaluatorDiagnostic({
			handoffId: run.handoffId,
			collabId: COLLAB_ID,
			chainId: run.chainId,
			workflowId,
			phaseRunId: run.phaseRunId,
			evaluatorBranch: "review",
			evaluatorPromptKey: "review-loop",
			handoffStep: "review",
			attemptKind: "primary",
			callGroupId: "cg_1",
			provider: "anthropic",
			outcome: "ok",
			verdict,
			confidence: 0.9,
			reason: "vague",
			followUpMessageLen: null,
			latencyMs: 10,
			errorMessage: null,
			inputTokens: null,
			outputTokens: null,
			promptSample: null,
			responseSample: null,
			now,
		});
	}

	it("readWorkflowHistory returns handoffs with request, handback and verdict", async () => {
		const { broker, sqlitePath, workflowId } = openBroker(dir);
		const { handoffId } = handedBackReview(broker, workflowId);
		applyFindings(broker, handoffId);
		await broker.stop();

		const history = createStateReader(sqlitePath).readWorkflowHistory(workflowId, [])!;
		expect(history.workflow).toEqual({
			createdAt: at("10:00:00"),
			updatedAt: expect.any(String),
			status: "running",
			haltReason: null,
		});
		expect(history.phaseRuns).toEqual([
			{
				phaseRunId: expect.any(String),
				phaseIndex: 0,
				phaseName: "spec-refining",
				startedAt: at("10:01:00"),
				endedAt: null,
				outcome: null,
			},
		]);
		expect(history.handoffs[0]!.phaseRunId).toBe(history.phaseRuns[0]!.phaseRunId);
		expect(history.lifecycle).toEqual([{ at: at("10:00:00"), name: "created", reason: null, key: null }]);
		expect(history.handoffs).toHaveLength(2);
		expect(history.handoffs[0]).toEqual({
			handoffId,
			phaseName: "spec-refining",
			round: 1,
			step: "review",
			sender: "claude",
			target: "codex",
			requestText: expect.stringContaining("Review the spec."),
			createdAt: at("10:01:00"),
			handbackText: "Not approved: section 2 is vague.",
			handedBackAt: at("10:05:00"),
			verdict: "findings",
			verdictAt: at("10:05:03"),
			phaseRunId: expect.any(String),
			status: "handed_back",
			resolvedAt: at("10:05:00"),
			lastActivityAt: at("10:05:00"),
		});
		expect(history.handoffs[1]).toMatchObject({
			phaseName: "spec-refining",
			round: 1,
			step: "fix",
			sender: "codex",
			target: "claude",
			requestText: expect.stringContaining("Make section 2 concrete."),
			createdAt: at("10:05:03"),
			handbackText: null,
			handedBackAt: null,
			verdict: null,
			verdictAt: null,
		});
	});

	it("keeps an applied verdict after the evaluator diagnostics are swept", async () => {
		const { broker, sqlitePath, workflowId } = openBroker(dir);
		const run = handedBackReview(broker, workflowId);
		recordDiagnostic(broker, workflowId, run, "findings", at("10:05:02"));
		applyFindings(broker, run.handoffId);
		broker.db.prepare("DELETE FROM relay_evaluator_diagnostics").run();
		await broker.stop();

		const history = createStateReader(sqlitePath).readWorkflowHistory(workflowId, [])!;
		expect(history.handoffs[0]).toMatchObject({ verdict: "findings", verdictAt: at("10:05:03") });
	});

	it("falls back to the newest diagnostics verdict when the handoff row has none", async () => {
		const { broker, sqlitePath, workflowId } = openBroker(dir);
		const run = handedBackReview(broker, workflowId);
		recordDiagnostic(broker, workflowId, run, "approve", at("10:05:01"));
		recordDiagnostic(broker, workflowId, run, "findings", at("10:05:02"));
		await broker.stop();

		const history = createStateReader(sqlitePath).readWorkflowHistory(workflowId, [])!;
		expect(history.handoffs[0]).toMatchObject({ verdict: "findings", verdictAt: at("10:05:02") });
	});

	for (const withHostEvents of [true, false]) {
		const name = withHostEvents
			? "keeps two separate halts that are ten seconds apart"
			: "the same two halts are both kept when the host recorded neither";
		it(name, async () => {
			const { broker, sqlitePath, workflowId } = openBroker(dir);
			writeRunRecord(makeRecord({ workflowId }));
			const setReason = (phaseRunId: string, reason: string): void => {
				broker.db
					.prepare(
						"UPDATE relay_chains SET terminal_reason = ? WHERE chain_id = (SELECT chain_id FROM workflow_phases WHERE phase_run_id = ?)",
					)
					.run(reason, phaseRunId);
				broker.db.prepare("UPDATE workflows SET halt_reason = ? WHERE workflow_id = ?").run(reason, workflowId);
			};

			const runA = escalateRun(broker, workflowId, at("00:00:05"), at("00:00:10"));
			setReason(runA, "first independent halt");
			if (withHostEvents) recordHostStatus(sqlitePath, workflowId);
			broker.control.resumeWorkflow({ workflowId, now: at("00:00:12") });
			const runB = escalateRun(broker, workflowId, at("00:00:15"), at("00:00:20"));
			setReason(runB, "second independent halt");
			if (withHostEvents) recordHostStatus(sqlitePath, workflowId);
			await broker.stop();

			const lines = timelineLines(sqlitePath);
			expect(haltLines(lines)).toEqual([
				"00:00:10 [ai-whisper] halted: first independent halt",
				"00:00:20 [ai-whisper] halted: second independent halt",
			]);
			const first = lines.indexOf("00:00:10 [ai-whisper] halted: first independent halt");
			const resumed = lines.indexOf("00:00:12 [ai-whisper] workflow resumed");
			const second = lines.indexOf("00:00:20 [ai-whisper] halted: second independent halt");
			expect(first).toBeLessThan(resumed);
			expect(resumed).toBeLessThan(second);
		});
	}

	for (const withHostEvent of [true, false]) {
		const name = withHostEvent
			? "a resumed halt keeps its reason through completion and rebuilds"
			: "a resumed halt keeps its reason through completion and rebuilds, without the host event";
		it(name, async () => {
			// The reader reads while the broker is still open (WAL), as the host does mid-run.
			const { broker, sqlitePath, workflowId } = openBroker(dir);
			writeRunRecord(makeRecord({ workflowId }));
			try {
				escalateRun(broker, workflowId, at("10:01:00"), at("10:02:00"));
				const reason = broker.control.getWorkflow(workflowId)!.haltReason!;
				expect(reason).toBe("max-rounds-reached (1/1)");
				if (withHostEvent) recordHostStatus(sqlitePath, workflowId);
				const halted = `10:02:00 [ai-whisper] halted: ${reason}`;
				expect(haltLines(timelineLines(sqlitePath))).toEqual([halted]);

				broker.control.resumeWorkflow({ workflowId, now: at("10:03:00"), message: "try again" });
				const row = broker.db
					.prepare("SELECT halt_reason FROM workflows WHERE workflow_id = ?")
					.get(workflowId) as { halt_reason: string | null };
				expect(row.halt_reason).toBeNull();
				let lines = timelineLines(sqlitePath);
				expect(haltLines(lines)).toEqual([halted]);
				expect(lines[lines.indexOf(halted) + 1]).toBe("10:03:00 [ai-whisper] workflow resumed");

				const { handoffId } = broker.control.beginPhaseRun({
					workflowId,
					phaseIndex: 0,
					phaseName: "spec-refining",
					initialHandoffStep: "review",
					kickoffText: "Review the spec.",
					sender: "claude",
					target: "codex",
					maxRounds: 3,
					now: at("10:04:00"),
				});
				answer(broker, handoffId, "approved", "approve", {
					accepted: at("10:05:00"),
					handedBack: at("10:06:00"),
					verdict: at("10:07:00"),
				});
				driveToDone(broker, workflowId, 0);
				expect(broker.control.getWorkflow(workflowId)!.status).toBe("done");
				if (withHostEvent) recordHostStatus(sqlitePath, workflowId);

				lines = timelineLines(sqlitePath);
				expect(haltLines(lines)).toEqual([halted]);
				expect(lines.at(-1)).toMatch(/^\d\d:\d\d:\d\d \[ai-whisper\] workflow done$/);
				expect(lines.filter((line) => line.endsWith("workflow done"))).toHaveLength(1);
			} finally {
				await broker.stop();
			}
		});
	}

	it("a halt before any handoff survives a resume", async () => {
		const { broker, sqlitePath, workflowId } = openBroker(dir);
		writeRunRecord(makeRecord({ workflowId }));
		broker.control.haltWorkflow({ workflowId, reason: "implementer is not bound", now: at("10:00:30") });
		recordHostStatus(sqlitePath, workflowId);
		broker.control.resumeWorkflow({ workflowId, now: at("10:01:00") });
		await broker.stop();

		const lines = timelineLines(sqlitePath);
		expect(haltLines(lines)).toEqual(["10:00:30 [ai-whisper] halted: implementer is not bound"]);
		expect(lines).toContain("10:01:00 [ai-whisper] workflow resumed");
	});
});
