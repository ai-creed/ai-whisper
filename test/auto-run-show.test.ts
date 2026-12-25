import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
import { loadRunTimeline } from "../packages/cli/src/auto-run/show.ts";
import type { RunViewDeps } from "../packages/cli/src/auto-run/run-view.ts";
import type { WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import { runAutoRunListJson } from "../packages/cli/src/commands/auto-run/list.ts";
import { runAutoRunShow } from "../packages/cli/src/commands/auto-run/show.ts";
import { createCli } from "../packages/cli/src/create-cli.ts";
import { viewDeps } from "./helpers/auto-run-view-deps.ts";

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
			readWorkflowFacts: () => ({ openTurn: null, lastHandbackAt: {} }),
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
		const busy = () => {
			throw Object.assign(new Error("database is locked"), {
				code: "SQLITE_BUSY",
			});
		};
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

	it("show --json leaves the state root, the worktree and the fake home byte-identical", () => {
		seedTimeline();
		writeFileSync(path.join(runDir(RUN_ID), "mount-claude.log"), "screen");
		mkdirSync(path.join(runDir(RUN_ID), "waiters"));
		writeFileSync(
			path.join(runDir(RUN_ID), "waiters", "999999-0a1b2c3d.json"),
			JSON.stringify({
				pid: 999999,
				startTime: "t",
				origin: null,
				since: at(1),
			}),
		);
		const before = [stateRoot, worktree, home].map(snapshot);
		show();
		expect([stateRoot, worktree, home].map(snapshot)).toEqual(before);
		expect(existsSync(path.join(runDir(RUN_ID), "transcripts"))).toBe(false);
	});

	it("show without --json prints the same facts as text", () => {
		seedTimeline();
		const text = runAutoRunShow({ run: "topic", deps: deps() });
		for (const part of [
			"topic",
			"claude",
			"codex",
			"writing-plans",
			"plan-execution",
			"go on",
		]) {
			expect(text).toContain(part);
		}
	});
});
