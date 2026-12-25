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
	hostIntervals,
	readCopiedTranscripts,
	readTranscriptEntries,
} from "../packages/cli/src/auto-run/transcripts.ts";
import {
	appendRunEvent,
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
	/** One open host interval that began before the fixtures' sessions were created (10:02). */
	const intervals = [{ startMs: Date.parse("2026-11-29T10:00:00.000Z") }];
	const iso = (ms: number) => new Date(ms).toISOString();
	/** A claude session whose first line is written at `createdMs`. */
	const claudeSession = (createdMs: number, text = "hello") =>
		`${[
			{ type: "user", timestamp: iso(createdMs), cwd: "/work/topic", message: { role: "user", content: "go" } },
			{
				type: "assistant",
				timestamp: iso(createdMs + 1000),
				cwd: "/work/topic",
				message: { role: "assistant", content: [{ type: "text", text }] },
			},
		]
			.map((line) => JSON.stringify(line))
			.join("\n")}\n`;
	/** A codex rollout whose session_meta says it started at `createdMs`. */
	const codexRollout = (createdMs: number, text = "hello", meta: Record<string, unknown> = {}) =>
		`${[
			{
				timestamp: iso(createdMs + 5),
				type: "session_meta",
				payload: { id: "s", timestamp: iso(createdMs), cwd: "/work/topic", source: "cli", ...meta },
			},
			{
				timestamp: iso(createdMs + 1000),
				type: "response_item",
				payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
			},
		]
			.map((line) => JSON.stringify(line))
			.join("\n")}\n`;

	it("findTranscriptFiles matches by cwd and time and ignores other projects", () => {
		const match = put(".claude/projects/-work-topic/a.jsonl", claudeFile, NOW);
		put(".claude/projects/-work-topic/old.jsonl", claudeFile, NOW - 3_600_000);
		put(".claude/projects/-other/b.jsonl", claudeFile.replaceAll("/work/topic", "/work/other"), NOW);
		const codexMatch = put(".codex/sessions/2026/11/29/rollout-1.jsonl", codexFile, NOW);
		put(".codex/sessions/2026/11/29/rollout-2.jsonl", codexFile.replace("/work/topic", "/work/other"), NOW);
		put(".codex/sessions/2026/11/29/notes.jsonl", codexFile, NOW);
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", intervals })).toEqual([match]);
		expect(findTranscriptFiles({ home, agent: "codex", cwd: "/work/topic", intervals })).toEqual([codexMatch]);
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
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", intervals })).toEqual([match]);
	});

	it("falls back to every claude project folder when the worktree's folder does not exist", () => {
		const elsewhere = put(".claude/projects/-renamed-folder/b.jsonl", claudeFile, NOW);
		put(".claude/projects/-other/c.jsonl", claudeFile.replaceAll("/work/topic", "/work/other"), NOW);
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", intervals })).toEqual([
			elsewhere,
		]);
	});

	it("decides a file's cwd from its first 64 KB only", () => {
		const padding = `${JSON.stringify({ type: "summary", summary: "x".repeat(70 * 1024) })}\n`;
		put(".claude/projects/-work-topic/late.jsonl", padding + claudeFile, NOW);
		const early = put(".claude/projects/-work-topic/early.jsonl", claudeFile + padding, NOW);
		put(".codex/sessions/2026/11/29/rollout-late.jsonl", padding + codexFile, NOW);
		const codexEarly = put(".codex/sessions/2026/11/29/rollout-early.jsonl", codexFile + padding, NOW);
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", intervals })).toEqual([early]);
		expect(findTranscriptFiles({ home, agent: "codex", cwd: "/work/topic", intervals })).toEqual([codexEarly]);
	});

	it("skips subagent transcripts", () => {
		const match = put(".claude/projects/-work-topic/a.jsonl", claudeFile, NOW);
		put(".claude/projects/-work-topic/a/subagents/agent-1.jsonl", claudeFile, NOW);
		put(".claude/projects/-other/s/subagents/agent-2.jsonl", claudeFile, NOW);
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", intervals })).toEqual([
			match,
		]);
		rmSync(path.join(home, ".claude/projects/-work-topic"), { recursive: true });
		expect(findTranscriptFiles({ home, agent: "claude", cwd: "/work/topic", intervals })).toEqual([]);
	});

	it("hostIntervals follows host start, exit and restart, and falls back to the run's creation", () => {
		const at = (m: number) => iso(NOW + m * 60_000);
		const ms = (m: number) => NOW + m * 60_000;
		expect(hostIntervals([], at(-10))).toEqual([{ startMs: ms(-10) }]);
		// No host event and the launch known dead: the run owns no interval.
		expect(hostIntervals([], at(-10), { lastActivityMs: ms(-5) })).toEqual([]);
		expect(
			hostIntervals(
				[
					{ at: at(0), type: "host_started" },
					{ at: at(5), type: "workflow_started" },
					{ at: at(10), type: "host_exited", exit: "agent_exited" },
					{ at: at(30), type: "restart" },
					{ at: at(30.1), type: "host_started" },
					{ at: at(40), type: "host_exited", exit: "done" },
					{ at: at(50), type: "restart" },
					{ at: at(50.1), type: "host_started" },
				],
				at(-1),
			),
		).toEqual([{ startMs: ms(0), endMs: ms(10) }, { startMs: ms(30), endMs: ms(40) }, { startMs: ms(50) }]);
		// A host that died without an exit event was last known alive at its last event; its sessions may
		// have been written until the restart. Events written by `auto-run restart`, `resume`, `park` and
		// `stop` are no sign of a live host.
		expect(
			hostIntervals(
				[
					{ at: at(0), type: "host_started" },
					{ at: at(3), type: "pair_bound", collabId: "c" },
					{ at: at(4), type: "limit_wait", agent: "claude" },
					{ at: at(12), type: "judgement_resume" },
					{ at: at(20), type: "limit_wait_abandoned" },
					{ at: at(20), type: "restart" },
					{ at: at(20.1), type: "host_started" },
					{ at: at(25), type: "host_exited", exit: "done" },
				],
				at(-1),
			),
		).toEqual([
			{ startMs: ms(0), endMs: ms(4), lastWriteMs: ms(20) },
			{ startMs: ms(20), endMs: ms(25) },
		]);
		// A restart with no host event since the last one closes nothing early.
		expect(
			hostIntervals(
				[
					{ at: at(20), type: "restart" },
					{ at: at(30), type: "restart" },
				],
				at(-1),
			),
		).toEqual([{ startMs: ms(20), endMs: ms(20), lastWriteMs: ms(30) }, { startMs: ms(30) }]);
		// A last host known to be dead ends at its last own event; its sessions may be written until its last activity.
		const open = [
			{ at: at(0), type: "host_started" as const },
			{ at: at(5), type: "workflow_started" as const },
			{ at: at(8), type: "parked" as const },
		];
		expect(hostIntervals(open, at(-1), { lastActivityMs: ms(30) })).toEqual([
			{ startMs: ms(0), endMs: ms(5), lastWriteMs: ms(30) },
		]);
		expect(hostIntervals(open, at(-1), { lastActivityMs: null })).toEqual([{ startMs: ms(0), endMs: ms(5) }]);
		expect(hostIntervals(open, at(-1))).toEqual([{ startMs: ms(0) }]);
	});

	describe("ownership by the host's run intervals", () => {
		const min = 60_000;
		const startedAt = NOW - 60 * min;
		const exitedAt = NOW - 40 * min;
		const restartAt = NOW - 20 * min;
		const record = makeRecord({ createdAt: iso(startedAt - min) });
		const copied = (agent: "claude" | "codex", run: RunRecord = record) =>
			copyTranscripts({ runId: run.runId, home, record: run })
				.find((r) => r.agent === agent)!
				.files.map((file) => path.basename(file))
				.sort();
		const claudeAt = (name: string, createdMs: number, mtimeMs: number) =>
			put(`.claude/projects/-work-topic/${name}.jsonl`, claudeSession(createdMs, name), mtimeMs);
		const codexAt = (name: string, createdMs: number, mtimeMs: number, meta: Record<string, unknown> = {}) =>
			put(`.codex/sessions/2026/11/29/rollout-${name}.jsonl`, codexRollout(createdMs, name, meta), mtimeMs);

		beforeEach(() => {
			appendRunEvent(record.runId, { at: iso(startedAt), type: "host_started" });
			appendRunEvent(record.runId, { at: iso(exitedAt), type: "host_exited", exit: "agent_exited" });
		});

		it("keeps a session created while the host ran, with a late write within five minutes of the exit", () => {
			claudeAt("owned", startedAt + min, exitedAt + 4 * min);
			claudeAt("owned-touched-later", startedAt + 2 * min, exitedAt + 6 * min);
			codexAt("owned", startedAt + min, exitedAt + 4 * min);
			expect(copied("claude")).toEqual(["claude-owned.jsonl"]);
			expect(copied("codex")).toEqual(["codex-rollout-owned.jsonl"]);
		});

		it("excludes a new session created in the same worktree after the host exited", () => {
			claudeAt("after-exit", exitedAt + min, exitedAt + 2 * min);
			codexAt("after-exit", exitedAt + min, exitedAt + 2 * min);
			expect(copied("claude")).toEqual([]);
			expect(copied("codex")).toEqual([]);
		});

		it("excludes a session created during restart downtime and keeps one created by the restarted host", () => {
			appendRunEvent(record.runId, { at: iso(restartAt), type: "restart" });
			appendRunEvent(record.runId, { at: iso(restartAt + 1000), type: "host_started" });
			claudeAt("downtime", exitedAt + 10 * min, restartAt + 5 * min);
			claudeAt("restarted", restartAt + 2 * min, restartAt + 5 * min);
			codexAt("downtime", exitedAt + 10 * min, restartAt + 5 * min);
			codexAt("restarted", restartAt + 2 * min, restartAt + 5 * min);
			expect(copied("claude")).toEqual(["claude-restarted.jsonl"]);
			expect(copied("codex")).toEqual(["codex-rollout-restarted.jsonl"]);
		});

		it("after a host crash, keeps the dead host's sessions written until the restart and excludes one created in the downtime", () => {
			const crashed = makeRecord({ runId: "ar_20261129100211_dead01", createdAt: iso(startedAt - min) });
			appendRunEvent(crashed.runId, { at: iso(startedAt), type: "host_started" });
			appendRunEvent(crashed.runId, { at: iso(startedAt + 5 * min), type: "workflow_started" });
			// The host dies with no exit event; `auto-run restart` later abandons its wait and relaunches.
			appendRunEvent(crashed.runId, { at: iso(restartAt), type: "limit_wait_abandoned" });
			appendRunEvent(crashed.runId, { at: iso(restartAt), type: "restart" });
			appendRunEvent(crashed.runId, { at: iso(restartAt + 1000), type: "host_started" });
			claudeAt("dead-host", startedAt + min, restartAt - 3 * min);
			claudeAt("downtime", startedAt + 30 * min, restartAt - min);
			claudeAt("restarted", restartAt + 2 * min, restartAt + 5 * min);
			codexAt("dead-host", startedAt + min, restartAt - 3 * min);
			codexAt("downtime", startedAt + 30 * min, restartAt - min);
			expect(copied("claude", crashed)).toEqual(["claude-dead-host.jsonl", "claude-restarted.jsonl"]);
			expect(copied("codex", crashed)).toEqual(["codex-rollout-dead-host.jsonl"]);
		});

		describe("a recorded host that died with no exit event and no restart", () => {
			const dead = makeRecord({
				runId: "ar_20261129100211_dead02",
				createdAt: iso(startedAt - min),
				host: { pid: 4242, startTime: "Mon Nov 30 09:00:00 2026" },
			});
			const lastMountWrite = startedAt + 25 * min;
			beforeEach(() => {
				appendRunEvent(dead.runId, { at: iso(startedAt), type: "host_started" });
				appendRunEvent(dead.runId, { at: iso(startedAt + 5 * min), type: "workflow_started" });
				// The host's terminals last wrote to their mount logs before it died.
				for (const agent of ["claude", "codex"]) {
					const log = path.join(runDir(dead.runId), `mount-${agent}.log`);
					writeFileSync(log, "output\n");
					utimesSync(log, new Date(lastMountWrite), new Date(lastMountWrite));
				}
				claudeAt("dead-host", startedAt + min, lastMountWrite);
				claudeAt("later", startedAt + 40 * min, startedAt + 45 * min);
				codexAt("dead-host", startedAt + min, lastMountWrite);
				codexAt("later", startedAt + 40 * min, startedAt + 45 * min);
			});
			const copiedWith = (alive: boolean, agent: "claude" | "codex") =>
				copyTranscripts({ runId: dead.runId, home, record: dead, isHostAlive: () => alive })
					.find((r) => r.agent === agent)!
					.files.map((file) => path.basename(file))
					.sort();

			it("copies the dead host's sessions and not a later unrelated one", () => {
				expect(copiedWith(false, "claude")).toEqual(["claude-dead-host.jsonl"]);
				expect(copiedWith(false, "codex")).toEqual(["codex-rollout-dead-host.jsonl"]);
				// While the host is alive, the later session is still the run's own.
				expect(copiedWith(true, "claude")).toEqual(["claude-dead-host.jsonl", "claude-later.jsonl"]);
			});

			it("drops a cached copy of a later unrelated session", () => {
				copiedWith(true, "claude");
				const read = (alive: boolean) =>
					readCopiedTranscripts(dead.runId, dead, { isHostAlive: () => alive })
						.entries.filter((e) => e.actor === "claude")
						.map((e) => e.text)
						.sort();
				expect(read(true)).toEqual(["dead-host", "later"]);
				expect(read(false)).toEqual(["dead-host"]);
			});
		});

		describe("a restart whose new host never recorded itself", () => {
			const relaunched = (runId: string, restartMs: number): RunRecord => {
				const run = makeRecord({ runId, createdAt: iso(startedAt - min), host: null });
				appendRunEvent(runId, { at: iso(startedAt), type: "host_started" });
				appendRunEvent(runId, { at: iso(startedAt + 5 * min), type: "workflow_started" });
				appendRunEvent(runId, { at: iso(restartMs), type: "restart" });
				return run;
			};

			it("past the launch grace, ends the interval at the restart and excludes a later session", () => {
				const run = relaunched("ar_20261129100211_dead03", restartAt);
				claudeAt("dead-host", startedAt + min, restartAt - 3 * min);
				claudeAt("later", restartAt + 10 * min, restartAt + 12 * min);
				expect(copied("claude", run)).toEqual(["claude-dead-host.jsonl"]);
				writeFileSync(
					path.join(runDir(run.runId), "transcripts", "claude-later.jsonl"),
					claudeSession(restartAt + 10 * min, "later"),
				);
				const texts = readCopiedTranscripts(run.runId, run).entries.map((e) => e.text);
				expect(texts).toEqual(["dead-host"]);
			});

			it("within the launch grace, keeps the interval open", () => {
				const restartMs = Date.now() - 10_000;
				const run = relaunched("ar_20261129100211_dead04", restartMs);
				claudeAt("new-host", restartMs + 5_000, Date.now());
				expect(copied("claude", run)).toEqual(["claude-new-host.jsonl"]);
			});
		});

		describe("an initial launch with no host event and no restart", () => {
			const launched = (runId: string, createdMs: number): RunRecord =>
				makeRecord({ runId, createdAt: iso(createdMs), host: null });

			it("past the launch grace, owns no interval: a later session is neither copied nor read from the cache", () => {
				const run = launched("ar_20261129100211_dead05", startedAt);
				claudeAt("unrelated", startedAt + 10 * min, startedAt + 12 * min);
				codexAt("unrelated", startedAt + 10 * min, startedAt + 12 * min);
				expect(copied("claude", run)).toEqual([]);
				expect(copied("codex", run)).toEqual([]);
				writeFileSync(
					path.join(runDir(run.runId), "transcripts", "claude-unrelated.jsonl"),
					claudeSession(startedAt + 10 * min, "unrelated"),
				);
				expect(readCopiedTranscripts(run.runId, run).entries).toEqual([]);
			});

			it("within the launch grace, keeps the interval open from the run's creation", () => {
				const createdMs = Date.now() - 10_000;
				const run = launched("ar_20261129100211_dead06", createdMs);
				claudeAt("new-host", createdMs + 5_000, Date.now());
				expect(copied("claude", run)).toEqual(["claude-new-host.jsonl"]);
				const texts = readCopiedTranscripts(run.runId, run).entries.map((e) => e.text);
				expect(texts).toEqual(["new-host"]);
			});
		});

		it("excludes codex subagent rollouts", () => {
			const spawn = { subagent: { thread_spawn: { parent_thread_id: "p", depth: 1, agent_nickname: "n" } } };
			codexAt("main", startedAt + min, startedAt + 5 * min);
			codexAt("child", startedAt + 2 * min, startedAt + 5 * min, {
				source: spawn,
				thread_source: "subagent",
				parent_thread_id: "p",
			});
			codexAt("review", startedAt + 3 * min, startedAt + 5 * min, { source: { subagent: "review" } });
			codexAt("parent-only", startedAt + 3 * min, startedAt + 5 * min, { parent_thread_id: "p" });
			codexAt("thread-source-only", startedAt + 3 * min, startedAt + 5 * min, { thread_source: "subagent" });
			// Unknown shapes are a main session.
			codexAt("odd-source", startedAt + 4 * min, startedAt + 5 * min, { source: { something: "new" } });
			expect(copied("codex")).toEqual(["codex-rollout-main.jsonl", "codex-rollout-odd-source.jsonl"]);
		});

		it("falls back to the file's birth time when a session states no creation time", () => {
			const lines = claudeSession(startedAt + min)
				.split("\n")
				.map((line) => (line ? JSON.stringify({ ...JSON.parse(line), timestamp: undefined }) : line))
				.join("\n");
			// The file is born now, long after the host exited.
			put(".claude/projects/-work-topic/untimed.jsonl", lines, exitedAt + min);
			expect(copied("claude")).toEqual([]);
		});

		it("readCopiedTranscripts drops copies that are not the run's own sessions", () => {
			claudeAt("owned", startedAt + min, exitedAt);
			codexAt("owned", startedAt + min, exitedAt);
			copyTranscripts({ runId: record.runId, home, record });
			const dir = path.join(runDir(record.runId), "transcripts");
			// Copies made before ownership was checked this way stay in the folder.
			writeFileSync(path.join(dir, "claude-stray.jsonl"), claudeSession(exitedAt + min, "stray"));
			writeFileSync(path.join(dir, "codex-rollout-stray.jsonl"), codexRollout(exitedAt + min, "stray"));
			writeFileSync(
				path.join(dir, "codex-rollout-child.jsonl"),
				codexRollout(startedAt + min, "child", { source: { subagent: "review" } }),
			);
			const texts = readCopiedTranscripts(record.runId, record).entries.map((e) => `${e.actor}:${e.text}`);
			expect(texts.sort()).toEqual(["claude:owned", "codex:owned"]);
		});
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
		const record = makeRecord({ createdAt: "2026-11-29T10:00:00.000Z" });
		appendRunEvent(record.runId, { at: record.createdAt, type: "host_started" });
		const src = put(".claude/projects/-work-topic/a.jsonl", claudeFile, Date.now());
		const first = copyTranscripts({ runId: record.runId, home, record });
		const dest = path.join(runDir(record.runId), "transcripts", "claude-a.jsonl");
		expect(first.find((r) => r.agent === "claude")?.files).toEqual([dest]);
		writeFileSync(src, claudeFile + "\n");
		copyTranscripts({ runId: record.runId, home, record });
		expect(readFileSync(dest, "utf8")).toBe(claudeFile + "\n");
	});

	it("readCopiedTranscripts reports an agent with no files as unavailable", () => {
		const record = makeRecord({ createdAt: "2026-11-29T10:00:00.000Z" });
		appendRunEvent(record.runId, { at: record.createdAt, type: "host_started" });
		put(".claude/projects/-work-topic/a.jsonl", claudeFile, Date.now());
		copyTranscripts({ runId: record.runId, home, record });
		const { entries, unavailable } = readCopiedTranscripts(record.runId, record);
		expect(unavailable).toEqual(["codex"]);
		expect(entries.length).toBe(5);
		expect(entries.every((e) => e.actor === "claude")).toBe(true);
	});

	it("readTranscriptEntries reports a file it cannot read, and not one that is gone", () => {
		const readable = put(".claude/projects/-work-topic/a.jsonl", claudeFile, Date.now());
		const inTheWay = path.join(home, "directory.jsonl");
		mkdirSync(inTheWay);
		const files = [path.join(home, "gone.jsonl"), inTheWay, readable].map((file) => ({
			name: path.basename(file),
			path: file,
		}));
		const read = (from: typeof files) => {
			let unreadable = 0;
			const entries = readTranscriptEntries(from, "claude", [{ startMs: 0 }], () => unreadable++);
			return [entries.length, unreadable];
		};
		expect(read(files)).toEqual([5, 1]);
		expect(read([files[0]!, files[2]!])).toEqual([5, 0]);
	});

	it("readCopiedTranscripts reports every agent unavailable when nothing was copied", () => {
		expect(readCopiedTranscripts("ar_20261129100211_00", makeRecord()).unavailable).toEqual(["claude", "codex"]);
	});
});
