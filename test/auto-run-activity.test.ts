import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createActivityLookup } from "../packages/cli/src/auto-run/activity.ts";
import {
	findTranscriptFiles,
	type TranscriptWalk,
} from "../packages/cli/src/auto-run/transcripts.ts";
import { appendRunEvent, runDir, type RunRecord } from "../packages/cli/src/auto-run/run-store.ts";

const MIB = 1024 * 1024;
const RUN_ID = "ar_20261129100000_a1b2c3";
const START = Date.parse("2026-11-29T10:00:00.000Z");
const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

const record: RunRecord = {
	runId: RUN_ID,
	name: "topic",
	repoRoot: "/repo",
	worktree: "/work/topic",
	branch: "auto-run/topic",
	baseCommit: "abc123",
	specPath: "docs/spec.md",
	specSha256: "deadbeef",
	implementer: "codex",
	reviewer: "claude",
	maxJudgementResumes: 3,
	setupCommand: null,
	createdAt: at(0),
	host: null,
	collabId: null,
	workflowId: null,
};

let home: string;
let stateRoot: string;
let originalEnv: string | undefined;

beforeEach(() => {
	home = mkdtempSync(path.join(os.tmpdir(), "act-home-"));
	stateRoot = mkdtempSync(path.join(os.tmpdir(), "act-state-"));
	originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	process.env.AI_WHISPER_STATE_ROOT = stateRoot;
	appendRunEvent(RUN_ID, { at: at(0), type: "host_started" });
});
afterEach(() => {
	if (originalEnv !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalEnv;
	else delete process.env.AI_WHISPER_STATE_ROOT;
	rmSync(home, { recursive: true, force: true });
	rmSync(stateRoot, { recursive: true, force: true });
});

function write(file: string, lines: unknown[], mtimeMinutes: number): string {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
	const mtime = new Date(START + mtimeMinutes * 60_000);
	utimesSync(file, mtime, mtime);
	return file;
}

const claudeUser = (minutes: number, content = "go") => ({
	type: "user",
	timestamp: at(minutes),
	cwd: "/work/topic",
	message: { role: "user", content },
});
const claudeSays = (minutes: number, text = "hello") => ({
	type: "assistant",
	timestamp: at(minutes),
	cwd: "/work/topic",
	message: { role: "assistant", content: [{ type: "text", text }] },
});
const claudePath = (name: string) => path.join(home, ".claude", "projects", "-work-topic", `${name}.jsonl`);
const claude = (name: string, lines: unknown[], mtimeMinutes = 30) =>
	write(claudePath(name), lines, mtimeMinutes);
const claudeSubagent = (session: string, lines: unknown[]) =>
	write(path.join(claudePath(session).slice(0, -".jsonl".length), "subagents", "agent-1.jsonl"), lines, 30);

const codexMeta = (created: number, meta: Record<string, unknown>) => ({
	timestamp: at(created),
	type: "session_meta",
	payload: { id: "main", timestamp: at(created), cwd: "/work/topic", source: "cli", ...meta },
});
const codexSays = (minutes: number) => ({
	timestamp: at(minutes),
	type: "response_item",
	payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] },
});
const codexPath = (name: string) => path.join(home, ".codex", "sessions", "2026", `rollout-${name}.jsonl`);
/** A rollout created at minute 1 with one assistant message at `spoke`. */
const codex = (name: string, spoke: number, meta: Record<string, unknown> = {}) =>
	write(codexPath(name), [codexMeta(1, meta), codexSays(spoke)], 30);
const child = (id: string, parent: string) => ({
	id,
	source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } },
	thread_source: "subagent",
	parent_thread_id: parent,
});

const lookup = () => createActivityLookup({ home });
const newest = (agent: "claude" | "codex") => lookup().newest(RUN_ID, record, agent);
const found = (minutes: number) => ({ at: at(minutes), known: true });
const EMPTY = { at: null, known: true };
const UNKNOWN = { at: null, known: false };

describe("newest activity", () => {
	it("newest is the time of the last entry in the original transcript", () => {
		claude("a", [claudeUser(1), claudeSays(2), claudeSays(5), claudeUser(9)]);
		codex("main", 4);
		expect(newest("claude")).toEqual(found(5));
		expect(newest("codex")).toEqual(found(4));
	});

	it("is known and empty when the agent has no transcript", () => {
		expect(newest("claude")).toEqual(EMPTY);
		expect(newest("codex")).toEqual(EMPTY);
	});

	it("a new subagent record counts as the holder's activity", () => {
		claude("a", [claudeUser(1), claudeSays(2)]);
		claudeSubagent("a", [claudeUser(3), claudeUser(7)]);
		codex("main", 2);
		codex("sub", 8, child("sub", "main"));
		expect(newest("claude")).toEqual(found(7));
		expect(newest("codex")).toEqual(found(8));
	});

	it("a codex child of another session in the same worktree is not counted", () => {
		codex("main", 2);
		codex("sub", 8, child("sub", "other"));
		codex("spawn-only", 9, {
			id: "spawn-only",
			source: { subagent: { thread_spawn: { parent_thread_id: "other", depth: 1 } } },
		});
		expect(newest("codex")).toEqual(found(2));
	});

	it("a codex child working in another directory is counted, and one of another session there is not", () => {
		codex("main", 2);
		codex("sub", 8, { ...child("sub", "main"), cwd: "/work/topic/packages/cli" });
		codex("grandchild", 9, { ...child("grandchild", "sub"), cwd: "/elsewhere" });
		codex("stranger", 12, { ...child("stranger", "other"), cwd: "/work/topic/packages/cli" });
		expect(newest("codex")).toEqual(found(9));
		expect(lookup().newestSubagent(RUN_ID, record, "codex")).toEqual(found(9));
	});

	it("a codex child whose parent is given only in source.subagent.thread_spawn is counted", () => {
		codex("main", 2);
		codex("sub", 8, { id: "sub", source: { subagent: { thread_spawn: { parent_thread_id: "main", depth: 1 } } } });
		expect(newest("codex")).toEqual(found(8));
	});

	it("a codex child with no parent id anywhere is not counted", () => {
		codex("main", 2);
		codex("thread-source", 8, { id: "x", thread_source: "subagent" });
		codex("review", 9, { id: "y", source: { subagent: "review" } });
		expect(newest("codex")).toEqual(found(2));
	});

	it("a codex child of an accepted child is counted", () => {
		codex("main", 2);
		// The grandchild's file sorts before its parent's, so one pass over the files would miss it.
		codex("a-grandchild", 9, child("grandchild", "sub"));
		codex("b-child", 5, child("sub", "main"));
		expect(newest("codex")).toEqual(found(9));
	});

	it("a tail with no entry is read again at 8 MiB", () => {
		claude("a", [claudeUser(1), claudeSays(2), claudeUser(9, "x".repeat(2 * MIB))]);
		expect(newest("claude")).toEqual(found(2));
	});

	it("keeps an entry whose line begins exactly where the first read begins", () => {
		const line = (value: unknown) => Buffer.byteLength(`${JSON.stringify(value)}\n`);
		// The last two records fill exactly 1 MiB.
		const filler = "x".repeat(MIB - line(claudeSays(2)) - line(claudeUser(3, "")));
		claude("a", [claudeSays(1, "older"), claudeSays(2), claudeUser(3, filler)]);
		expect(newest("claude")).toEqual(found(2));
	});

	it("activity is unknown when the newest entry lies beyond the read budget", () => {
		claude("a", [claudeUser(1), claudeSays(29), claudeUser(30, "x".repeat(9 * MIB))]);
		expect(newest("claude")).toEqual(UNKNOWN);
		claude("b", [claudeUser(1), claudeSays(3)]);
		expect(newest("claude")).toEqual(UNKNOWN);
	});

	it("a file read to its start with no entry is known and empty", () => {
		const filler = "x".repeat(MIB);
		claude("a", [claudeUser(1, filler), claudeUser(2, filler), claudeUser(3, filler)]);
		expect(newest("claude")).toEqual(EMPTY);
	});

	it("a subagent record longer than the first read is still found", () => {
		claude("a", [claudeUser(1), claudeSays(2)]);
		claudeSubagent("a", [claudeUser(3), claudeUser(7, "x".repeat(200 * 1024))]);
		expect(newest("claude")).toEqual(found(7));
		claudeSubagent("a", [claudeUser(3), claudeUser(8, "x".repeat(9 * MIB))]);
		expect(newest("claude")).toEqual(UNKNOWN);
	});

	it("another run's session in the same folder is not counted", () => {
		appendRunEvent(RUN_ID, { at: at(10), type: "host_exited", exit: "done" });
		claude("mine", [claudeUser(1), claudeSays(2)], 3);
		claude("later", [claudeUser(20), claudeSays(21)], 21);
		expect(newest("claude")).toEqual(found(2));
	});
});

describe("copies", () => {
	const copy = (name: string, lines: unknown[]) =>
		write(path.join(runDir(RUN_ID), "transcripts", name), lines, 30);

	it("falls back to the copies when no original is left", () => {
		copy("claude-a.jsonl", [claudeUser(1), claudeSays(4)]);
		// A copy of a session no host of this run created.
		copy("claude-stray.jsonl", [claudeUser(-20), claudeSays(25)]);
		copy("codex-rollout-main.jsonl", [codexMeta(1, {}), codexSays(3)]);
		codex("sub", 6, child("sub", "main"));
		expect(newest("claude")).toEqual(found(4));
		expect(newest("codex")).toEqual(found(6));
	});

	it("counts a session left only as a copy beside another session's original", () => {
		claude("a", [claudeUser(1), claudeSays(4)]);
		copy("claude-b.jsonl", [claudeUser(5), claudeSays(9)]);
		codex("main", 3);
		copy("codex-rollout-second.jsonl", [codexMeta(5, { id: "second" }), codexSays(7)]);
		expect(newest("claude")).toEqual(found(9));
		expect(newest("codex")).toEqual(found(7));
		codex("sub", 11, child("sub", "second"));
		expect(newest("codex")).toEqual(found(11));
	});

	it("prefers the original over its copy", () => {
		claude("a", [claudeUser(1), claudeSays(5)]);
		copy("claude-a.jsonl", [claudeUser(1), claudeSays(3)]);
		expect(newest("claude")).toEqual(found(5));
	});

	it("lists each session once, by name, from the original when there is one", () => {
		const original = claude("b", [claudeUser(1), claudeSays(2)]);
		const uncopied = claude("c", [claudeUser(1), claudeSays(2)]);
		claudeSubagent("b", [claudeUser(3)]);
		copy("claude-b.jsonl", [claudeUser(1), claudeSays(2)]);
		const onlyCopy = copy("claude-a.jsonl", [claudeUser(1), claudeSays(2)]);
		copy("codex-rollout-main.jsonl", [codexMeta(1, {}), codexSays(3)]);
		expect(lookup().files(RUN_ID, record, "claude")).toEqual([
			{ name: "claude-a.jsonl", path: onlyCopy },
			{ name: "claude-b.jsonl", path: original },
			{ name: "claude-c.jsonl", path: uncopied },
		]);
	});

	it("reads nothing into the run folder", () => {
		claude("a", [claudeUser(1), claudeSays(2)]);
		codex("main", 2);
		const activity = lookup();
		for (const agent of ["claude", "codex"] as const) {
			activity.newest(RUN_ID, record, agent);
			activity.files(RUN_ID, record, agent);
		}
		expect(existsSync(path.join(runDir(RUN_ID), "transcripts"))).toBe(false);
		expect(readdirSync(runDir(RUN_ID))).toEqual(["events.jsonl"]);
	});
});

describe("what exists but cannot be read", () => {
	const copyDir = () => path.join(runDir(RUN_ID), "transcripts");
	const subagentDir = () => path.join(claudePath("a").slice(0, -".jsonl".length), "subagents");
	const withMode = (file: string, mode: number, check: () => void) => {
		const { mode: before } = statSync(file);
		chmodSync(file, mode);
		try {
			check();
		} finally {
			chmodSync(file, before);
		}
	};
	const newestSubagent = (agent: "claude" | "codex") => lookup().newestSubagent(RUN_ID, record, agent);

	beforeEach(() => {
		claude("a", [claudeUser(1), claudeSays(2)]);
		claudeSubagent("a", [claudeUser(7)]);
		write(path.join(subagentDir(), "nested", "agent-2.jsonl"), [claudeUser(6)], 30);
		write(path.join(copyDir(), "claude-b.jsonl"), [claudeUser(1), claudeSays(3)], 30);
		codex("main", 2);
		codex("sub", 8, child("sub", "main"));
	});

	it("is known while everything can be read", () => {
		expect([newest("claude"), newestSubagent("claude")]).toEqual([found(7), found(7)]);
		expect([newest("codex"), newestSubagent("codex")]).toEqual([found(8), found(8)]);
	});

	it.each<[string, "claude" | "codex", () => string, number]>([
		["a session", "claude", () => claudePath("a"), 0],
		["the project folder", "claude", () => path.dirname(claudePath("a")), 0],
		["a project folder that can be listed only", "claude", () => path.dirname(claudePath("a")), 0o444],
		["the subagents folder", "claude", subagentDir, 0],
		["a folder inside it", "claude", () => path.join(subagentDir(), "nested"), 0],
		["a subagent's transcript", "claude", () => path.join(subagentDir(), "agent-1.jsonl"), 0],
		["the copies' folder", "claude", copyDir, 0],
		["a copy", "claude", () => path.join(copyDir(), "claude-b.jsonl"), 0],
		["a session", "codex", () => codexPath("main"), 0],
		["a folder of sessions", "codex", () => path.dirname(codexPath("main")), 0],
		["a subagent's rollout", "codex", () => codexPath("sub"), 0],
	])("%s of %s makes its activity unknown, never older", (_what, agent, target, mode) => {
		withMode(target(), mode, () => {
			expect([newest(agent), newestSubagent(agent)]).toEqual([UNKNOWN, UNKNOWN]);
		});
	});

	it("a rollout nobody can attribute counts only when it was written while the run was live", () => {
		const foreign = codex("foreign", 9, { cwd: "/work/other" });
		withMode(foreign, 0, () => expect(newest("codex")).toEqual(UNKNOWN));
		utimesSync(foreign, new Date(START - 60_000), new Date(START - 60_000));
		withMode(foreign, 0, () => expect(newest("codex")).toEqual(found(8)));
	});
});

describe("shared directory walk", () => {
	const search = (agent: "claude" | "codex") => ({
		home,
		agent,
		cwd: "/work/topic",
		intervals: [{ startMs: START }],
	});

	it("one directory walk serves every run of a lookup", () => {
		claude("a", [claudeUser(1), claudeSays(2)]);
		const activity = lookup();
		expect(activity.newest(RUN_ID, record, "claude")).toEqual(found(2));
		claude("b", [claudeUser(1), claudeSays(6)]);
		const otherRun = { ...record, runId: "ar_20261129100000_d4e5f6" };
		appendRunEvent(otherRun.runId, { at: at(0), type: "host_started" });
		expect(activity.newest(otherRun.runId, otherRun, "claude")).toEqual(found(2));
		expect(newest("claude")).toEqual(found(6));
	});

	it("keeps one walk per root, shared by sessions and children", () => {
		codex("main", 2);
		codex("sub", 3, child("sub", "main"));
		const walkCache = new Map<string, TranscriptWalk>();
		const input = { ...search("codex"), walkCache };
		expect(findTranscriptFiles(input)).toEqual([codexPath("main")]);
		expect(findTranscriptFiles({ ...input, kind: "child" })).toEqual([codexPath("sub")]);
		expect([...walkCache.keys()]).toEqual([path.join(home, ".codex", "sessions")]);
	});

	it("has no child sessions for claude", () => {
		claude("a", [claudeUser(1), claudeSays(2)]);
		expect(findTranscriptFiles({ ...search("claude"), kind: "child" })).toEqual([]);
	});
});
