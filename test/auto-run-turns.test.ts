import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createActivityLookup } from "../packages/cli/src/auto-run/activity.ts";
import { appendRunEvent, type RunRecord } from "../packages/cli/src/auto-run/run-store.ts";
import type { HandoffRow, PhaseRunRow, WorkflowHistory } from "../packages/cli/src/auto-run/state-reader.ts";
import { readRunTimeline } from "../packages/cli/src/auto-run/timeline.ts";
import {
	claudeProjectFolder,
	copyTranscripts,
	readCopiedTranscripts,
	readTranscriptEntries,
	runIntervals,
	type TimelineEntry,
} from "../packages/cli/src/auto-run/transcripts.ts";
import { groupTimeline, type PhaseItem, type TurnItem } from "../packages/cli/src/auto-run/turns.ts";

const RUN_ID = "ar_20261129100211_a1b2c3";
const at = (time: string): string => `2026-11-29T${time}.000Z`;

let root: string;
let previousRoot: string | undefined;

beforeEach(() => {
	previousRoot = process.env.AI_WHISPER_STATE_ROOT;
	root = mkdtempSync(path.join(os.tmpdir(), "aw-turns-"));
	process.env.AI_WHISPER_STATE_ROOT = path.join(root, "state");
});
afterEach(() => {
	if (previousRoot === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
	else process.env.AI_WHISPER_STATE_ROOT = previousRoot;
	rmSync(root, { recursive: true, force: true });
});

function makeRecord(overrides: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: RUN_ID,
		name: "topic",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/topic",
		branch: "feat/topic",
		baseCommit: "abc123",
		specPath: "spec.md",
		specSha256: "deadbeef",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: at("10:00:00"),
		host: null,
		collabId: "collab_c1",
		workflowId: "wf_abc123",
		...overrides,
	};
}

function phase(id: string, name: string, start: string, end: string | null, outcome: string | null = null): PhaseRunRow {
	return {
		phaseRunId: id,
		phaseIndex: 0,
		phaseName: name,
		startedAt: at(start),
		endedAt: end === null ? null : at(end),
		outcome,
	};
}

function handoff(
	id: string,
	created: string,
	back: string | null,
	overrides: Partial<HandoffRow> = {},
): HandoffRow {
	return {
		handoffId: id,
		phaseName: "plan-execution",
		round: 1,
		step: "implement",
		sender: "codex",
		target: "claude",
		requestText: `request ${id}`,
		createdAt: at(created),
		handbackText: back === null ? null : `handback ${id}`,
		handedBackAt: back === null ? null : at(back),
		verdict: null,
		verdictAt: null,
		phaseRunId: "wfp_a",
		status: back === null ? "pending" : "handed_back",
		resolvedAt: back === null ? null : at(back),
		lastActivityAt: at(created),
		...overrides,
	};
}

function makeHistory(overrides: Partial<WorkflowHistory> = {}): WorkflowHistory {
	return {
		workflow: { createdAt: at("10:00:00"), updatedAt: at("11:00:00"), status: "running", haltReason: null },
		phaseRuns: [phase("wfp_a", "plan-execution", "10:00:00", null)],
		lifecycle: [],
		handoffs: [],
		...overrides,
	};
}

function said(time: string, text: string, actor: "claude" | "codex" = "claude"): TimelineEntry {
	return { at: at(time), actor, kind: "message", text };
}

function input(history: WorkflowHistory | null, transcripts: TimelineEntry[] = []) {
	const record = makeRecord();
	const entries = readRunTimeline(RUN_ID, record, { history, events: [], transcripts });
	return { entries, history, record };
}

const flat = (phases: PhaseItem[]): TimelineEntry[] => phases.flatMap((p) => p.items.flatMap((i) => i.entries));
const items = (phases: PhaseItem[]): TurnItem[] => phases.flatMap((p) => p.items);
const texts = (item: TurnItem): string[] => item.entries.map((e) => e.text);
/** Each item as its id and its entries' texts, with the handoff header shortened. */
const shape = (phases: PhaseItem[]): Array<[string, string[]]> =>
	items(phases).map((item) => [item.id, texts(item).map((t) => (t.startsWith("handoff ") ? "header" : t))]);

/** Two phases, two turns, a verdict and lifecycle entries around them. */
function busyRun() {
	const history = makeHistory({
		phaseRuns: [
			phase("wfp_a", "plan-writing", "10:00:00", "10:20:00", "done"),
			phase("wfp_b", "plan-execution", "10:20:00", null),
		],
		lifecycle: [
			{ at: at("09:59:00"), name: "created", reason: null, key: null },
			{ at: at("10:25:00"), name: "paused", reason: null, key: null },
		],
		handoffs: [
			handoff("ho_1", "10:00:00", "10:10:00", { verdict: "approve", verdictAt: at("10:20:00") }),
			handoff("ho_2", "10:30:00", null, { phaseRunId: "wfp_b", target: "codex", sender: "claude", round: 2 }),
		],
	});
	return input(history, [
		said("09:58:00", "before"),
		said("10:00:00", "one"),
		said("10:10:00", "after handback"),
		said("10:30:00", "two", "codex"),
		said("10:40:00", "three", "codex"),
	]);
}

describe("grouping a timeline into phases and turns", () => {
	it("every entry is in exactly one item and each item is an unbroken range", () => {
		const x = busyRun();
		const phases = groupTimeline(x);
		expect(flat(phases)).toEqual(x.entries);
		for (const item of items(phases)) {
			const start = x.entries.indexOf(item.entries[0]!);
			expect(item.entries).toEqual(x.entries.slice(start, start + item.entries.length));
		}
	});

	it("the spec's tied-timestamp case", () => {
		const history = makeHistory({ handoffs: [handoff("ho_1", "10:00:00", "10:06:00")] });
		const phases = groupTimeline(input(history, [said("10:00:00", "start"), said("10:05:00", "later")]));
		expect(shape(phases)).toEqual([
			["g-start", ["phase plan-execution started"]],
			["t-ho_1", ["header", "request ho_1", "start", "later", "handback ho_1"]],
		]);
	});

	it("an entry after a handback at the handback's time is outside the turn", () => {
		const history = makeHistory({ handoffs: [handoff("ho_1", "10:00:00", "10:06:00")] });
		const phases = groupTimeline(input(history, [said("10:06:00", "trailing")]));
		expect(shape(phases).slice(1)).toEqual([
			["t-ho_1", ["header", "request ho_1", "handback ho_1"]],
			["g-ho_1-wfp_a", ["trailing"]],
		]);
	});

	it("an open turn owns everything after its handoff", () => {
		const history = makeHistory({ handoffs: [handoff("ho_1", "10:00:00", null, { status: "accepted" })] });
		const [, turn, ...rest] = items(groupTimeline(input(history, [said("10:05:00", "a"), said("12:00:00", "b")])));
		expect(rest).toEqual([]);
		expect(texts(turn!).slice(1)).toEqual(["request ho_1", "a", "b"]);
		expect(turn!.endedAt).toBeNull();
	});

	it.each(["failed", "declined"])("a turn without a handback stops before its end time (%s)", (status) => {
		const history = makeHistory({
			handoffs: [handoff("ho_1", "10:00:00", null, { status, resolvedAt: at("10:10:00") })],
		});
		const phases = groupTimeline(input(history, [said("10:05:00", "in"), said("10:10:00", "out")]));
		expect(shape(phases).slice(1)).toEqual([
			["t-ho_1", ["header", "request ho_1", "in"]],
			["g-ho_1-wfp_a", ["out"]],
		]);
		expect(items(phases)[1]!.endedAt).toBe(at("10:10:00"));
	});

	it("a turn that ended at its own start still holds its request", () => {
		const history = makeHistory({
			handoffs: [handoff("ho_1", "10:00:00", null, { status: "failed", resolvedAt: at("10:00:00") })],
		});
		const phases = groupTimeline(input(history, [said("10:00:00", "out")]));
		expect(shape(phases).slice(1)).toEqual([
			["t-ho_1", ["header", "request ho_1"]],
			["g-ho_1-wfp_a", ["out"]],
		]);
	});

	it("an unresolved handoff ends with its phase run", () => {
		const history = makeHistory({
			phaseRuns: [phase("wfp_a", "plan-execution", "10:00:00", "10:10:00", "escalated")],
			handoffs: [handoff("ho_1", "10:00:00", null)],
		});
		const phases = groupTimeline(input(history, [said("10:05:00", "in"), said("10:15:00", "out")]));
		const turn = items(phases)[1]!;
		expect(texts(turn).slice(1)).toEqual(["request ho_1", "in"]);
		expect(turn.endedAt).toBe(at("10:10:00"));
	});

	it.each(["done", "canceled"] as const)("an unresolved handoff ends when the workflow is %s", (status) => {
		const history = makeHistory({
			workflow: { createdAt: at("10:00:00"), updatedAt: at("10:10:00"), status, haltReason: null },
			handoffs: [handoff("ho_1", "10:00:00", null)],
		});
		const turn = items(groupTimeline(input(history, [said("10:05:00", "in"), said("10:15:00", "out")])))[1]!;
		expect(texts(turn).slice(1)).toEqual(["request ho_1", "in"]);
		expect(turn.endedAt).toBe(at("10:10:00"));
	});

	it("overlapping turns: the later one owns the shared entries", () => {
		const history = makeHistory({
			handoffs: [handoff("ho_1", "10:00:00", "10:05:00"), handoff("ho_2", "10:03:00", "10:08:00")],
		});
		const x = input(history, [said("10:01:00", "first"), said("10:04:00", "shared")]);
		const phases = groupTimeline(x);
		expect(shape(phases).slice(1)).toEqual([
			["t-ho_1", ["header", "request ho_1", "first"]],
			["t-ho_2", ["header", "request ho_2", "shared", "handback ho_1", "handback ho_2"]],
		]);
		expect(flat(phases)).toEqual(x.entries);
	});

	it("a turn inside an open one ends it, and what follows is between turns", () => {
		const history = makeHistory({
			handoffs: [handoff("ho_1", "10:00:00", null), handoff("ho_2", "10:03:00", "10:05:00")],
		});
		const phases = groupTimeline(input(history, [said("10:08:00", "tail")]));
		expect(shape(phases).slice(1)).toEqual([
			["t-ho_1", ["header", "request ho_1"]],
			["t-ho_2", ["header", "request ho_2", "handback ho_2"]],
			["g-ho_2-wfp_a", ["tail"]],
		]);
	});

	it("a gap that crosses a phase start becomes one item in each phase", () => {
		const phases = groupTimeline(busyRun());
		expect(phases.map((p) => p.name)).toEqual(["plan-writing", "plan-execution"]);
		expect(shape([phases[0]!]).at(-1)).toEqual([
			"g-ho_1-wfp_a",
			["after handback", "verdict: approve", "phase plan-writing ended: done"],
		]);
		expect(shape([phases[1]!])[0]).toEqual([
			"g-ho_1-wfp_b",
			["phase plan-execution started", "workflow paused"],
		]);
	});

	it("entries before the first phase start go to the first phase", () => {
		const phases = groupTimeline(busyRun());
		expect(shape([phases[0]!])[0]).toEqual([
			"g-start",
			["before", expect.stringContaining("kickoff"), "phase plan-writing started"],
		]);
		expect(phases[0]).toMatchObject({ startedAt: at("10:00:00"), endedAt: at("10:20:00"), outcome: "done" });
	});

	it("a turn is listed in its handoff's phase run, and by position when it has none", () => {
		const history = makeHistory({
			phaseRuns: [
				phase("wfp_a", "plan-writing", "10:00:00", "10:20:00", "done"),
				phase("wfp_b", "plan-execution", "10:20:00", null),
			],
			handoffs: [handoff("ho_1", "10:30:00", "10:31:00", { phaseRunId: null })],
		});
		const phases = groupTimeline(input(history));
		expect(phases[1]!.items.map((i) => i.id)).toContain("t-ho_1");
	});

	it("a run with no phase has one null phase holding one ai-whisper item", () => {
		const x = input(null, [said("10:00:00", "a"), said("10:01:00", "b")]);
		const phases = groupTimeline(x);
		expect(phases).toEqual([
			{
				name: null,
				startedAt: null,
				endedAt: null,
				outcome: null,
				items: [expect.objectContaining({ id: "g-start", agent: "ai-whisper", entries: x.entries })],
			},
		]);
	});

	it("an empty gap produces no item", () => {
		const history = makeHistory({
			handoffs: [handoff("ho_1", "10:00:00", "10:05:00"), handoff("ho_2", "10:05:00", null)],
		});
		expect(items(groupTimeline(input(history))).map((i) => i.id)).toEqual(["g-start", "t-ho_1", "t-ho_2"]);
		expect(groupTimeline(input(null))[0]!.items).toEqual([]);
	});

	it("summary is the agent's last message cut to 300, never a handback, null when none", () => {
		const history = makeHistory({
			handoffs: [handoff("ho_1", "10:00:00", "10:05:00"), handoff("ho_2", "10:10:00", "10:15:00")],
		});
		const long = "x".repeat(400);
		const phases = groupTimeline(
			input(history, [
				said("10:01:00", "early"),
				said("10:02:00", long),
				said("10:03:00", "the other agent", "codex"),
				{ at: at("10:04:00"), actor: "claude", kind: "tool", text: "Run Read(spec)" },
			]),
		);
		const [, first, second] = items(phases);
		expect(first!.summary).toBe("x".repeat(300));
		expect(second!.summary).toBeNull();
	});

	it("turn fields: role, round, startedAt, endedAt; ai-whisper items have null role, round and summary", () => {
		const phases = groupTimeline(busyRun());
		const byId = new Map(items(phases).map((i) => [i.id, i]));
		expect(byId.get("t-ho_1")).toMatchObject({
			agent: "claude",
			role: "implementer",
			round: 1,
			startedAt: at("10:00:00"),
			endedAt: at("10:10:00"),
		});
		expect(byId.get("t-ho_2")).toMatchObject({
			agent: "codex",
			role: "reviewer",
			round: 2,
			startedAt: at("10:30:00"),
			endedAt: null,
			summary: "three",
		});
		expect(byId.get("g-start")).toMatchObject({
			agent: "ai-whisper",
			role: null,
			round: null,
			summary: null,
			startedAt: at("09:58:00"),
			endedAt: at("10:00:00"),
		});
	});

	it("ids are the same after entries are appended", () => {
		const first = handoff("ho_1", "10:00:00", "10:05:00");
		const before = items(groupTimeline(input(makeHistory({ handoffs: [first] }), [said("10:06:00", "a")])));
		const after = items(
			groupTimeline(
				input(makeHistory({ handoffs: [first, handoff("ho_2", "10:10:00", null)] }), [
					said("10:06:00", "a"),
					said("10:07:00", "b"),
				]),
			),
		);
		expect(before.map((i) => i.id)).toEqual(["g-start", "t-ho_1", "g-ho_1-wfp_a"]);
		expect(after.map((i) => i.id)).toEqual(["g-start", "t-ho_1", "g-ho_1-wfp_a", "t-ho_2"]);
	});
});

describe("the item before the first turn", () => {
	it("keeps one id from before the workflow exists to after its first phase starts", () => {
		const record = makeRecord();
		const stages: Array<WorkflowHistory | null> = [null, makeHistory({ phaseRuns: [] }), makeHistory()];
		const ids = stages.map((history) => {
			const entries = readRunTimeline(RUN_ID, record, {
				history,
				events: [{ at: at("10:00:00"), type: "host_started" }],
				transcripts: [],
			});
			return items(groupTimeline({ entries, history, record })).map((i) => i.id);
		});
		expect(ids).toEqual([["g-start"], ["g-start"], ["g-start"]]);
	});

	it("names its part in a later phase after that phase", () => {
		const history = makeHistory({
			phaseRuns: [
				phase("wfp_a", "plan-writing", "10:00:00", "10:20:00", "done"),
				phase("wfp_b", "plan-execution", "10:20:00", null),
			],
		});
		expect(items(groupTimeline(input(history))).map((i) => i.id)).toEqual(["g-start", "g-start-wfp_b"]);
	});
});

describe("reading transcripts file by file", () => {
	it("a run whose original transcripts are gone reads the copies", () => {
		const home = path.join(root, "home");
		const record = makeRecord({ worktree: "/work/topic" });
		appendRunEvent(RUN_ID, { at: at("10:00:00"), type: "host_started" });
		appendRunEvent(RUN_ID, { at: at("11:00:00"), type: "host_exited" });
		const dir = path.join(home, ".claude", "projects", claudeProjectFolder(record.worktree));
		mkdirSync(dir, { recursive: true });
		for (const name of ["b", "a"]) {
			writeFileSync(
				path.join(dir, `${name}.jsonl`),
				`${JSON.stringify({
					type: "assistant",
					cwd: record.worktree,
					timestamp: at("10:30:00"),
					message: { content: [{ type: "text", text: name }] },
				})}\n`,
			);
		}
		// The sessions were written while the host ran, whenever this test runs.
		const written = new Date(at("10:30:00"));
		for (const name of ["a", "b"]) utimesSync(path.join(dir, `${name}.jsonl`), written, written);
		copyTranscripts({ runId: RUN_ID, home, record });
		rmSync(home, { recursive: true, force: true });

		const files = createActivityLookup({ home }).files(RUN_ID, record, "claude");
		expect(files.map((f) => f.name)).toEqual(["claude-a.jsonl", "claude-b.jsonl"]);
		const entries = readTranscriptEntries(files, "claude", runIntervals(RUN_ID, record));
		expect(entries.map((e) => e.text)).toEqual(["a", "b"]);
		expect(entries).toEqual(readCopiedTranscripts(RUN_ID, record).entries);
	});
});
