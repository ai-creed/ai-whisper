import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAutoRunList, runAutoRunListJson } from "../packages/cli/src/commands/auto-run/list.ts";
import { runAutoRunPark } from "../packages/cli/src/commands/auto-run/park.ts";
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
import { readRunViews, type RunViewDeps } from "../packages/cli/src/auto-run/run-view.ts";
import type { StateReader } from "../packages/cli/src/auto-run/state-reader.ts";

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
	const deps: RunViewDeps = {
		reader: stubReader((id) => snapshots.get(id) ?? null),
		nowMs: T0,
		isHostAlive: (host) => host?.pid !== 999,
	};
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
		const deps: RunViewDeps = {
			reader: stubReader(() => snapshot),
			nowMs: T0,
			isHostAlive: () => true,
		};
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
			readRunViews({
				reader: stubReader(() => workflow({ status: "halted", haltReason })),
				nowMs: T0,
				isHostAlive: () => true,
			})[0]!;
		expect(viewWith(null).reason).toBe("halted");
		expect(viewWith("").reason).toBeNull();
	});

	it("type is the stored type, or the default", () => {
		const typeFor = (workflowType?: string) => {
			writeRunRecord(record(1, "typed", workflowType === undefined ? {} : { workflowType }));
			return readRunViews({ reader: stubReader(), nowMs: T0, isHostAlive: () => true })[0]!.type;
		};
		expect(typeFor()).toBe("spec-driven-development");
		expect(typeFor("future-type")).toBe("future-type");
	});

	it("an unreadable record is left out of both renderings", () => {
		const deps: RunViewDeps = {
			reader: stubReader(() => workflow()),
			nowMs: T0,
			isHostAlive: () => true,
		};
		writeRunRecord(record(1, "good"));
		mkdirSync(runDir(runId(2)), { recursive: true });
		writeFileSync(path.join(runDir(runId(2)), "run.json"), "{not json");
		expect(readRunViews(deps).map((v) => v.name)).toEqual(["good"]);
		const lines = runAutoRunList(deps).split("\n");
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/^good /);
	});

	it("list json: empty list", () => {
		expect(runAutoRunListJson({ reader: stubReader(), nowMs: T0, isHostAlive: () => true })).toBe(
			'{"schemaVersion":1,"runs":[]}',
		);
	});

	it("list json: the views, compact on one line and pretty with tabs", () => {
		const deps = seedEveryState();
		const compact = runAutoRunListJson(deps);
		const pretty = runAutoRunListJson(deps, true);
		expect(compact).not.toContain("\n");
		expect(JSON.parse(compact)).toEqual({ schemaVersion: 1, runs: readRunViews(deps) });
		expect(pretty).toContain('\n\t"runs": [');
		expect(JSON.stringify(JSON.parse(pretty))).toBe(compact);
	});

	it("the contract doc names the version, every list field and every state", () => {
		const doc = readFileSync(path.join(process.cwd(), "docs/auto-run-json-contract.md"), "utf8");
		expect(doc).toContain(`<!-- schema-version: ${AUTO_RUN_JSON_SCHEMA_VERSION} -->`);
		const [listSection = "", startSection = ""] = doc.split("\n## 2. ");
		expect(startSection).not.toBe("");
		const views = readRunViews(seedEveryState());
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

	it("a run whose workflow cannot be read: no phase, and a provisional state", () => {
		writeRunRecord(record(1, "alive"));
		writeRunRecord(record(2, "gone", { host: { pid: 999, startTime: "t0" } }));
		const views = readRunViews({
			reader: stubReader(() => null),
			nowMs: T0,
			isHostAlive: (host) => host?.pid !== 999,
		});
		expect(views.map((v) => [v.name, v.state, v.phase, v.round, v.reason])).toEqual([
			["alive", "running", null, null, null],
			["gone", "pair_lost", null, null, "workflow is none"],
		]);
	});

	it("list json: a multi-line reason stays on one line", () => {
		const detail = 'line "one"\nline two';
		writeRunRecord(record(1, "broken", { workflowId: null }));
		appendRunEvent(runId(1), { at: new Date(T0).toISOString(), type: "setup_failed", detail });
		const out = runAutoRunListJson({ reader: stubReader(), nowMs: T0, isHostAlive: () => true });
		expect(out).not.toContain("\n");
		const parsed = JSON.parse(out) as { runs: Array<{ reason: string }> };
		expect(parsed.runs[0]?.reason).toBe(detail);
	});
});
