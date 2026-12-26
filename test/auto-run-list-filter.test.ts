import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSinceWindow } from "../packages/cli/src/auto-run/run-facts.ts";
import type { WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import {
	appendRunEvent,
	writeRunRecord,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import type { StateReader } from "../packages/cli/src/auto-run/state-reader.ts";
import {
	runAutoRunList,
	runAutoRunListJson,
	type ListFlags,
} from "../packages/cli/src/commands/auto-run/list.ts";
import { runAutoRunPark } from "../packages/cli/src/commands/auto-run/park.ts";
import { viewDeps, workflowFacts } from "./helpers/auto-run-view-deps.ts";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const DAY = 86_400_000;
const daysAgo = (days: number): string => new Date(NOW - days * DAY).toISOString();
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

describe("parseSinceWindow", () => {
	it.each([
		["7d", 7 * DAY],
		["36h", 36 * 3_600_000],
		["all", "all"],
	])("parseSinceWindow(%s)", (value, expected) => {
		expect(parseSinceWindow(value)).toBe(expected);
	});

	it.each(["7", "week", "0d", "0h", "-1d", "1.5d", ""])("parseSinceWindow(%j) throws", (value) => {
		expect(() => parseSinceWindow(value)).toThrow("--since");
	});
});

describe("auto-run list --live and --since", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;
	let present: string;
	let snapshots: Map<string, WorkflowSnapshot>;
	let seeded: number;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-list-filter-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
		present = path.join(root, "wt");
		mkdirSync(present);
		snapshots = new Map();
		seeded = 0;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	function workflow(over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
		return {
			status: "running",
			haltReason: null,
			updatedAt: daysAgo(0),
			phaseName: "implement",
			round: 2,
			latestPhaseRun: null,
			...over,
		};
	}

	const reader: StateReader = {
		readCollabForWorkspace: () => null,
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: (workflowId) => snapshots.get(workflowId) ?? null,
	};

	function deps(over: Parameters<typeof viewDeps>[0] = { reader }) {
		return viewDeps({ ...over, nowMs: NOW });
	}

	function seed(
		name: string,
		createdDaysAgo: number,
		snapshot: WorkflowSnapshot | null = workflow(),
		over: Partial<RunRecord> = {},
	): string {
		const runId = `ar_${20261129120000 + seeded++}_0a1`;
		writeRunRecord({
			runId,
			name,
			repoRoot: "/repo",
			worktree: path.join(root, "gone", name),
			branch: `feat/${name}`,
			baseCommit: "abc",
			specPath: "spec.md",
			specSha256: "sha",
			implementer: "claude",
			reviewer: "codex",
			maxJudgementResumes: 2,
			setupCommand: null,
			createdAt: daysAgo(createdDaysAgo),
			host: { pid: 100, startTime: "t0" },
			collabId: "c1",
			workflowId: `w-${name}`,
			...over,
		});
		if (snapshot) snapshots.set(`w-${name}`, snapshot);
		return runId;
	}

	const done = (endedDaysAgo: number) => workflow({ status: "done", updatedAt: daysAgo(endedDaysAgo) });

	function names(flags: ListFlags): string[] {
		const parsed = JSON.parse(runAutoRunListJson(deps(), flags)) as { runs: { name: string }[] };
		return parsed.runs.map((run) => run.name);
	}

	function textNames(flags?: ListFlags): string[] {
		return runAutoRunList(deps(), flags)
			.split("\n")
			.map((line) => line.split("  ")[0]!);
	}

	it("--since keeps live runs of any age and ended runs inside the window", () => {
		seed("live", 30);
		seed("recent", 10, done(6));
		seed("old", 9, done(8));
		seed("edge", 20, done(7));
		expect(names({ since: "7d" })).toEqual(["recent", "edge", "live"]);
		expect(names({ since: "all" })).toEqual(["old", "recent", "edge", "live"]);
		expect(names({ since: "168h" })).toEqual(["recent", "edge", "live"]);
	});

	it("a stopped setup failure and a stop whose cancel failed are judged by the stopped event", () => {
		const failed = seed("failed-setup", 20, null, { workflowId: null });
		appendRunEvent(failed, { at: daysAgo(10), type: "setup_failed", detail: "boom" });
		appendRunEvent(failed, { at: daysAgo(1), type: "stopped" });
		const uncanceled = seed("uncanceled", 21, workflow({ updatedAt: daysAgo(10) }));
		appendRunEvent(uncanceled, { at: daysAgo(1), type: "stopped" });
		const longStopped = seed("long-stopped", 22, workflow({ updatedAt: daysAgo(0) }));
		appendRunEvent(longStopped, { at: daysAgo(8), type: "stopped" });
		expect(names({ since: "7d" })).toEqual(["failed-setup", "uncanceled"]);
	});

	it("--live keeps an ended run only while its worktree exists", () => {
		seed("live", 40);
		seed("kept", 30, done(29), { worktree: present });
		seed("removed", 2, done(1));
		expect(names({ live: true })).toEqual(["kept", "live"]);
	});

	it("text list --live prints a run that ended 8 days ago with a worktree; --live --since 7d does not", () => {
		seed("live", 10);
		seed("kept", 9, done(8), { worktree: present });
		expect(textNames({ live: true })).toEqual(["kept", "live"]);
		expect(textNames({ live: true, since: "7d" })).toEqual(["live"]);
	});

	it("with both flags an ended run must pass both tests", () => {
		seed("passes-both", 1, done(1), { worktree: present });
		seed("only-live", 2, done(20), { worktree: present });
		seed("only-since", 3, done(1));
		seed("neither", 4, done(20));
		expect(names({ live: true, since: "7d" })).toEqual(["passes-both"]);
	});

	it("a run parked ten days ago is listed with --since 7d", () => {
		seed("parked", 12, workflow({ status: "halted", haltReason: "escalated", updatedAt: daysAgo(10) }));
		runAutoRunPark({ run: "parked", reason: "hold", origin: null, ...deps(), nowMs: NOW - 10 * DAY });
		const parsed = JSON.parse(runAutoRunListJson(deps(), { since: "7d" })) as {
			runs: { name: string; state: string }[];
		};
		expect(parsed.runs.map((run) => [run.name, run.state])).toEqual([["parked", "parked"]]);
	});

	it("text list with no flags hides older ended runs and ends with their number and --since all", () => {
		seed("live", 30);
		seed("recent", 10, done(6));
		seed("old", 9, done(8));
		seed("older", 40, done(39), { worktree: present });
		const lines = runAutoRunList(deps()).split("\n");
		expect(lines.map((line) => line.split("  ")[0])).toEqual([
			"recent",
			"live",
			"2 older ended run(s) hidden; use --since all to list them.",
		]);
		expect(lines.at(-1)).toBe("2 older ended run(s) hidden; use --since all to list them.");
		expect(runAutoRunList(deps(), { since: "7d" })).not.toContain("hidden");
		expect(textNames({ since: "all" })).toEqual(["old", "recent", "live", "older"]);
	});

	it("text list with no flags has no footer when nothing is hidden", () => {
		seed("recent", 10, done(6));
		expect(runAutoRunList(deps())).not.toContain("hidden");
	});

	it("text list with every run hidden is only the footer", () => {
		seed("old", 9, done(8));
		expect(runAutoRunList(deps())).toBe("1 older ended run(s) hidden; use --since all to list them.");
	});

	it("list --json with no flags prints every run", () => {
		seed("live", 30);
		seed("old", 90, done(80));
		expect(names({})).toEqual(["live", "old"]);
	});

	it("filter follows schemaVersion and holds the values applied", () => {
		const filterFor = (flags: ListFlags) => {
			const parsed = JSON.parse(runAutoRunListJson(deps(), flags)) as Record<string, unknown>;
			expect(Object.keys(parsed)).toEqual(["schemaVersion", "filter", "runs"]);
			return parsed.filter;
		};
		expect(filterFor({})).toEqual({ live: false, since: "all" });
		expect(filterFor({ live: true })).toEqual({ live: true, since: "all" });
		expect(filterFor({ since: "36h" })).toEqual({ live: false, since: "36h" });
		expect(filterFor({ live: true, since: "7d" })).toEqual({ live: true, since: "7d" });
	});

	it("a bad window is refused", () => {
		expect(() => runAutoRunList(deps(), { since: "week" })).toThrow("--since");
		expect(() => runAutoRunListJson(deps(), { since: "" })).toThrow("--since");
	});

	it("the text line of a live run shows 60/66, the holder, the entry age and the quiet mark", () => {
		const ledger = path.join(present, ".ai-whisper", "plan-execution", "p");
		mkdirSync(ledger, { recursive: true });
		const ids = Array.from({ length: 66 }, (_, i) => i + 1);
		writeFileSync(path.join(present, "plan.md"), ids.map((id) => `### Task ${id}\n`).join(""));
		writeFileSync(
			path.join(ledger, "progress.md"),
			`# Plan-execution ledger — plan: plan.md\n${ids
				.slice(0, 60)
				.map((id) => `Task ${id}: complete (abc)\n`)
				.join("")}Task 61: base abc\n`,
		);
		const inPlan = workflow({ phaseName: "plan-execution" });
		seed("busy-one", 0, inPlan, { worktree: present });
		const facts = {
			readWorkflowStrict: () => inPlan,
			readWorkflowFacts: () =>
				workflowFacts({
					openTurn: { agent: "claude", round: 2, since: minutesAgo(20) },
					lastHandbackAt: { claude: minutesAgo(30), codex: minutesAgo(3) },
				}),
			readWorkflowHistoryStrict: () => null,
		};
		const live = deps({ reader, facts });
		const line = `busy-one  sdd  running  plan-execution r2  ${present}  0s · 60/66 · claude's turn · last entry 3m ago · quiet`;
		expect(runAutoRunList(live)).toBe(line);

		snapshots.set("w-busy-one", { ...inPlan, status: "halted", haltReason: "escalated" });
		const halted = {
			...live,
			facts: { ...facts, readWorkflowStrict: () => snapshots.get("w-busy-one")! },
		};
		runAutoRunPark({ run: "busy-one", reason: "hold", origin: null, ...halted });
		expect(runAutoRunList(halted)).toBe(
			`busy-one  sdd  parked  plan-execution r2  ${present}  0s · 60/66 · claude's turn · last entry 3m ago — hold`,
		);
	});
});
