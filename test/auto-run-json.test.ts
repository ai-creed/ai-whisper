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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAutoRunList, runAutoRunListJson } from "../packages/cli/src/commands/auto-run/list.ts";
import { runAutoRunPark } from "../packages/cli/src/commands/auto-run/park.ts";
import { runAutoRunShow } from "../packages/cli/src/commands/auto-run/show.ts";
import { formatAutoRunStartJson } from "../packages/cli/src/commands/auto-run/start.ts";
import { runAutoRunWait } from "../packages/cli/src/commands/auto-run/wait.ts";
import type { WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import {
	appendRunEvent,
	runDir,
	writeRunRecord,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import { AUTO_RUN_JSON_SCHEMA_VERSION } from "../packages/cli/src/auto-run/json-output.ts";
import {
	readRunDetail,
	readRunViews,
	type RunViewDeps,
} from "../packages/cli/src/auto-run/run-view.ts";
import type { StateReader, WorkflowFacts } from "../packages/cli/src/auto-run/state-reader.ts";
import { claudeProjectFolder } from "../packages/cli/src/auto-run/transcripts.ts";
import { writeWaiter } from "../packages/cli/src/auto-run/waiters.ts";
import { parseNoticeCapMs } from "../packages/cli/src/runtime/providers.ts";
import { viewDeps } from "./helpers/auto-run-view-deps.ts";

const T0 = Date.parse("2026-11-29T12:00:00.000Z");

function workflow(over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
	return {
		status: "running",
		haltReason: null,
		updatedAt: new Date(T0).toISOString(),
		phaseName: "implement",
		round: 2,
		latestPhaseRun: null,
		...over,
	};
}

function stubReader(read: (workflowId: string) => WorkflowSnapshot | null = () => null): StateReader {
	return {
		readCollabForWorkspace: () => null,
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: (workflowId) => read(workflowId),
	};
}

function runId(i: number): string {
	return `ar_${20261129120000 + i}_0a1`;
}

function record(i: number, name: string, over: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: runId(i),
		name,
		repoRoot: "/repo",
		worktree: `/repo/.worktrees/${name}`,
		branch: `feat/${name}`,
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: new Date(T0 - i * 3600_000).toISOString(),
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: `w-${name}`,
		...over,
	};
}

function seedEveryState(): RunViewDeps {
	const snapshots = new Map<string, WorkflowSnapshot>();
	const seed = (
		i: number,
		name: string,
		over: Partial<RunRecord> = {},
		snapshot: WorkflowSnapshot | null = workflow(),
	) => {
		writeRunRecord(record(i, name, over));
		if (snapshot) snapshots.set(`w-${name}`, snapshot);
	};
	const at = new Date(T0).toISOString();
	seed(1, "starting", { workflowId: null });
	seed(2, "running");
	seed(3, "limit_wait", {}, workflow({ status: "paused" }));
	appendRunEvent(runId(3), { at, type: "limit_wait" });
	seed(4, "parked", {}, workflow({ status: "halted", haltReason: "escalated" }));
	seed(
		5,
		"halted",
		{},
		workflow({
			status: "halted",
			haltReason: "max-rounds-reached (5/5)",
			phaseName: "code-review",
			round: 5,
		}),
	);
	seed(6, "pair_lost", { host: { pid: 999, startTime: "t0" } });
	seed(7, "stalled", {}, workflow({ updatedAt: new Date(T0 - 46 * 60_000).toISOString() }));
	seed(8, "setup_failed", { workflowId: null });
	appendRunEvent(runId(8), { at, type: "setup_failed", detail: "pnpm install exited 1" });
	seed(9, "done", {}, workflow({ status: "done" }));
	seed(10, "canceled", {}, workflow({ status: "canceled" }));
	const deps = viewDeps({
		reader: stubReader((id) => snapshots.get(id) ?? null),
		nowMs: T0,
		isHostAlive: (host) => host?.pid !== 999,
	});
	runAutoRunPark({ run: "parked", reason: "needs a human", origin: null, ...deps });
	return deps;
}

describe("auto-run views", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-json-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	it("list text is unchanged for a run in every state", () => {
		const deps = seedEveryState();
		expect(runAutoRunList(deps)).toBe(
			[
				"starting  sdd  starting  - r-  /repo/.worktrees/starting  1h",
				"running  sdd  running  implement r2  /repo/.worktrees/running  2h",
				"limit_wait  sdd  limit_wait  implement r2  /repo/.worktrees/limit_wait  3h",
				"parked  sdd  parked  implement r2  /repo/.worktrees/parked  4h — needs a human",
				"halted  sdd  halted  code-review r5  /repo/.worktrees/halted  5h",
				"pair_lost  sdd  pair_lost  implement r2  /repo/.worktrees/pair_lost  6h",
				"stalled  sdd  stalled  implement r2  /repo/.worktrees/stalled  7h",
				"setup_failed  sdd  setup_failed  - r-  /repo/.worktrees/setup_failed  8h",
				"done  sdd  done  implement r2  /repo/.worktrees/done  9h",
				"canceled  sdd  canceled  implement r2  /repo/.worktrees/canceled  10h",
			].join("\n"),
		);
	});

	it("gives state, phase, round and reason for every state, in text order", () => {
		const views = readRunViews(seedEveryState());
		expect(views.map((v) => [v.name, v.state, v.phase, v.round, v.reason])).toEqual([
			["starting", "starting", null, null, null],
			["running", "running", "implement", 2, null],
			["limit_wait", "limit_wait", "implement", 2, null],
			["parked", "parked", "implement", 2, "needs a human"],
			["halted", "halted", "code-review", 5, "max-rounds-reached (5/5)"],
			["pair_lost", "pair_lost", "implement", 2, "workflow is running"],
			["stalled", "stalled", "implement", 2, "no activity"],
			["setup_failed", "setup_failed", null, null, "pnpm install exited 1"],
			["done", "done", "implement", 2, null],
			["canceled", "canceled", "implement", 2, "run was canceled"],
		]);
	});

	it("reason is what wait prints", async () => {
		const deps = seedEveryState();
		const views = readRunViews(deps);
		for (const name of ["halted", "pair_lost", "stalled", "setup_failed", "canceled"]) {
			const view = views.find((v) => v.name === name)!;
			const { text } = await runAutoRunWait({
				run: name,
				reader: deps.reader,
				now: () => T0,
				sleep: () => {
					throw new Error("wait must not sleep");
				},
				isHostAlive: (host) => deps.isHostAlive(host),
				origin: null,
				pid: process.pid,
				startTime: "",
				isWaiterAlive: () => true,
			});
			expect(text.split("\n").filter((line) => line.startsWith("reason: ")), name).toEqual([
				`reason: ${view.reason}`,
			]);
		}
	});

	it("carries the record's fields and nothing else", () => {
		const view = readRunViews(seedEveryState()).find((v) => v.name === "running")!;
		expect(view).toEqual({
			id: runId(2),
			name: "running",
			type: "spec-driven-development",
			state: "running",
			phase: "implement",
			round: 2,
			reason: null,
			repoRoot: "/repo",
			worktree: "/repo/.worktrees/running",
			branch: "feat/running",
			baseCommit: "abc",
			createdAt: new Date(T0 - 2 * 3600_000).toISOString(),
			restarts: 0,
			judgementResumes: 0,
			operatorResumes: 0,
			maxJudgementResumes: 2,
			lastEntryAt: null,
			turn: null,
			quiet: false,
			progress: null,
			supervisor: null,
			startedBy: null,
			worktreePresent: false,
			stateSince: null,
		});
		expect(Object.keys(view)).toEqual([
			"id",
			"name",
			"type",
			"state",
			"phase",
			"round",
			"reason",
			"repoRoot",
			"worktree",
			"branch",
			"baseCommit",
			"createdAt",
			"restarts",
			"judgementResumes",
			"operatorResumes",
			"maxJudgementResumes",
			...NEW_FIELDS,
		]);
	});

	it("counts resumes and restarts", () => {
		const deps = seedEveryState();
		const at = new Date(T0).toISOString();
		for (const type of [
			"judgement_resume",
			"judgement_resume",
			"operator_resume",
			"restart",
			"restart",
			"restart",
		] as const) {
			appendRunEvent(runId(2), { at, type });
		}
		const view = readRunViews(deps).find((v) => v.name === "running")!;
		expect([view.judgementResumes, view.operatorResumes, view.restarts]).toEqual([2, 1, 3]);
	});

	it("a run halted again after a park reports the new halt", () => {
		let snapshot = workflow({ status: "halted", haltReason: "old halt" });
		const deps = viewDeps({
			reader: stubReader(() => snapshot),
			nowMs: T0,
			isHostAlive: () => true,
		});
		writeRunRecord(record(1, "again"));
		runAutoRunPark({ run: "again", reason: "old park", origin: null, ...deps });
		appendRunEvent(runId(1), { at: new Date(T0).toISOString(), type: "operator_resume" });
		snapshot = workflow({
			status: "halted",
			haltReason: "new halt",
			updatedAt: new Date(T0 + 60_000).toISOString(),
		});
		const [view] = readRunViews({ ...deps, nowMs: T0 + 60_000 });
		expect([view!.state, view!.reason]).toEqual(["halted", "new halt"]);
	});

	it("a halt without a stored reason", () => {
		writeRunRecord(record(1, "bare"));
		const viewWith = (haltReason: string | null) =>
			readRunViews(
				viewDeps({
					reader: stubReader(() => workflow({ status: "halted", haltReason })),
					nowMs: T0,
					isHostAlive: () => true,
				}),
			)[0]!;
		expect(viewWith(null).reason).toBe("halted");
		expect(viewWith("").reason).toBeNull();
	});

	it("type is the stored type, or the default", () => {
		const typeFor = (workflowType?: string) => {
			writeRunRecord(record(1, "typed", workflowType === undefined ? {} : { workflowType }));
			return readRunViews(viewDeps({ reader: stubReader(), nowMs: T0 }))[0]!.type;
		};
		expect(typeFor()).toBe("spec-driven-development");
		expect(typeFor("future-type")).toBe("future-type");
	});

	it("an unreadable record is left out of both renderings", () => {
		const deps = viewDeps({
			reader: stubReader(() => workflow()),
			nowMs: T0,
			isHostAlive: () => true,
		});
		writeRunRecord(record(1, "good"));
		mkdirSync(runDir(runId(2)), { recursive: true });
		writeFileSync(path.join(runDir(runId(2)), "run.json"), "{not json");
		expect(readRunViews(deps).map((v) => v.name)).toEqual(["good"]);
		const lines = runAutoRunList(deps).split("\n");
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/^good /);
	});

	it("list json: empty list", () => {
		expect(runAutoRunListJson(viewDeps({ reader: stubReader(), nowMs: T0 }))).toBe(
			'{"schemaVersion":1,"filter":{"live":false,"since":"all"},"runs":[]}',
		);
	});

	it("list json: the views, compact on one line and pretty with tabs", () => {
		const deps = seedEveryState();
		const compact = runAutoRunListJson(deps);
		const pretty = runAutoRunListJson(deps, {}, true);
		expect(compact).not.toContain("\n");
		expect(JSON.parse(compact)).toEqual({
			schemaVersion: 1,
			filter: { live: false, since: "all" },
			runs: readRunViews(deps),
		});
		expect(pretty).toContain('\n\t"runs": [');
		expect(JSON.stringify(JSON.parse(pretty))).toBe(compact);
	});

	it("the contract doc names the version, every list field and every state", () => {
		const doc = readFileSync(path.join(process.cwd(), "docs/auto-run-json-contract.md"), "utf8");
		expect(doc).toContain(`<!-- schema-version: ${AUTO_RUN_JSON_SCHEMA_VERSION} -->`);
		const [listSection = "", startSection = ""] = doc.split("\n## 2. ");
		expect(startSection).not.toBe("");
		const deps = seedEveryState();
		const views = readRunViews(deps);
		for (const word of ["`--live`", "`--since", "`filter`"]) expect(listSection).toContain(word);
		for (const word of [
			"whisper auto-run show",
			"`--turn`",
			"`--before`",
			"`--limit`",
			"`nextCursor`",
			"AI_WHISPER_ORIGIN",
			"`sessionLog`",
			"`screen`",
			"`lastMessages`",
			"`entryCount`",
			"judgement_resume",
		]) {
			expect(doc).toContain(word);
		}
		const shown = JSON.parse(runAutoRunShow({ run: "running", json: true, deps })) as {
			agents: Array<Record<string, unknown>>;
		};
		for (const field of Object.keys(shown.agents[0]!)) expect(doc).toContain(`| \`${field}\` |`);
		for (const field of Object.keys(views[0]!)) expect(listSection).toContain(`| \`${field}\` |`);
		const stateRow = listSection.split("\n").find((line) => line.startsWith("| `state` |")) ?? "";
		const listedStates = stateRow.slice(stateRow.indexOf("One of"), stateRow.indexOf("See section 4"));
		for (const view of views) expect(listedStates).toContain(`\`${view.state}\``);
		const started = JSON.parse(
			formatAutoRunStartJson({
				runId: runId(1),
				name: "n",
				workflowType: "quick-task",
				repoRoot: "/repo",
				worktree: "/repo/.worktrees/n",
				branch: "feat/n",
				baseCommit: "abc",
			}),
		) as Record<string, unknown>;
		for (const field of Object.keys(started).filter((key) => key !== "schemaVersion")) {
			expect(startSection).toContain(`| \`${field}\` |`);
		}
	});

	it("CHANGELOG has an entry since 0.24.0 for show and the list flags", () => {
		const changelog = readFileSync(path.join(process.cwd(), "CHANGELOG.md"), "utf8");
		// Up to a fixed release, not to the next heading: releasing puts one right below Unreleased.
		const since = changelog.slice(changelog.indexOf("## [Unreleased]"), changelog.indexOf("## [0.24.0]"));
		for (const word of ["auto-run show", "--live", "--since"]) expect(since).toContain(word);
	});

	it("a run whose workflow cannot be read: no phase, and a provisional state", () => {
		writeRunRecord(record(1, "alive"));
		writeRunRecord(record(2, "gone", { host: { pid: 999, startTime: "t0" } }));
		const views = readRunViews(
			viewDeps({
				reader: stubReader(() => null),
				nowMs: T0,
				isHostAlive: (host) => host?.pid !== 999,
			}),
		);
		expect(views.map((v) => [v.name, v.state, v.phase, v.round, v.reason])).toEqual([
			["alive", "running", null, null, null],
			["gone", "pair_lost", null, null, "workflow is none"],
		]);
	});

	it("list json: a multi-line reason stays on one line", () => {
		const detail = 'line "one"\nline two';
		writeRunRecord(record(1, "broken", { workflowId: null }));
		appendRunEvent(runId(1), { at: new Date(T0).toISOString(), type: "setup_failed", detail });
		const out = runAutoRunListJson(viewDeps({ reader: stubReader(), nowMs: T0 }));
		expect(out).not.toContain("\n");
		const parsed = JSON.parse(out) as { runs: Array<{ reason: string }> };
		expect(parsed.runs[0]?.reason).toBe(detail);
	});
});

const MIN = 60_000;
const ago = (minutes: number) => new Date(T0 - minutes * MIN).toISOString();
const NEW_FIELDS = [
	"lastEntryAt",
	"turn",
	"quiet",
	"progress",
	"supervisor",
	"startedBy",
	"worktreePresent",
	"stateSince",
] as const;

describe("auto-run status facts", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;
	let home: string;
	let work: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-fx-state-"));
		home = mkdtempSync(path.join(os.tmpdir(), "auto-run-fx-home-"));
		work = mkdtempSync(path.join(os.tmpdir(), "auto-run-fx-work-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		for (const dir of [root, home, work]) rmSync(dir, { recursive: true, force: true });
	});

	/** A run whose one host has been alive for five hours, in a worktree that exists. */
	function liveRun(i = 1, over: Partial<RunRecord> = {}): RunRecord {
		const worktree = path.join(work, `run-${i}`);
		mkdirSync(worktree, { recursive: true });
		const run = record(i, `run-${i}`, { worktree, createdAt: ago(300), ...over });
		writeRunRecord(run);
		appendRunEvent(run.runId, { at: ago(300), type: "host_started" });
		return run;
	}

	function writeLines(file: string, lines: unknown[]): string {
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
		return file;
	}

	const claudeFile = (run: RunRecord, name = "s1") =>
		path.join(home, ".claude", "projects", claudeProjectFolder(run.worktree), `${name}.jsonl`);
	const claudeSays = (run: RunRecord, minutesAgo: number) => ({
		type: "assistant",
		timestamp: ago(minutesAgo),
		cwd: run.worktree,
		message: { role: "assistant", content: [{ type: "text", text: "working" }] },
	});
	const codexFile = (name: string) =>
		path.join(home, ".codex", "sessions", "2026", `rollout-${name}.jsonl`);
	const codexRollout = (cwd: string, id: string, createdAgo: number, spokeAgo: number) => [
		{
			timestamp: ago(createdAgo),
			type: "session_meta",
			payload: { id, timestamp: ago(createdAgo), cwd, source: "cli" },
		},
		{
			timestamp: ago(spokeAgo),
			type: "response_item",
			payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] },
		},
	];

	function factsWith(
		facts: Partial<WorkflowFacts> = {},
		snapshot: WorkflowSnapshot | null = workflow(),
	): RunViewDeps["facts"] {
		return {
			readWorkflowStrict: () => snapshot,
			readWorkflowFacts: () => ({ openTurn: null, lastHandbackAt: {}, ...facts }),
			readWorkflowHistoryStrict: () => null,
		};
	}

	function deps(over: Partial<RunViewDeps> = {}): RunViewDeps {
		return viewDeps({ reader: stubReader(() => workflow()), nowMs: T0, home, ...over });
	}

	const turnOf = (agent: "claude" | "codex", minutesAgo: number) => ({
		openTurn: { agent, round: 2, since: ago(minutesAgo) },
	});
	const only = (over: Partial<RunViewDeps> = {}) => readRunViews(deps(over))[0]!;

	function writeLedger(worktree: string): void {
		const dir = path.join(worktree, ".ai-whisper", "plan-execution", "p");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			path.join(dir, "progress.md"),
			"# Plan-execution ledger — plan: plan.md\nTask 1: complete (abc)\nTask 2: base abc\n",
		);
		writeFileSync(path.join(worktree, "plan.md"), "### Task 1\n### Task 2\n### Task 3\n");
	}
	const inPlanExecution = (status: WorkflowSnapshot["status"] = "running") =>
		workflow({ status, haltReason: status === "halted" ? "escalated" : null, phaseName: "plan-execution" });
	const PROGRESS = { done: 1, total: 3, current: "2" };

	it("every run carries the eight new fields after the old ones, in order", () => {
		for (const view of readRunViews(seedEveryState())) {
			expect(Object.keys(view).slice(16)).toEqual(NEW_FIELDS);
		}
	});

	it.each<[string, string, WorkflowSnapshot["status"], "setup_failed" | "stopped" | null]>([
		["done", "done", "done", null],
		["canceled", "canceled", "canceled", null],
		["setup_failed", "setup_failed", "running", "setup_failed"],
		["stopped with its workflow still running", "canceled", "running", "stopped"],
	])("an ended run has only worktreePresent, startedBy and stateSince: %s", (_n, state, status, ending) => {
		// Everything a live run would report from is there to be read.
		const run = liveRun(1, { startedBy: { origin: "session-a" } });
		writeLedger(run.worktree);
		writeLines(claudeFile(run), [claudeSays(run, 3)]);
		writeWaiter(run.runId, { pid: 4242, startTime: "s", origin: "session-b", at: ago(4) });
		if (ending) appendRunEvent(run.runId, { at: ago(2), type: ending });
		const snapshot = workflow({ status, phaseName: "plan-execution", updatedAt: ago(1) });
		const view = only({
			facts: factsWith(turnOf("claude", 20), snapshot),
			isWaiterAlive: () => true,
		});
		expect(view.state).toBe(state);
		expect(view).toMatchObject({
			lastEntryAt: null,
			turn: null,
			quiet: null,
			progress: null,
			supervisor: null,
			startedBy: { origin: "session-a" },
			worktreePresent: true,
			stateSince: ending ? ago(2) : ago(1),
		});
	});

	it("turn names the holder and its role", () => {
		liveRun();
		expect(only({ facts: factsWith(turnOf("codex", 5)) }).turn).toEqual({
			agent: "codex",
			role: "reviewer",
			round: 2,
			since: ago(5),
		});
		expect(only({ facts: factsWith(turnOf("claude", 5)) }).turn?.role).toBe("implementer");
	});

	it("quiet is false with no open turn and for a paused workflow", () => {
		liveRun();
		expect(only({ facts: factsWith() }).quiet).toBe(false);
		const paused = factsWith(turnOf("claude", 60), workflow({ status: "paused" }));
		expect(only({ facts: paused }).quiet).toBe(false);
		expect(only({ facts: factsWith(turnOf("claude", 60)) }).quiet).toBe(true);
	});

	it("a live run whose workflow has no row has no turn and no quiet, but its last entry", () => {
		const run = liveRun();
		writeLines(claudeFile(run), [claudeSays(run, 3)]);
		const view = only({ facts: factsWith({}, null) });
		expect([view.turn, view.quiet, view.lastEntryAt]).toEqual([null, null, ago(3)]);
	});

	it("lastEntryAt counts a handback later than the agent's last transcript entry", () => {
		const run = liveRun();
		writeLines(claudeFile(run), [claudeSays(run, 30)]);
		const facts = factsWith({ ...turnOf("claude", 20), lastHandbackAt: { claude: ago(2) } });
		const view = only({ facts });
		expect([view.lastEntryAt, view.quiet]).toEqual([ago(2), false]);
	});

	it("the other agent's activity does not change quiet", () => {
		const run = liveRun();
		writeLines(claudeFile(run), [claudeSays(run, 30)]);
		writeLines(codexFile("r"), codexRollout(run.worktree, "r", 200, 1));
		const view = only({ facts: factsWith(turnOf("claude", 20)) });
		expect([view.lastEntryAt, view.quiet]).toEqual([ago(1), true]);
	});

	it("AI_WHISPER_NOTICE_IDLE_CAP_MS moves the boundary", () => {
		const run = liveRun();
		writeLines(claudeFile(run), [claudeSays(run, 3)]);
		const facts = factsWith(turnOf("claude", 3));
		expect(only({ facts }).quiet).toBe(false);
		const noticeCapMs = parseNoticeCapMs({ AI_WHISPER_NOTICE_IDLE_CAP_MS: "120000" });
		expect(only({ facts, noticeCapMs }).quiet).toBe(true);
	});

	it("touching mount-<agent>.log changes neither quiet nor lastEntryAt", () => {
		const run = liveRun();
		writeLines(claudeFile(run), [claudeSays(run, 30)]);
		const facts = factsWith(turnOf("claude", 20));
		const before = only({ facts });
		const log = path.join(runDir(run.runId), "mount-claude.log");
		writeFileSync(log, "repaint");
		utimesSync(log, new Date(T0), new Date(T0));
		const after = only({ facts });
		expect([before.quiet, before.lastEntryAt]).toEqual([true, ago(30)]);
		expect([after.quiet, after.lastEntryAt]).toEqual([true, ago(30)]);
	});

	it("unknown holder activity gives lastEntryAt null and quiet null, not the older handback", () => {
		const run = liveRun();
		const toolResult = {
			type: "user",
			timestamp: ago(1),
			cwd: run.worktree,
			message: { role: "user", content: "x".repeat(9 * 1024 * 1024) },
		};
		writeLines(claudeFile(run), [claudeSays(run, 1), toolResult]);
		const facts = factsWith({ ...turnOf("claude", 20), lastHandbackAt: { claude: ago(40) } });
		const view = only({ facts });
		expect([view.lastEntryAt, view.quiet]).toEqual([null, null]);
		expect(view.turn?.agent).toBe("claude");
	});

	it("progress stays while halted and while parked in plan-execution", () => {
		const run = liveRun();
		writeLedger(run.worktree);
		const halted = deps({ facts: factsWith({}, inPlanExecution("halted")) });
		const reader = stubReader(() => inPlanExecution("halted"));
		expect(readRunViews(halted)[0]).toMatchObject({ state: "halted", progress: PROGRESS });
		runAutoRunPark({ run: run.name, reason: "hold", origin: null, ...halted, reader });
		expect(readRunViews(halted)[0]).toMatchObject({ state: "parked", progress: PROGRESS });
	});

	it("progress is null outside plan-execution", () => {
		writeLedger(liveRun().worktree);
		expect(only({ facts: factsWith({}, inPlanExecution()) }).progress).toEqual(PROGRESS);
		expect(only({ facts: factsWith({}, workflow({ phaseName: "code-review" })) }).progress).toBeNull();
	});

	it("worktreePresent follows the directory", () => {
		const run = liveRun();
		expect(only().worktreePresent).toBe(true);
		rmSync(run.worktree, { recursive: true });
		expect(only().worktreePresent).toBe(false);
		writeFileSync(run.worktree, "a file, not a directory");
		expect(only().worktreePresent).toBe(false);
	});

	it("a live run whose worktree is gone lists with progress null", () => {
		const run = liveRun();
		writeLedger(run.worktree);
		rmSync(run.worktree, { recursive: true });
		const view = only({ facts: factsWith({}, inPlanExecution()) });
		expect([view.state, view.progress, view.worktreePresent]).toEqual(["running", null, false]);
	});

	it("supervisor is the live waiter; startedBy is the record's", () => {
		const run = liveRun(1, { startedBy: { origin: "phingoo:42" } });
		writeWaiter(run.runId, { pid: 4242, startTime: "s", origin: "session-a", at: ago(4) });
		const view = only({ isWaiterAlive: () => true });
		expect(view.supervisor).toEqual({ origin: "session-a", since: ago(4) });
		expect(view.startedBy).toEqual({ origin: "phingoo:42" });
		expect(only().supervisor).toBeNull();
		liveRun(1);
		expect(only().startedBy).toBeNull();
	});

	const busy = () => {
		throw Object.assign(new Error("busy"), { code: "SQLITE_BUSY" });
	};

	it.each(["readWorkflowStrict", "readWorkflowFacts"] as const)(
		"a busy database gives turn, quiet, lastEntryAt, progress and stateSince as null (%s)",
		(method) => {
			const run = liveRun();
			writeLedger(run.worktree);
			writeLines(claudeFile(run), [claudeSays(run, 3)]);
			appendRunEvent(run.runId, { at: ago(200), type: "workflow_started" });
			const facts = { ...factsWith(turnOf("claude", 20), inPlanExecution()), [method]: busy };
			const view = only({ facts });
			expect(view).toMatchObject({
				state: "running",
				turn: null,
				quiet: null,
				lastEntryAt: null,
				progress: null,
				stateSince: null,
				worktreePresent: true,
			});
			expect(view.phase).toBe(method === "readWorkflowStrict" ? null : "plan-execution");
		},
	);

	it("a database error other than busy fails the read", () => {
		liveRun();
		const readWorkflowFacts = () => {
			throw Object.assign(new Error("corrupt"), { code: "SQLITE_CORRUPT" });
		};
		expect(() => only({ facts: { ...factsWith(), readWorkflowFacts } })).toThrow("corrupt");
	});

	it("an ended run's transcripts are never opened", () => {
		const run = liveRun();
		chmodSync(writeLines(claudeFile(run), [claudeSays(run, 3)]), 0o000);
		const ended = deps({ facts: factsWith({}, workflow({ status: "done" })) });
		expect(readRunViews(ended)[0]!.lastEntryAt).toBeNull();
		const opened = (): never => {
			throw new Error("transcripts were opened");
		};
		const detail = readRunDetail(run, ended, { newest: opened, files: opened, newestSubagent: opened });
		expect(detail.view.state).toBe("done");
		expect(detail.endTime).toBe(ago(0));
	});

	function snapshotTree(dir: string): string[] {
		return readdirSync(dir, { recursive: true, encoding: "utf8" })
			.sort()
			.map((name) => {
				const stat = statSync(path.join(dir, name));
				return `${name} ${stat.size} ${stat.mtimeMs}`;
			});
	}

	it("list --json leaves the state root, the worktree and the fake home byte-identical", () => {
		const run = liveRun();
		writeLedger(run.worktree);
		writeLines(claudeFile(run), [claudeSays(run, 3)]);
		writeLines(codexFile("r"), codexRollout(run.worktree, "r", 200, 1));
		writeWaiter(run.runId, { pid: 4242, startTime: "s", origin: null, at: ago(4) });
		const all = () => [root, work, home].map(snapshotTree);
		const before = all();
		runAutoRunListJson(deps({ facts: factsWith(turnOf("claude", 20), inPlanExecution()) }));
		expect(all()).toEqual(before);
		expect(existsSync(path.join(runDir(run.runId), "transcripts"))).toBe(false);
	});

	it("list --json with 100 ended and 5 live runs, one with a 20 MB transcript, takes under 2 seconds", () => {
		const live = [1, 2, 3, 4, 5].map((i) => liveRun(i));
		for (let i = 6; i <= 105; i++) {
			const ended = liveRun(i);
			appendRunEvent(ended.runId, { at: ago(10), type: "stopped" });
		}
		const big = live[0]!;
		const filler = {
			type: "user",
			timestamp: ago(100),
			cwd: big.worktree,
			message: { role: "user", content: "x".repeat(64 * 1024) },
		};
		const lines = [claudeSays(big, 200), ...Array.from({ length: 320 }, () => filler), claudeSays(big, 7)];
		const transcript = writeLines(claudeFile(big), lines);
		expect(statSync(transcript).size).toBeGreaterThan(20 * 1024 * 1024);
		for (const run of live.slice(1)) writeLines(claudeFile(run), [claudeSays(run, 7)]);
		for (let i = 0; i < 300; i++) {
			const cwd = i < 25 ? live[i % 5]!.worktree : path.join(work, `elsewhere-${i}`);
			writeLines(codexFile(`c${i}`), codexRollout(cwd, `c${i}`, 200, 9));
		}
		const input = deps({ facts: factsWith(turnOf("claude", 20)) });
		const started = performance.now();
		const out = runAutoRunListJson(input);
		expect(performance.now() - started).toBeLessThan(2000);
		const { runs } = JSON.parse(out) as { runs: Array<{ name: string; lastEntryAt: string | null }> };
		expect(runs).toHaveLength(105);
		expect(runs.find((run) => run.name === big.name)!.lastEntryAt).toBe(ago(7));
	});
});
