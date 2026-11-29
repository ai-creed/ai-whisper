import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	claudeProjectFolder,
	copyTranscripts,
	findTranscriptFiles,
	parseClaudeTranscript,
	parseCodexRollout,
	readCopiedTranscripts,
	transcriptWindowEnd,
} from "../packages/cli/src/auto-run/transcripts.ts";
import {
	appendRunEvent,
	readRunEvents,
	runDir,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";

const FIXTURES = path.join(import.meta.dirname, "fixtures", "auto-run");
const claudeLines = () => readFileSync(path.join(FIXTURES, "claude-session.jsonl"), "utf8").split("\n");
const codexLines = () => readFileSync(path.join(FIXTURES, "codex-rollout.jsonl"), "utf8").split("\n");

function makeRecord(overrides: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: "ar_20261129100211_a1b2c3",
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
		createdAt: "2026-11-29T10:02:11.000Z",
		host: null,
		collabId: null,
		workflowId: null,
		...overrides,
	};
}

describe("transcript parsing", () => {
	it("parses claude messages and tool calls in order", () => {
		const entries = parseClaudeTranscript(claudeLines(), "claude");
		expect(entries.map((e) => [e.at, e.actor, e.kind, e.text])).toEqual([
			["2026-11-29T10:02:20.000Z", "claude", "message", "I will start with the widget tests.\nThen the code."],
			["2026-11-29T10:02:20.000Z", "claude", "tool", "Run Bash(pnpm test --filter widget)"],
			["2026-11-29T10:02:50.000Z", "claude", "tool", expect.stringMatching(/^Run Write\(/)],
			["2026-11-29T10:03:00.000Z", "claude", "tool", "Run Edit(/work/topic/src/widget.ts)"],
			["2026-11-29T10:03:00.000Z", "claude", "message", "Done."],
		]);
	});

	it("skips thinking, user, sidechain and unknown lines", () => {
		const text = parseClaudeTranscript(claudeLines(), "claude").map((e) => e.text).join("\n");
		expect(text).not.toContain("Secret pondering");
		expect(text).not.toContain("Please add the widget");
		expect(text).not.toContain("3 passed");
		expect(text).not.toContain("Sidechain");
		const lines = [
			JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "no timestamp" }] } }),
			JSON.stringify({ type: "summary", timestamp: "2026-11-29T10:00:00.000Z" }),
		];
		expect(parseClaudeTranscript(lines, "claude")).toEqual([]);
		const codex = parseCodexRollout(codexLines(), "codex").map((e) => e.text).join("\n");
		expect(codex).not.toContain("hidden");
		expect(codex).not.toContain("user text");
		expect(codex).not.toContain("ok");
	});

	it("parses codex messages, custom tool calls and function calls", () => {
		const entries = parseCodexRollout(codexLines(), "codex");
		expect(entries.map((e) => [e.at, e.actor, e.kind])).toEqual([
			["2026-11-29T10:02:10.000Z", "codex", "message"],
			["2026-11-29T10:02:15.000Z", "codex", "tool"],
			["2026-11-29T10:02:20.000Z", "codex", "tool"],
		]);
		expect(entries[0]?.text).toBe("Reading the spec.\nThen patching.");
		expect(entries[1]?.text).toBe("Run shell(bash -lc pnpm test)");
		expect(entries[2]?.text).toMatch(/^Run apply_patch\(\*\*\* Begin Patch \*\*\* Add File: widget\.ts/);
	});

	it("falls back to the raw string when function_call arguments are not JSON", () => {
		const line = JSON.stringify({
			timestamp: "2026-11-29T10:00:00.000Z",
			type: "response_item",
			payload: { type: "function_call", name: "shell", arguments: "not { json" },
		});
		expect(parseCodexRollout([line], "codex")[0]?.text).toBe("Run shell(not { json)");
	});

	it("shortens long arguments to 120 characters", () => {
		const entry = parseClaudeTranscript(claudeLines(), "claude").find((e) => e.text.startsWith("Run Write("));
		const args = entry!.text.slice("Run Write(".length, -1);
		expect(args).toHaveLength(120);
		expect(args.endsWith("…")).toBe(true);
	});

	it("shows only the command for a Bash-style call", () => {
		const entries = parseClaudeTranscript(claudeLines(), "claude");
		expect(entries[1]?.text).toBe("Run Bash(pnpm test --filter widget)");
		expect(entries[3]?.text).toBe("Run Edit(/work/topic/src/widget.ts)");
	});
});

describe("transcript files", () => {
	let home: string;
	let stateRoot: string;
	let originalEnv: string | undefined;

	beforeEach(() => {
		home = mkdtempSync(path.join(os.tmpdir(), "auto-run-home-"));
		stateRoot = mkdtempSync(path.join(os.tmpdir(), "auto-run-state-"));
		originalEnv = process.env.AI_WHISPER_STATE_ROOT;
		process.env.AI_WHISPER_STATE_ROOT = stateRoot;
	});
	afterEach(() => {
		if (originalEnv !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		else delete process.env.AI_WHISPER_STATE_ROOT;
		rmSync(home, { recursive: true, force: true });
		rmSync(stateRoot, { recursive: true, force: true });
	});

	function put(rel: string, content: string, mtimeMs?: number): string {
		const file = path.join(home, rel);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, content);
		if (mtimeMs !== undefined) utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
		return file;
	}
	const claudeFile = readFileSync(path.join(FIXTURES, "claude-session.jsonl"), "utf8");
	const codexFile = readFileSync(path.join(FIXTURES, "codex-rollout.jsonl"), "utf8");
	const NOW = Date.parse("2026-11-29T10:05:00.000Z");

	it("findTranscriptFiles matches by cwd and time and ignores other projects", () => {
		const match = put(".claude/projects/-work-topic/a.jsonl", claudeFile, NOW);
		put(".claude/projects/-work-topic/old.jsonl", claudeFile, NOW - 3_600_000);
		put(".claude/projects/-other/b.jsonl", claudeFile.replaceAll("/work/topic", "/work/other"), NOW);
		const codexMatch = put(".codex/sessions/2026/11/29/rollout-1.jsonl", codexFile, NOW);
		put(".codex/sessions/2026/11/29/rollout-2.jsonl", codexFile.replace("/work/topic", "/work/other"), NOW);
		put(".codex/sessions/2026/11/29/notes.jsonl", codexFile, NOW);
		const sinceMs = NOW - 60_000;
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", sinceMs })).toEqual([match]);
		expect(findTranscriptFiles({ home, agent: "codex", cwd: "/work/topic", sinceMs })).toEqual([codexMatch]);
	});

	it("claudeProjectFolder encodes a path the way Claude Code names its project folders", () => {
		expect(claudeProjectFolder("/Users/me/Dev/repo")).toBe("-Users-me-Dev-repo");
		expect(claudeProjectFolder("/Users/me/Dev/repo/.worktrees/more-search")).toBe(
			"-Users-me-Dev-repo--worktrees-more-search",
		);
		expect(claudeProjectFolder("/private/tmp/x_y z")).toBe("-private-tmp-x-y-z");
	});

	it("looks only in the worktree's own claude project folder when it exists", () => {
		const match = put(".claude/projects/-work-topic/a.jsonl", claudeFile, NOW);
		// Another project's session that happens to name the same cwd is never opened.
		put(".claude/projects/-work-elsewhere/b.jsonl", claudeFile, NOW);
		const sinceMs = NOW - 60_000;
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", sinceMs })).toEqual([match]);
	});

	it("falls back to every claude project folder when the worktree's folder does not exist", () => {
		const elsewhere = put(".claude/projects/-renamed-folder/b.jsonl", claudeFile, NOW);
		put(".claude/projects/-other/c.jsonl", claudeFile.replaceAll("/work/topic", "/work/other"), NOW);
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", sinceMs: NOW - 60_000 })).toEqual([
			elsewhere,
		]);
	});

	it("decides a file's cwd from its first 64 KB only", () => {
		const padding = `${JSON.stringify({ type: "summary", summary: "x".repeat(70 * 1024) })}\n`;
		put(".claude/projects/-work-topic/late.jsonl", padding + claudeFile, NOW);
		const early = put(".claude/projects/-work-topic/early.jsonl", claudeFile + padding, NOW);
		put(".codex/sessions/2026/11/29/rollout-late.jsonl", padding + codexFile, NOW);
		const codexEarly = put(".codex/sessions/2026/11/29/rollout-early.jsonl", codexFile + padding, NOW);
		const sinceMs = NOW - 60_000;
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", sinceMs })).toEqual([early]);
		expect(findTranscriptFiles({ home, agent: "codex", cwd: "/work/topic", sinceMs })).toEqual([codexEarly]);
	});

	it("skips subagent transcripts", () => {
		const match = put(".claude/projects/-work-topic/a.jsonl", claudeFile, NOW);
		put(".claude/projects/-work-topic/a/subagents/agent-1.jsonl", claudeFile, NOW);
		put(".claude/projects/-other/s/subagents/agent-2.jsonl", claudeFile, NOW);
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", sinceMs: NOW - 60_000 })).toEqual([
			match,
		]);
		rmSync(path.join(home, ".claude/projects/-work-topic"), { recursive: true });
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", sinceMs: NOW - 60_000 })).toEqual([]);
	});

	it("ends the window five minutes after the host exited, and leaves it open while a host runs", () => {
		const record = makeRecord({ createdAt: new Date(NOW - 3600_000).toISOString() });
		const exitedAt = NOW - 30 * 60_000;
		put(".claude/projects/-work-topic/inside.jsonl", claudeFile, exitedAt + 4 * 60_000);
		put(".claude/projects/-work-topic/after.jsonl", claudeFile, exitedAt + 6 * 60_000);
		const copied = () =>
			copyTranscripts({ runId: record.runId, home, record })
				.find((r) => r.agent === "claude")!
				.files.map((file) => path.basename(file))
				.sort();
		const at = (ms: number) => new Date(ms).toISOString();
		appendRunEvent(record.runId, { at: at(NOW - 3500_000), type: "host_started" });
		expect(copied()).toEqual(["claude-after.jsonl", "claude-inside.jsonl"]);
		rmSync(path.join(runDir(record.runId), "transcripts"), { recursive: true });

		appendRunEvent(record.runId, { at: at(exitedAt), type: "host_exited", exit: "agent_exited" });
		expect(transcriptWindowEnd(readRunEvents(record.runId))).toBe(exitedAt + 5 * 60_000);
		expect(copied()).toEqual(["claude-inside.jsonl"]);
		rmSync(path.join(runDir(record.runId), "transcripts"), { recursive: true });

		// A restart launches a new host: the window is open again.
		appendRunEvent(record.runId, { at: at(NOW - 60_000), type: "restart" });
		expect(transcriptWindowEnd(readRunEvents(record.runId))).toBeUndefined();
		expect(copied()).toEqual(["claude-after.jsonl", "claude-inside.jsonl"]);
	});

	it("copyTranscripts survives a missing home directory", () => {
		const missing = path.join(home, "nope");
		const result = copyTranscripts({ runId: "ar_20261129100211_0f", home: missing, record: makeRecord() });
		expect(result).toEqual([
			{ agent: "claude", files: [] },
			{ agent: "codex", files: [] },
		]);
	});

	it("copyTranscripts copies matching files into the run directory and overwrites", () => {
		const record = makeRecord();
		const src = put(".claude/projects/-work-topic/a.jsonl", claudeFile, Date.now());
		const first = copyTranscripts({ runId: record.runId, home, record });
		const dest = path.join(runDir(record.runId), "transcripts", "claude-a.jsonl");
		expect(first.find((r) => r.agent === "claude")?.files).toEqual([dest]);
		writeFileSync(src, claudeFile + "\n");
		copyTranscripts({ runId: record.runId, home, record });
		expect(readFileSync(dest, "utf8")).toBe(claudeFile + "\n");
	});

	it("readCopiedTranscripts reports an agent with no files as unavailable", () => {
		const record = makeRecord();
		put(".claude/projects/-work-topic/a.jsonl", claudeFile, Date.now());
		copyTranscripts({ runId: record.runId, home, record });
		const { entries, unavailable } = readCopiedTranscripts(record.runId, record);
		expect(unavailable).toEqual(["codex"]);
		expect(entries.length).toBe(5);
		expect(entries.every((e) => e.actor === "claude")).toBe(true);
	});

	it("readCopiedTranscripts reports every agent unavailable when nothing was copied", () => {
		expect(readCopiedTranscripts("ar_20261129100211_00", makeRecord()).unavailable).toEqual(["claude", "codex"]);
	});
});
