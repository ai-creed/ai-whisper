import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	renderTimeline,
	workflowEntries,
} from "../packages/cli/src/auto-run/timeline.ts";
import {
	appendRunEvent,
	readRunEvents,
	runDir,
	writeRunRecord,
	type RunEvent,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import type {
	HandoffRow,
	LifecycleRow,
	StateReader,
	WorkflowHistory,
} from "../packages/cli/src/auto-run/state-reader.ts";
import {
	buildTurnPage,
	loadRunTimeline,
} from "../packages/cli/src/auto-run/show.ts";
import type { RunViewDeps } from "../packages/cli/src/auto-run/run-view.ts";
import type { WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import type { TimelineEntry } from "../packages/cli/src/auto-run/transcripts.ts";
import { writeWaiter } from "../packages/cli/src/auto-run/waiters.ts";
import {
	runAutoRunList,
	runAutoRunListJson,
} from "../packages/cli/src/commands/auto-run/list.ts";
import { runAutoRunLog } from "../packages/cli/src/commands/auto-run/log.ts";
import { runAutoRunShow } from "../packages/cli/src/commands/auto-run/show.ts";
import { createCli } from "../packages/cli/src/create-cli.ts";
import { viewDeps, workflowFacts } from "./helpers/auto-run-view-deps.ts";

const RUN_ID = "ar_20261129100000_a1b2c3";
const START = Date.parse("2026-11-29T10:00:00.000Z");
const at = (minutes: number) =>
	new Date(START + minutes * 60_000).toISOString();
const NOW = START + 60 * 60_000;

interface Shown {
	schemaVersion: number;
	run: Record<string, unknown>;
	agents: Array<{
		agent: string;
		role: string;
		alive: boolean;
		exitedAt: string | null;
		lastEntryAt: string | null;
		lastOutputAt: string | null;
		lastMessages: Array<{ at: string; text: string }>;
		sessionLog: string | null;
		screen: { cols: number; rows: number };
	}>;
	phases: Array<{
		name: string | null;
		startedAt: string | null;
		turns: Array<{
			id: string;
			agent: string;
			startedAt: string;
			entryCount: number;
		}>;
	}>;
	history: Array<Record<string, unknown> & { kind: string; at: string }>;
}

const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
let stateRoot: string;
let home: string;
let worktree: string;
let record: RunRecord;
let workflow: WorkflowSnapshot;
let history: WorkflowHistory;

beforeEach(() => {
	stateRoot = mkdtempSync(path.join(os.tmpdir(), "show-state-"));
	home = mkdtempSync(path.join(os.tmpdir(), "show-home-"));
	worktree = mkdtempSync(path.join(os.tmpdir(), "show-wt-"));
	process.env.AI_WHISPER_STATE_ROOT = stateRoot;
	record = {
		runId: RUN_ID,
		name: "topic",
		repoRoot: "/repo",
		worktree,
		branch: "feat/topic",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: at(0),
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: "w1",
	};
	writeRunRecord(record);
	workflow = {
		status: "running",
		haltReason: null,
		updatedAt: at(1),
		phaseName: "plan-execution",
		round: 1,
		latestPhaseRun: null,
	};
	history = {
		workflow: {
			createdAt: at(0),
			updatedAt: at(1),
			status: "running",
			haltReason: null,
		},
		phaseRuns: [],
		lifecycle: [],
		handoffs: [],
	};
});

afterEach(() => {
	vi.unstubAllEnvs();
	if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
	else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
	for (const dir of [stateRoot, home, worktree])
		rmSync(dir, { recursive: true, force: true });
});

const reader: StateReader = {
	readCollabForWorkspace: () => null,
	readBoundAgents: () => [],
	readBinding: () => null,
	readWorkflow: () => workflow,
};

function deps(over: Partial<RunViewDeps> = {}): RunViewDeps {
	return viewDeps({
		reader,
		facts: {
			readWorkflowStrict: () => workflow,
			readWorkflowFacts: () => workflowFacts(),
			readWorkflowHistoryStrict: () => history,
		},
		nowMs: NOW,
		home,
		...over,
	});
}

function show(over: Partial<RunViewDeps> = {}, run = "topic"): Shown {
	return JSON.parse(
		runAutoRunShow({ run, json: true, deps: deps(over) }),
	) as Shown;
}

function event(
	type: RunEvent["type"],
	minutes: number,
	fields: Record<string, unknown> = {},
): void {
	appendRunEvent(RUN_ID, { at: at(minutes), type, ...fields });
}

function write(file: string, lines: unknown[]): string {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(
		file,
		lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
	);
	const mtime = new Date(START + 30 * 60_000);
	utimesSync(file, mtime, mtime);
	return file;
}

const projectDir = () =>
	path.join(
		home,
		".claude",
		"projects",
		worktree.replace(/[^A-Za-z0-9-]/g, "-"),
	);

const says = (minutes: number, text: string) => ({
	type: "assistant",
	timestamp: at(minutes),
	cwd: worktree,
	message: { role: "assistant", content: [{ type: "text", text }] },
});
const runsTool = (minutes: number) => ({
	type: "assistant",
	timestamp: at(minutes),
	cwd: worktree,
	message: {
		role: "assistant",
		content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }],
	},
});
const claude = (lines: unknown[]) =>
	write(path.join(projectDir(), "s1.jsonl"), lines);
const codex = (minutes: number) =>
	write(path.join(home, ".codex", "sessions", "2026", "rollout-main.jsonl"), [
		{
			timestamp: at(1),
			type: "session_meta",
			payload: { id: "main", timestamp: at(1), cwd: worktree, source: "cli" },
		},
		{
			timestamp: at(minutes),
			type: "response_item",
			payload: {
				type: "message",
				role: "assistant",
				content: [{ type: "output_text", text: "hi" }],
			},
		},
	]);

const handoff = (
	id: string,
	minutes: number,
	over: Partial<HandoffRow> = {},
): HandoffRow => ({
	handoffId: id,
	phaseName: "plan-execution",
	round: 1,
	step: "work",
	sender: "codex",
	target: "claude",
	requestText: `request ${id}`,
	createdAt: at(minutes),
	handbackText: `handback ${id}`,
	handedBackAt: at(minutes + 4),
	verdict: null,
	verdictAt: null,
	phaseRunId: null,
	status: "completed",
	resolvedAt: at(minutes + 4),
	lastActivityAt: at(minutes + 4),
	...over,
});

const phaseRun = (
	id: string,
	name: string,
	minutes: number,
	endedMinutes: number | null,
) => ({
	phaseRunId: id,
	phaseIndex: 0,
	phaseName: name,
	startedAt: at(minutes),
	endedAt: endedMinutes === null ? null : at(endedMinutes),
	outcome: endedMinutes === null ? null : "advanced",
});

/** Two phases, two turns in the second, and one auto-run resume. */
function seedTimeline(): void {
	event("host_started", 0);
	event("pair_bound", 1);
	history.phaseRuns = [
		phaseRun("p1", "writing-plans", 2, 10),
		phaseRun("p2", "plan-execution", 10, null),
	];
	history.handoffs = [
		handoff("h1", 11, { phaseRunId: "p2" }),
		handoff("h2", 20, { phaseRunId: "p2", target: "codex", sender: "claude" }),
	];
	claude([says(3, "planning"), says(12, "working")]);
	codex(21);
	event("operator_resume", 30, { message: "go on", origin: "o1" });
	event("judgement_resume", 40, { reason: "r", message: "m", haltReason: "h" });
}

describe("show output", () => {
	it("show prints run, agents, phases and history, each list newest first", () => {
		seedTimeline();
		const shown = show();
		expect(Object.keys(shown)).toEqual([
			"schemaVersion",
			"run",
			"agents",
			"phases",
			"history",
		]);
		expect(shown.agents.map((a) => [a.agent, a.role])).toEqual([
			["claude", "implementer"],
			["codex", "reviewer"],
		]);
		expect(Object.keys(shown.agents[0]!)).toEqual([
			"agent",
			"role",
			"alive",
			"exitedAt",
			"lastEntryAt",
			"lastOutputAt",
			"lastMessages",
			"sessionLog",
			"screen",
		]);
		expect(shown.phases.map((p) => p.name)).toEqual([
			"plan-execution",
			"writing-plans",
		]);
		expect(Object.keys(shown.phases[0]!)).toEqual([
			"name",
			"startedAt",
			"endedAt",
			"outcome",
			"turns",
		]);
		const starts = shown.phases[0]!.turns.map((t) => Date.parse(t.startedAt));
		expect(starts).toEqual([...starts].sort((a, b) => b - a));
		expect(
			shown.phases[0]!.turns.map((t) => t.id).filter((id) =>
				id.startsWith("t-"),
			),
		).toEqual(["t-h2", "t-h1"]);
		expect(shown.phases[1]!.turns.at(-1)!.id).toBe("g-start");
		expect(Object.keys(shown.phases[0]!.turns[0]!)).toEqual([
			"id",
			"agent",
			"role",
			"round",
			"startedAt",
			"endedAt",
			"entryCount",
			"summary",
		]);
		expect(shown.history.map((h) => h.kind)).toEqual([
			"judgement_resume",
			"operator_resume",
		]);
	});

	it("run equals this run's list entry", () => {
		seedTimeline();
		const listed = JSON.parse(runAutoRunListJson(deps())) as {
			runs: unknown[];
		};
		expect(show().run).toEqual(listed.runs[0]);
	});

	it("entryCount of all items adds up to the timeline's length", () => {
		seedTimeline();
		const { entries } = loadRunTimeline("topic", deps());
		const counted = show()
			.phases.flatMap((p) => p.turns)
			.reduce((sum, turn) => sum + turn.entryCount, 0);
		expect(entries.length).toBeGreaterThan(8);
		expect(counted).toBe(entries.length);
	});
});

describe("show agents", () => {
	it("alive", () => {
		const alive = (over: Partial<RunViewDeps> = {}) =>
			show(over).agents.map((a) => a.alive);
		const reset = () =>
			rmSync(path.join(runDir(RUN_ID), "events.jsonl"), { force: true });

		event("host_started", 0);
		expect(alive()).toEqual([false, false]);

		event("pair_bound", 1);
		expect(alive()).toEqual([true, true]);
		expect(alive({ isHostAlive: () => false })).toEqual([false, false]);

		event("agent_exited", 2, { agent: "codex" });
		expect(alive()).toEqual([true, false]);

		reset();
		event("host_started", 0);
		event("pair_bound", 1);
		event("agent_exited", 2, { agent: "codex" });
		event("pair_bound", 3);
		expect(alive()).toEqual([true, true]);
	});

	it("lastOutputAt and exitedAt", () => {
		event("host_started", 0);
		event("pair_bound", 1);
		event("agent_exited", 2, { agent: "codex" });
		const log = path.join(runDir(RUN_ID), "mount-claude.log");
		writeFileSync(log, "screen");
		utimesSync(log, new Date(at(7)), new Date(at(7)));
		const [claudeAgent, codexAgent] = show().agents;
		expect([claudeAgent!.lastOutputAt, claudeAgent!.exitedAt]).toEqual([
			at(7),
			null,
		]);
		expect([codexAgent!.lastOutputAt, codexAgent!.exitedAt]).toEqual([
			null,
			at(2),
		]);

		event("pair_bound", 3);
		expect(show().agents[1]!.exitedAt).toBeNull();
	});

	it("sessionLog is absolute and exists, or null", () => {
		writeFileSync(path.join(runDir(RUN_ID), "mount-claude.log"), "screen");
		const [claudeAgent, codexAgent] = show().agents;
		expect(path.isAbsolute(claudeAgent!.sessionLog!)).toBe(true);
		expect(existsSync(claudeAgent!.sessionLog!)).toBe(true);
		expect(codexAgent!.sessionLog).toBeNull();
	});

	it("lastMessages: three newest messages, cut to 600, no tool calls or handbacks", () => {
		event("host_started", 0);
		history.handoffs = [handoff("h1", 2)];
		claude([
			...[3, 4, 5, 6].map((minute) => says(minute, `m${minute}`)),
			says(7, "x".repeat(700)),
			runsTool(8),
		]);
		history.handoffs[0]!.handedBackAt = at(9);
		const messages = show().agents[0]!.lastMessages;
		expect(messages.map((m) => m.at)).toEqual([at(7), at(6), at(5)]);
		expect(messages[0]!.text).toHaveLength(600);
		expect(messages[1]!.text).toBe("m6");
	});

	it("a subagent record newer than every main-session entry moves only that agent's lastEntryAt", () => {
		event("host_started", 0);
		claude([says(3, "delegating")]);
		codex(4);
		const before = show().agents.map((a) => a.lastEntryAt);
		expect(before).toEqual([at(3), at(4)]);

		write(path.join(projectDir(), "s1", "subagents", "agent-1.jsonl"), [
			{ type: "user", timestamp: at(25), cwd: worktree },
		]);
		expect(show().agents.map((a) => a.lastEntryAt)).toEqual([at(25), at(4)]);
	});

	it("a subagent's newest time is found behind more untimed data than any tail read covers", () => {
		event("host_started", 0);
		claude([says(3, "delegating")]);
		write(path.join(projectDir(), "s1", "subagents", "agent-1.jsonl"), [
			{ type: "user", timestamp: at(25), cwd: worktree },
			{ type: "summary", text: "x".repeat(9 * 1024 * 1024) },
		]);
		expect(show().agents[0]!.lastEntryAt).toBe(at(25));
	});

	it("a newer session left only as a copy counts for the run, its agent and quiet, beside an older original", () => {
		event("host_started", 0);
		event("workflow_started", 1);
		claude([says(5, "older session")]);
		write(path.join(runDir(RUN_ID), "transcripts", "claude-s2.jsonl"), [
			says(20, "newer session"),
		]);
		const shown = show({
			nowMs: START + 30 * 60_000,
			facts: {
				readWorkflowStrict: () => workflow,
				readWorkflowFacts: () =>
					workflowFacts({
						openTurn: { agent: "claude", round: 1, since: at(2) },
					}),
				readWorkflowHistoryStrict: () => history,
			},
		});
		expect(shown.agents[0]!.lastEntryAt).toBe(at(20));
		expect([shown.run.lastEntryAt, shown.run.quiet]).toEqual([at(20), false]);
	});

	it.each<[string, () => string]>([
		["subagents folder", () => path.join(projectDir(), "s1", "subagents")],
		["session", () => path.join(projectDir(), "s1.jsonl")],
	])(
		"an unreadable %s withholds that agent's lastEntryAt, the run's and quiet, in list and show",
		(_what, target) => {
			event("host_started", 0);
			event("workflow_started", 1);
			claude([says(3, "delegating")]);
			write(path.join(projectDir(), "s1", "subagents", "agent-1.jsonl"), [
				{ type: "user", timestamp: at(28), cwd: worktree },
			]);
			codex(4);
			const over = (turnSince: number): Partial<RunViewDeps> => ({
				nowMs: START + 30 * 60_000,
				facts: {
					readWorkflowStrict: () => workflow,
					readWorkflowFacts: () =>
						workflowFacts({
							openTurn: { agent: "claude", round: 1, since: at(turnSince) },
							lastHandbackAt: { claude: at(2) },
						}),
					readWorkflowHistoryStrict: () => history,
				},
			});
			const facts = (turnSince = 2) => {
				const { run, agents } = show(over(turnSince));
				const listed = JSON.parse(runAutoRunListJson(deps(over(turnSince)))) as {
					runs: unknown[];
				};
				expect(listed.runs[0]).toEqual(run);
				return [run.lastEntryAt, run.quiet, ...agents.map((a) => a.lastEntryAt)];
			};
			expect(facts()).toEqual([at(28), false, at(28), at(4)]);

			chmodSync(target(), 0);
			try {
				expect(facts()).toEqual([null, null, null, at(4)]);
				// A turn younger than the cap is not quiet, whatever its holder did.
				expect(facts(20)).toEqual([null, false, null, at(4)]);
				expect(runAutoRunList(deps(over(2)))).not.toMatch(/quiet|last entry/);
			} finally {
				chmodSync(target(), 0o755);
			}
		},
	);

	it("a handback counts as the agent's activity", () => {
		event("host_started", 0);
		claude([says(3, "working")]);
		history.handoffs = [handoff("h1", 5)];
		expect(show().agents[0]!.lastEntryAt).toBe(at(9));
	});
});

describe("show history", () => {
	const halted = (minutes: number, reason: string | null): LifecycleRow => ({
		at: at(minutes),
		name: "halted",
		reason,
		key: `at:${at(minutes)}`,
	});
	const restart = (minutes: number, resume = true) =>
		event("restart", minutes, {
			resume,
			reason: "pair lost",
			workflowWas: "running",
			origin: null,
		});
	const halts = () =>
		show()
			.history.filter((h) => h.kind === "halt")
			.map((h) => [h.at, h.reason]);

	it("history lists every lifecycle halt but the restart's own, and each resume with its message", () => {
		history.lifecycle = [
			halted(1, "A"),
			halted(11, "pair lost"),
			halted(20, "B"),
		];
		event("judgement_resume", 5, {
			reason: "in scope",
			message: "carry on",
			haltReason: "A",
		});
		restart(10);
		event("restart_resumed", 12, { workflowId: "w1" });
		event("operator_resume", 25, { message: "owner says yes" });
		expect(halts()).toEqual([
			[at(20), "B"],
			[at(1), "A"],
		]);
		const log = renderTimeline(workflowEntries(record, history), []);
		expect(halts()).toHaveLength(
			log.split("\n").filter((line) => line.includes("] halted")).length - 1,
		);
		expect(
			show()
				.history.filter((h) => h.kind.endsWith("_resume"))
				.map((h) => h.message),
		).toEqual(["owner says yes", "carry on"]);
	});

	const resumed = (minutes: number, message?: string): LifecycleRow => ({
		at: at(minutes),
		name: "resumed",
		reason: null,
		key: null,
		...(message === undefined ? {} : { message }),
	});

	it("a resume made outside auto-run is an operator_resume without an origin", () => {
		history.lifecycle = [
			halted(1, "A"),
			resumed(5, "from the dashboard"),
			halted(10, "B"),
			resumed(15),
		];
		expect(show().history).toEqual([
			{ kind: "operator_resume", at: at(15), message: null, origin: null },
			{ kind: "halt", at: at(10), reason: "B" },
			{
				kind: "operator_resume",
				at: at(5),
				message: "from the dashboard",
				origin: null,
			},
			{ kind: "halt", at: at(1), reason: "A" },
		]);
		expect(show().run.operatorResumes).toBe(0);
	});

	it("a resume auto-run made is listed once, by its own event", () => {
		history.lifecycle = [
			resumed(4.99, "m1"),
			resumed(9.99, "m2"),
			halted(21, "pair lost"),
			resumed(21.99),
			resumed(29.99),
			// The operator ends a limit wait with auto-run, and another one directly.
			resumed(41, "m3"),
			resumed(51, "direct"),
			// The host resumes nothing after a wait on a workflow that was already paused.
			resumed(58, "direct too"),
		];
		event("judgement_resume", 5, { reason: "r", message: "m1" });
		event("operator_resume", 10, { message: "m2", origin: "o" });
		restart(20);
		event("restart_resumed", 22, { workflowId: "w1" });
		event("limit_wait", 28, { agent: "claude", workflowWas: "running" });
		event("limit_resumed", 30, { agent: "claude" });
		event("limit_wait", 40, { agent: "claude", workflowWas: "running" });
		event("operator_resume", 41.01, { message: "m3", origin: "o" });
		event("limit_resumed", 42, { agent: "claude", by: "external" });
		event("limit_wait", 50, { agent: "claude", workflowWas: "halted" });
		event("limit_resumed", 52, { agent: "claude", by: "external" });
		event("limit_wait", 57, { agent: "claude", workflowWas: "paused" });
		event("limit_resumed", 59, { agent: "claude" });
		const resumes = show().history.filter((h) => h.kind.endsWith("_resume"));
		expect(resumes.map((h) => [h.kind, h.at, h.message, h.origin])).toEqual([
			["operator_resume", at(58), "direct too", null],
			["operator_resume", at(51), "direct", null],
			["operator_resume", at(41.01), "m3", "o"],
			["operator_resume", at(10), "m2", "o"],
			["judgement_resume", at(5), "m1", null],
		]);
		expect(show().run.operatorResumes).toBe(2);
	});

	it("a halt and a resume of one time are in the reverse of the order the log prints", () => {
		history.lifecycle = [resumed(5, "go"), halted(5, "A")];
		expect(show().history.map((h) => h.kind)).toEqual([
			"operator_resume",
			"halt",
		]);
		const log = renderTimeline(workflowEntries(record, history), []);
		expect(log.indexOf("] halted")).toBeLessThan(
			log.indexOf("] workflow resumed"),
		);
	});

	it("a recovery halt whose host died before restart_resumed is not listed, nor after the retry", () => {
		history.lifecycle = [halted(11, "pair lost")];
		restart(10);
		event("host_exited", 12);
		expect(show().history.map((h) => h.kind)).toEqual(["restart"]);
		restart(20);
		event("restart_resumed", 22, { workflowId: "w1" });
		expect(show().history.map((h) => h.kind)).toEqual(["restart", "restart"]);
	});

	it("a halt with another reason, before the restart or after restart_resumed, is listed", () => {
		history.lifecycle = [
			halted(1, "max rounds"),
			halted(15, "reviewer rejected twice"),
			halted(16, "pair lost"),
		];
		restart(10);
		event("restart_resumed", 12, { workflowId: "w1" });
		expect(halts()).toEqual([
			[at(16), "pair lost"],
			[at(15), "reviewer rejected twice"],
			[at(1), "max rounds"],
		]);
	});

	it("a halt after a restart without resume is listed", () => {
		history.lifecycle = [halted(11, "pair lost"), halted(12, null)];
		restart(10, false);
		expect(halts()).toEqual([
			[at(12), null],
			[at(11), "pair lost"],
		]);
	});

	it("each history kind carries exactly its documented fields", () => {
		history.lifecycle = [halted(1, "A")];
		event("judgement_resume", 2, {
			reason: "r1",
			message: "m1",
			haltReason: "A",
			origin: "o",
		});
		event("judgement_resume", 3, {
			reason: "r2",
			message: "m2",
			haltReason: "A",
		});
		event("operator_resume", 4, { message: "m3" });
		event("restart", 5, { resume: false, reason: "stalled" });
		event("parked", 6, { reason: "waiting", condition: "c" });
		event("limit_wait", 7, { agent: "claude" });
		event("limit_resumed", 8);
		event("limit_wait_expired", 9);
		event("limit_wait_abandoned", 10);
		const items = show().history;
		expect(items.map((h) => [h.kind, Object.keys(h)])).toEqual([
			["limit_wait_abandoned", ["kind", "at"]],
			["limit_wait_expired", ["kind", "at"]],
			["limit_resumed", ["kind", "at"]],
			["limit_wait", ["kind", "at"]],
			["parked", ["kind", "at", "reason", "origin"]],
			["restart", ["kind", "at", "origin"]],
			["operator_resume", ["kind", "at", "message", "origin"]],
			[
				"judgement_resume",
				["kind", "at", "reason", "message", "number", "origin"],
			],
			[
				"judgement_resume",
				["kind", "at", "reason", "message", "number", "origin"],
			],
			["halt", ["kind", "at", "reason"]],
		]);
		const judgements = items.filter((h) => h.kind === "judgement_resume");
		expect(judgements.map((h) => [h.number, h.origin])).toEqual([
			[2, null],
			[1, "o"],
		]);
		expect(items.find((h) => h.kind === "parked")!.origin).toBeNull();
		expect(readRunEvents(RUN_ID)).toHaveLength(9);
	});
});

async function runCli(
	...args: string[]
): Promise<{ out: string; err: string; exitCode: number }> {
	const previousExitCode = process.exitCode;
	process.exitCode = undefined;
	let out = "";
	let err = "";
	const logSpy = vi
		.spyOn(console, "log")
		.mockImplementation((...parts: unknown[]) => {
			out += `${parts.join(" ")}\n`;
		});
	const errorSpy = vi
		.spyOn(console, "error")
		.mockImplementation((...parts: unknown[]) => {
			err += `${parts.join(" ")}\n`;
		});
	try {
		await createCli().parseAsync(["node", "whisper", "auto-run", ...args]);
		return { out, err, exitCode: Number(process.exitCode ?? 0) };
	} finally {
		logSpy.mockRestore();
		errorSpy.mockRestore();
		process.exitCode = previousExitCode;
	}
}

function snapshot(root: string): Array<[string, string, number]> {
	return readdirSync(root, { recursive: true, encoding: "utf8" })
		.sort()
		.map((name) => {
			const file = path.join(root, name);
			const stat = statSync(file);
			return [
				name,
				stat.isDirectory() ? "" : readFileSync(file, "base64"),
				stat.mtimeMs,
			];
		});
}

/** Written as `wait` writes it: a record the reader rejects would survive pruning too. */
const seedDeadWaiter = () =>
	writeWaiter(RUN_ID, {
		pid: 999999,
		startTime: "t",
		origin: null,
		at: at(1),
	});

/** A plan of three tasks: the first is complete and the second has been started. */
function seedProgress(): void {
	const ledger = path.join(
		worktree,
		".ai-whisper/plan-execution/p/progress.md",
	);
	mkdirSync(path.dirname(ledger), { recursive: true });
	writeFileSync(
		ledger,
		"# Plan-execution ledger — plan: plan.md\nTask 1: complete (abc)\nTask 2: base abc\n",
	);
	writeFileSync(
		path.join(worktree, "plan.md"),
		"### Task 1: a\n### Task 2: b\n### Task 3: c\n",
	);
}

const busy = () => {
	throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
};

describe("show failures and side effects", () => {
	it("show: unknown run and a database error exit 1 with empty stdout", async () => {
		const unknown = await runCli("show", "nope", "--json");
		expect(unknown).toMatchObject({ out: "", exitCode: 1 });
		expect(unknown.err).toContain("nope");

		writeFileSync(
			path.join(stateRoot, "state.db"),
			"not a database".repeat(100),
		);
		const broken = await runCli("show", "topic", "--json");
		expect(broken).toMatchObject({ out: "", exitCode: 1 });
		expect(broken.err).toContain("database");
	});

	it("--limit and --before without --turn exit 1 with empty stdout", async () => {
		for (const flag of ["--limit", "--before"]) {
			const result = await runCli("show", "topic", flag, "5", "--json");
			expect(result).toMatchObject({ out: "", exitCode: 1 });
			expect(result.err).toContain("--turn");
		}
	});

	it("show on a busy database exits 0 with phases [] and run.phase null", () => {
		event("host_started", 0);
		claude([says(3, "working")]);
		const shown = show({
			facts: {
				readWorkflowStrict: busy,
				readWorkflowFacts: busy,
				readWorkflowHistoryStrict: busy,
			},
		});
		expect([shown.phases, shown.history, shown.run.phase]).toEqual([
			[],
			[],
			null,
		]);
		expect(shown.agents.map((a) => a.lastEntryAt)).toEqual([null, null]);
		expect(shown.agents[0]!.lastMessages).toEqual([
			{ at: at(3), text: "working" },
		]);
	});

	it.each(["readWorkflowFacts", "readWorkflowHistoryStrict"] as const)(
		"when only %s is busy, phases and history are empty and run withholds its live facts",
		(method) => {
			seedTimeline();
			event("workflow_started", 1);
			workflow = { ...workflow, updatedAt: at(50) };
			seedProgress();
			const facts: RunViewDeps["facts"] = {
				readWorkflowStrict: () => workflow,
				readWorkflowFacts: () =>
					workflowFacts({
						openTurn: { agent: "claude", round: 1, since: at(20) },
					}),
				readWorkflowHistoryStrict: () => history,
			};
			const withheld = {
				phase: null,
				round: null,
				turn: null,
				quiet: null,
				lastEntryAt: null,
				progress: null,
				stateSince: null,
			};
			const { run } = show({ facts });
			for (const field of Object.keys(withheld))
				expect(run[field], field).not.toBeNull();

			const shown = show({ facts: { ...facts, [method]: busy } });
			expect([shown.phases, shown.history]).toEqual([[], []]);
			expect(shown.run).toEqual({ ...run, ...withheld });
			expect(shown.agents.map((a) => a.lastEntryAt)).toEqual([null, null]);
		},
	);

	it("show --json leaves the state root, the worktree and the fake home byte-identical", () => {
		seedTimeline();
		writeFileSync(path.join(runDir(RUN_ID), "mount-claude.log"), "screen");
		seedDeadWaiter();
		const before = [stateRoot, worktree, home].map(snapshot);
		show();
		expect([stateRoot, worktree, home].map(snapshot)).toEqual(before);
		expect(existsSync(path.join(runDir(RUN_ID), "transcripts"))).toBe(false);
	});

	const textOf = (over: Partial<RunViewDeps> = {}) =>
		runAutoRunShow({ run: "topic", deps: deps(over) });

	it("show without --json prints the same facts as text", () => {
		seedTimeline();
		event("workflow_started", 1);
		event("agent_exited", 42, { agent: "codex" });
		event("parked", 45, { reason: "needs a decision", origin: "o2" });
		record = { ...record, startedBy: { origin: "o3" } };
		writeRunRecord(record);
		history.phaseRuns[0]!.outcome = "approved";
		history.lifecycle = [
			{ at: at(28), name: "halted", reason: "escalated", key: "at:h" },
		];
		for (const agent of ["claude", "codex"])
			write(path.join(runDir(RUN_ID), `mount-${agent}.log`), ["screen"]);
		writeWaiter(RUN_ID, {
			pid: 4242,
			startTime: "s",
			origin: "o4",
			at: at(41),
		});
		seedProgress();
		const over: Partial<RunViewDeps> = {
			nowMs: START + 46 * 60_000,
			isWaiterAlive: () => true,
			facts: {
				readWorkflowStrict: () => workflow,
				readWorkflowFacts: () =>
					workflowFacts({
						openTurn: { agent: "codex", round: 1, since: at(20) },
					}),
				readWorkflowHistoryStrict: () => history,
			},
		};
		const shown = show(over);
		const text = textOf(over);

		const missing: string[] = [];
		const check = (value: unknown, where: string): void => {
			if (value !== null && typeof value === "object") {
				for (const [key, inner] of Object.entries(value))
					check(inner, `${where}.${key}`);
				return;
			}
			// Null and true or false are words of their own, checked line by line below.
			if (typeof value !== "string" && typeof value !== "number") return;
			const printed =
				where === ".run.type" ? "sdd" : String(value).replace(/\s+/g, " ").trim();
			if (!text.includes(printed)) missing.push(`${where} ${printed}`);
		};
		check({ ...shown, schemaVersion: null }, "");
		expect(missing).toEqual([]);

		expect(text.split("\n").slice(0, 16)).toEqual([
			"topic  sdd  running  plan-execution r1",
			`  id ${RUN_ID}`,
			`  state since ${at(40)}`,
			"  reason -",
			"  repository /repo",
			`  worktree ${worktree} (present)`,
			"  branch feat/topic from abc",
			`  created ${at(0)}, started by o3`,
			"  restarts 0, judgement resumes 1 of 2, operator resumes 1",
			`  last entry ${at(21)}`,
			`  turn codex, reviewer, round 1, since ${at(20)}`,
			"  quiet yes",
			"  progress 1 of 3, now on task 2",
			`  supervisor o4, since ${at(41)}`,
			expect.stringMatching(/^claude {2}implementer {2}alive {2}last entry /),
			expect.stringMatching(/^ {2}log /),
		]);
		expect(text).toContain(`codex  reviewer  not running, exited ${at(42)}  `);
		expect(text).toMatch(/^ {4}t-h2 {2}codex reviewer r1 {2}/m);
		expect(text).toContain(
			`  ${at(40)}  judgement_resume 1  r — m\n  ${at(30)}  operator_resume by o1  go on\n  ${at(28)}  halt  escalated`,
		);
	});

	it("text says unknown or none where the JSON has null or false", () => {
		seedTimeline();
		history.lifecycle = [
			{ at: at(44), name: "resumed", reason: null, key: null },
		];
		rmSync(worktree, { recursive: true });
		const text = textOf();
		for (const line of [
			`  worktree ${worktree} (missing)`,
			`  created ${at(0)}, started by -`,
			"  turn -",
			"  quiet no",
			"  progress -",
			"  supervisor -",
			"  log - (120x40)",
			`  ${at(44)}  operator_resume`,
		])
			expect(text.split("\n")).toContain(line);

		const locked = textOf({
			facts: {
				readWorkflowStrict: busy,
				readWorkflowFacts: busy,
				readWorkflowHistoryStrict: busy,
			},
		});
		for (const line of ["  state since -", "  last entry -", "  quiet unknown"])
			expect(locked.split("\n")).toContain(line);
	});
});

interface Page {
	schemaVersion: number;
	turnId: string;
	entries: Array<{ at: string; actor: string; kind: string; text: string }>;
	nextCursor: string | null;
}

function page(
	turn: string,
	opts: { before?: string; limit?: number; run?: string } = {},
	over: Partial<RunViewDeps> = {},
): Page {
	return JSON.parse(
		runAutoRunShow({
			run: opts.run ?? "topic",
			json: true,
			turn,
			...(opts.before === undefined ? {} : { before: opts.before }),
			...(opts.limit === undefined ? {} : { limit: String(opts.limit) }),
			deps: deps(over),
		}),
	) as Page;
}

function allPages(turn: string, limit?: number): Page[] {
	const pages: Page[] = [];
	let before: string | undefined;
	do {
		const next = page(turn, {
			...(before === undefined ? {} : { before }),
			...(limit === undefined ? {} : { limit }),
		});
		pages.push(next);
		before = next.nextCursor ?? undefined;
	} while (before !== undefined && pages.length < 1000);
	return pages;
}

const texts = (pages: Page[]) =>
	pages.flatMap((p) => p.entries.map((e) => e.text));

const itemIds = () =>
	show().phases.flatMap((p) => p.turns.map((turn) => turn.id));

/** One turn, `t-h1`, holding its header, request, handback and the given messages. */
function seedTurn(messages: number): void {
	event("host_started", 0);
	history.handoffs = [handoff("h1", 11)];
	claude(
		Array.from({ length: messages }, (_, i) =>
			says(12 + i / 1000, `message ${i}`),
		),
	);
}

describe("show --turn", () => {
	it("paging a turn with --limit 2 returns each entry once, in reverse timeline order, entryCount in total", () => {
		seedTurn(2);
		const turn = show()
			.phases.flatMap((p) => p.turns)
			.find((t) => t.id === "t-h1")!;
		const pages = allPages("t-h1", 2);
		expect(pages.map((p) => p.entries.length)).toEqual([2, 2, 1]);
		expect(pages.map((p) => p.nextCursor === null)).toEqual([
			false,
			false,
			true,
		]);
		const own = loadRunTimeline("topic", deps()).entries.slice(
			-turn.entryCount,
		);
		expect(texts(pages)).toEqual(own.map((e) => e.text).reverse());
		expect(pages.flatMap((p) => p.entries)).toHaveLength(turn.entryCount);
		expect(Object.keys(pages[0]!)).toEqual([
			"schemaVersion",
			"turnId",
			"entries",
			"nextCursor",
		]);
		expect(pages[0]!.turnId).toBe("t-h1");
		for (const entry of pages.flatMap((p) => p.entries))
			expect(Object.keys(entry)).toEqual(["at", "actor", "kind", "text"]);
	});

	it("the default limit is 50 and 500 is accepted", () => {
		seedTurn(510);
		expect(
			buildTurnPage("topic", { turnId: "t-h1" }, deps()).entries,
		).toHaveLength(50);
		expect(page("t-h1", { limit: 500 }).entries).toHaveLength(500);
		for (const limit of [0, 501, 1.5, Number.NaN])
			expect(() =>
				buildTurnPage("topic", { turnId: "t-h1", limit }, deps()),
			).toThrow("--limit");
	});

	/** Entry lines without what only the log prints: its notes, day lines and `→ <target>`. */
	const entryLines = (timeline: string) =>
		timeline
			.split("\n")
			.filter((line) => line !== "" && !/^(note: |── )/.test(line))
			.map((line) => line.replace(/^(\S+ \[\S+) → \w+\]/, "$1]"));
	const logLines = () =>
		entryLines(
			runAutoRunLog({
				run: "topic",
				reader: { readWorkflowHistory: () => history },
				home,
			}),
		);
	const pagedLines = (newestFirst: Page["entries"]) =>
		entryLines(
			renderTimeline([...newestFirst].reverse() as TimelineEntry[], []),
		);

	it("paging every item in show order gives the log's entries exactly reversed, ties included", () => {
		event("host_started", 0);
		history.phaseRuns = [phaseRun("p1", "plan-execution", 10, null)];
		history.handoffs = [
			handoff("h1", 10, { phaseRunId: "p1" }),
			handoff("h2", 20, { phaseRunId: "p1", target: "codex" }),
		];
		event("operator_resume", 10, { message: "tied event" });
		claude([says(10, "tied message"), says(14, "tied with handback")]);
		event("operator_resume", 30, { message: "after the turns" });
		event("host_exited", 59);
		const { entries } = loadRunTimeline("topic", deps());
		expect(entries.filter((e) => e.at === at(10)).length).toBeGreaterThan(3);

		const ids = itemIds();
		expect(ids.length).toBeGreaterThan(2);
		const paged = ids.flatMap((id) =>
			allPages(id, 2).flatMap((p) => p.entries),
		);
		expect(paged).toHaveLength(entries.length);
		expect(pagedLines(paged)).toEqual(logLines());
	});

	it("an agent with more entries than a call takes arguments is in the log as it is in the pages", () => {
		event("host_started", 0);
		event("host_exited", 59);
		for (const [index, name] of ["s1", "s2"].entries())
			write(path.join(projectDir(), `${name}.jsonl`), [
				says(1 + index, name),
				...Array.from({ length: 65 }, (_, line) => ({
					...says(3 + line / 10, ""),
					message: {
						content: Array.from({ length: 1000 }, (_, i) => ({
							type: "text",
							text: `${name} ${line} ${i}`,
						})),
					},
				})),
			]);

		const logged = logLines();
		expect(logged.length).toBe(2 * 65_001 + 2);
		const { entries } = loadRunTimeline("topic", deps());
		const shown = pagedLines([...entries].reverse());
		// Compared as one string: a diff of this many lines would take minutes to print.
		expect(shown.join("\n") === logged.join("\n")).toBe(true);
		const newest = page("g-start", { limit: 500 }).entries;
		expect(pagedLines(newest)).toEqual(logged.slice(-500));
	});

	it("a cursor still works after entries are appended, and ids are unchanged", () => {
		event("host_started", 0);
		history.handoffs = [
			handoff("h1", 11, {
				status: "accepted",
				handbackText: null,
				handedBackAt: null,
				resolvedAt: null,
			}),
		];
		claude([says(12, "first"), says(13, "second")]);
		const ids = itemIds();
		expect(ids).toEqual(["t-h1", "g-start"]);
		const first = page("t-h1", { limit: 1 });

		claude([says(12, "first"), says(13, "second"), says(14, "third")]);
		expect(itemIds()).toEqual(ids);
		expect(
			texts([page("t-h1", { before: first.nextCursor!, limit: 1 })]),
		).toEqual(["first"]);
	});

	/** The rest of an item after the page that gave `cursor`, one entry at a time, newest first. */
	const rest = (cursor: string | null, turn = "t-h1") => {
		const found: string[] = [];
		while (cursor !== null && found.length < 100) {
			const next = page(turn, { before: cursor, limit: 1 });
			found.push(...texts([next]));
			cursor = next.nextCursor;
		}
		return found;
	};
	const REQUEST = [
		"request h1",
		"handoff codex → claude · plan-execution, round 1",
	];

	it("an entry written late between or before those left is returned, and none is skipped or repeated", () => {
		event("host_started", 0);
		history.handoffs = [handoff("h1", 11, { handedBackAt: at(20) })];
		const [a, b, c, d, e] = [12, 13, 14, 15, 16].map((minute, i) =>
			says(minute, "abcde"[i]!),
		);
		claude([b, d, e]);
		const first = page("t-h1", { limit: 3 });
		expect(texts([first])).toEqual(["handback h1", "e", "d"]);
		expect(rest(first.nextCursor)).toEqual(["b", ...REQUEST]);

		claude([a, b, c, d, e]);
		expect(rest(first.nextCursor)).toEqual(["c", "b", "a", ...REQUEST]);
	});

	it("a cursor among entries of one time keeps its place when more of that time arrive", () => {
		event("host_started", 0);
		history.handoffs = [handoff("h1", 11, { handedBackAt: at(20) })];
		claude([says(14, "same"), says(14, "same"), says(14, "last")]);
		const first = page("t-h1", { limit: 3 });
		expect(texts([first])).toEqual(["handback h1", "last", "same"]);
		expect(rest(first.nextCursor)).toEqual(["same", ...REQUEST]);

		// An earlier file name puts its entries first among those of one time.
		write(path.join(projectDir(), "s0.jsonl"), [
			says(14, "other session"),
			says(14, "last"),
			says(14, "same"),
		]);
		expect(rest(first.nextCursor)).toEqual([
			"same",
			"same",
			"last",
			"other session",
			...REQUEST,
		]);
	});

	it("a late entry equal to the cursor's own does not take its place", () => {
		event("host_started", 0);
		claude([says(14, "same"), says(14, "same"), says(14, "last")]);
		const first = page("g-start", { limit: 2 });
		expect(texts([first])).toEqual(["last", "same"]);

		write(path.join(projectDir(), "s0.jsonl"), [
			says(14, "other"),
			says(14, "same"),
		]);
		expect(rest(first.nextCursor, "g-start")).toEqual([
			"same",
			"same",
			"other",
			"host started",
		]);
	});

	const copyOf = (session: string) =>
		path.join(runDir(RUN_ID), "transcripts", `claude-${session}.jsonl`);

	it("a cursor names the same entry in a session's original and in its copy", () => {
		event("host_started", 0);
		const lines = ["a", "same", "same", "same", "z"].map((t) => says(14, t));
		const original = claude(lines);
		const first = page("g-start", { limit: 2 });
		expect(texts([first])).toEqual(["z", "same"]);
		const older = ["same", "same", "a", "host started"];
		expect(rest(first.nextCursor, "g-start")).toEqual(older);

		write(path.join(projectDir(), "s0.jsonl"), [says(14, "same")]);
		write(copyOf("s1"), lines);
		rmSync(original);
		const withLate = ["same", "same", "a", "same", "host started"];
		expect(rest(first.nextCursor, "g-start")).toEqual(withLate);
		const fromCopy = page("g-start", { limit: 2 });
		expect(fromCopy).toEqual(first);

		claude(lines);
		expect(rest(fromCopy.nextCursor, "g-start")).toEqual(withLate);
	});

	it("a cursor whose session is gone, or shorter in its copy, skips and repeats nothing that is left", () => {
		event("host_started", 0);
		claude([says(12, "before"), says(14, "x1"), says(14, "x2")]);
		const second = write(path.join(projectDir(), "s2.jsonl"), [
			says(14, "y1"),
			says(14, "y2"),
			says(14, "y3"),
		]);
		const first = page("g-start", { limit: 2 });
		expect(texts([first])).toEqual(["y3", "y2"]);
		const others = ["x2", "x1", "before", "host started"];

		rmSync(second);
		expect(rest(first.nextCursor, "g-start")).toEqual(others);
		write(copyOf("s2"), [says(14, "y1")]);
		expect(rest(first.nextCursor, "g-start")).toEqual(["y1", ...others]);
	});

	it("every cursor among tied entries of all sources keeps its place when an equal entry comes first", () => {
		event("host_started", 0);
		history.handoffs = [handoff("h1", 11, { handedBackAt: at(20) })];
		for (let i = 0; i < 2; i++)
			event("operator_resume", 11, { message: "same" });
		claude([says(11, "same"), says(11, "same")]);
		write(path.join(projectDir(), "s2.jsonl"), [says(11, "same")]);
		codex(11);
		const cursors = allPages("t-h1", 1).map((p) => p.nextCursor);
		expect(cursors).toHaveLength(9);

		write(path.join(projectDir(), "s0.jsonl"), [says(11, "same")]);
		const now = texts(allPages("t-h1"));
		// Newest first: the handback, codex, s2, twice s1, and then the late entry.
		const late = 5;
		cursors.slice(0, -1).forEach((cursor, index) => {
			const own = index < late ? index : index + 1;
			expect(rest(cursor), `cursor ${index}`).toEqual(now.slice(own + 1));
		});
	});

	it("a cursor altered in any of its parts is refused", () => {
		seedTurn(3);
		const cursor = page("t-h1", { limit: 2 }).nextCursor!;
		expect(page("t-h1", { before: cursor }).entries).toHaveLength(4);
		const parts = cursor.split(".");
		expect(parts).toHaveLength(4);
		parts.forEach((part, index) => {
			const last = part.at(-1) === "1" ? "2" : "1";
			const altered = [...parts];
			altered[index] = `${part.slice(0, -1)}${last}`;
			expect(() => page("t-h1", { before: altered.join(".") })).toThrow(
				"cursor",
			);
		});
	});

	it("a cursor keeps its place when its own entry changes or is gone", () => {
		event("host_started", 0);
		history.handoffs = [handoff("h1", 11, { handedBackAt: at(20) })];
		claude([says(12, "a"), says(14, "b")]);
		const onMessage = page("t-h1", { limit: 2 }).nextCursor;
		const onRequest = page("t-h1", { limit: 4 }).nextCursor;
		expect(rest(onMessage)).toEqual(["a", ...REQUEST]);
		expect(rest(onRequest)).toEqual([REQUEST[1]]);

		claude([says(12, "a")]);
		expect(rest(onMessage)).toEqual(["a", ...REQUEST]);
		// A resume puts its notice in front of a request that is still pending.
		history.handoffs[0]!.requestText = "notice\nrequest h1";
		expect(rest(onRequest)).toEqual([REQUEST[1]]);
	});

	it("a cursor on the opening item still works after it grows and the first phase starts", () => {
		event("host_started", 0);
		event("operator_resume", 2, { message: "one" });
		const first = page("g-start", { limit: 1 });

		event("operator_resume", 3, { message: "two" });
		history.phaseRuns = [phaseRun("p1", "plan-execution", 10, null)];
		expect(itemIds()).toContain("g-start");
		const older = page("g-start", { before: first.nextCursor! });
		expect(older.entries).toHaveLength(1);
		expect(older.entries[0]!.at).toBe(at(0));
		expect(older.nextCursor).toBeNull();
	});

	it("a cursor from another run or another item is refused even when it is in range", () => {
		const other: RunRecord = {
			...record,
			runId: "ar_20261129100000_d4e5f6",
			name: "other",
		};
		writeRunRecord(other);
		for (const runId of [RUN_ID, other.runId])
			for (const minutes of [12, 13])
				appendRunEvent(runId, {
					at: at(minutes),
					type: "operator_resume",
					message: `at ${minutes}`,
				});
		for (let minutes = 1; minutes <= 5; minutes++)
			event("operator_resume", 30 + minutes, { message: "later" });
		history.handoffs = [handoff("h1", 11)];

		const cursor = page("t-h1", { limit: 1 }).nextCursor!;
		// The other run's turn holds the very entry this cursor names.
		expect(page("t-h1", { run: "other" }).entries).toEqual(
			page("t-h1").entries,
		);
		expect(() => page("t-h1", { run: "other", before: cursor })).toThrow(
			"cursor",
		);
		const gap = itemIds().find((id) => id.startsWith("g-h1"))!;
		expect(page(gap).entries).toHaveLength(5);
		expect(() => page(gap, { before: cursor })).toThrow("cursor");
		expect(page("t-h1", { before: cursor, limit: 1 }).entries).toHaveLength(1);
	});

	it.each([
		["--limit", "0", "--limit"],
		["--limit", "501", "--limit"],
		["--limit", "1.5", "--limit"],
		["--limit", "1e2", "--limit"],
		["--before", "", "cursor"],
		["--before", "zzz", "cursor"],
		["--before", "c3", "cursor"],
		["--before", "c2.0123456789ab", "cursor"],
		["--before", "<own>0", "cursor"],
		["--before", "c1<rest>", "cursor"],
		["--before", "c9999999999999<rest>", "cursor"],
	])("show --turn x %s %j", async (flag, value, message) => {
		vi.stubEnv("HOME", home);
		seedTimeline();
		const valid = await runCli(
			"show",
			"topic",
			"--turn",
			"g-start",
			"--limit",
			"1",
			"--json",
		);
		expect(valid).toMatchObject({ err: "", exitCode: 0 });
		const own = (JSON.parse(valid.out) as Page).nextCursor!;
		// The cursor's first number is a time: the cases put it before and past every entry.
		const afterTime = own.slice(own.indexOf("."));

		const result = await runCli(
			"show",
			"topic",
			"--turn",
			"g-start",
			flag,
			value.replace("<own>", own).replace("<rest>", afterTime),
			"--json",
		);
		expect(result).toMatchObject({ out: "", exitCode: 1 });
		expect(result.err).toContain(message);
	});

	it.each([
		[["topic", "--limit", "5"], "--turn"],
		[["topic", "--before", "c2.abc"], "--turn"],
		[["topic", "--turn", "nope"], "nope"],
		[["nope", "--turn", "x"], "No auto-run"],
	])("show argument errors: %j", async (args, message) => {
		vi.stubEnv("HOME", home);
		seedTimeline();
		const result = await runCli("show", ...args, "--json");
		expect(result).toMatchObject({ out: "", exitCode: 1 });
		expect(result.err).toContain(message);
	});

	it("show --turn on a busy database exits 1 and says busy", () => {
		seedTurn(2);
		const facts = {
			readWorkflowStrict: () => workflow,
			readWorkflowFacts: () => workflowFacts(),
			readWorkflowHistoryStrict: () => history,
		};
		for (const name of [
			"readWorkflowStrict",
			"readWorkflowHistoryStrict",
		] as const)
			expect(() =>
				page("t-h1", {}, { facts: { ...facts, [name]: busy } }),
			).toThrow("The database is busy; try again.");
	});

	it("show --turn leaves the state root byte-identical", () => {
		seedTimeline();
		seedDeadWaiter();
		const before = [stateRoot, worktree, home].map(snapshot);
		page("t-h1");
		expect([stateRoot, worktree, home].map(snapshot)).toEqual(before);
		expect(existsSync(path.join(runDir(RUN_ID), "transcripts"))).toBe(false);
	});

	it("show --turn without --json prints the entries as text", () => {
		seedTurn(2);
		const text = runAutoRunShow({
			run: "topic",
			turn: "t-h1",
			limit: "4",
			deps: deps(),
		});
		expect(text.indexOf("message 1")).toBeGreaterThan(-1);
		expect(text.indexOf("message 1")).toBeLessThan(text.indexOf("message 0"));
		expect(text).toContain(`${at(12)}  claude  message  message 0`);
		expect(text).toContain(`--before ${page("t-h1", { limit: 4 }).nextCursor}`);
	});
});
