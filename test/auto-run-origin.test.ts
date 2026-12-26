import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMountEnv } from "../packages/cli/src/auto-run/mount-env.ts";
import { readOrigin } from "../packages/cli/src/auto-run/origin.ts";
import type { WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import {
	readRunEvents,
	readRunRecord,
	writeRunRecord,
	type RunEventType,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import type { StateReader } from "../packages/cli/src/auto-run/state-reader.ts";
import { runAutoRunPark } from "../packages/cli/src/commands/auto-run/park.ts";
import { runAutoRunRestart } from "../packages/cli/src/commands/auto-run/restart.ts";
import { runAutoRunResume } from "../packages/cli/src/commands/auto-run/resume.ts";
import { runAutoRunStart } from "../packages/cli/src/commands/auto-run/start.ts";

const T0 = Date.parse("2026-11-29T12:00:00.000Z");
const RUN = "ar_20261129120000_0a1";
const WORKTREE = "/repo/.worktrees/nightly";

function record(): RunRecord {
	return {
		runId: RUN,
		name: "nightly",
		repoRoot: "/repo",
		worktree: WORKTREE,
		branch: "feat/nightly",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: new Date(T0).toISOString(),
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: "w1",
	};
}

function reader(status: WorkflowSnapshot["status"]): StateReader {
	return {
		readCollabForWorkspace: () => ({ collabId: "c1", status: "active" }),
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: () => ({
			status,
			haltReason: status === "halted" ? "needs input" : null,
			updatedAt: new Date(T0).toISOString(),
			phaseName: "implement",
			round: 1,
			latestPhaseRun: null,
		}),
	};
}

function originOf(type: RunEventType): unknown {
	return readRunEvents(RUN).find((event) => event.type === type)!.origin;
}

describe("auto-run origin", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-origin-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	it.each([
		["term-1", "term-1"],
		["a b~", "a b~"],
		["x".repeat(200), "x".repeat(200)],
		["", null],
		["x".repeat(201), null],
		["tab\there", null],
		["é", null],
		[undefined, null],
	])("readOrigin(%j) is %j", (value, expected) => {
		expect(readOrigin(value === undefined ? {} : { AI_WHISPER_ORIGIN: value })).toBe(expected);
	});

	it("buildMountEnv removes AI_WHISPER_ORIGIN", () => {
		expect("AI_WHISPER_ORIGIN" in buildMountEnv({ AI_WHISPER_ORIGIN: "t", PATH: "/bin" }, RUN)).toBe(false);
	});

	it.each(["term-1", null])("start stores the origin %j as startedBy", async (origin) => {
		const repo = realpathSync(mkdtempSync(path.join(root, "repo-")));
		const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
		git("init", "-q", "-b", "main");
		git("config", "user.name", "test");
		git("config", "user.email", "test@example.com");
		git("config", "commit.gpgsign", "false");
		writeFileSync(path.join(repo, ".gitignore"), ".worktrees/\n");
		writeFileSync(path.join(repo, "spec.md"), "# spec\n");
		git("add", ".");
		git("commit", "-q", "-m", "init");

		const { runId } = await runAutoRunStart({
			cwd: repo,
			spec: "spec.md",
			name: "nightly",
			origin,
			reader: reader("running"),
			isHostAlive: () => true,
			launchHost: () => {},
			now: () => new Date(T0),
			randomHex: () => "0a1",
		});

		expect(readRunRecord(runId)!.startedBy).toEqual({ origin });
	});

	describe.each(["term-1", null])("with origin %j", (origin) => {
		beforeEach(() => {
			writeRunRecord(record());
		});

		const resume = (by: "supervisor" | "operator") =>
			runAutoRunResume({
				run: "nightly",
				message: "Go on.",
				reason: "Within the spec.",
				by,
				origin,
				reader: reader("halted"),
				isHostAlive: () => true,
				resumeWorkflow: async () => {},
				now: () => new Date(T0).toISOString(),
			});

		it("the judgement_resume event carries it", async () => {
			await resume("supervisor");
			expect(originOf("judgement_resume")).toBe(origin);
		});

		it("the operator_resume event carries it", async () => {
			await resume("operator");
			expect(originOf("operator_resume")).toBe(origin);
		});

		it("the restart event carries it", async () => {
			await runAutoRunRestart({
				run: "nightly",
				origin,
				reader: reader("running"),
				nowMs: T0,
				isHostAlive: () => false,
				isHostConfirmed: () => false,
				killHost: async () => {},
				killStrayMounts: async () => {},
				launchHost: () => {},
			});
			expect(originOf("restart")).toBe(origin);
		});

		it("the parked event carries it", () => {
			runAutoRunPark({
				run: "nightly",
				reason: "needs a human",
				origin,
				reader: reader("halted"),
				nowMs: T0,
				isHostAlive: () => true,
			});
			expect(originOf("parked")).toBe(origin);
		});
	});
});
