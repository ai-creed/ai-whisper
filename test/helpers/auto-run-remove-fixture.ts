import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import type { WorkflowSnapshot } from "../../packages/cli/src/auto-run/run-state.ts";
import {
	appendRunEvent,
	listRunRecords,
	readRunRecord,
	resolveRun,
	runDir,
	writeRunRecord,
	type RunRecord,
} from "../../packages/cli/src/auto-run/run-store.ts";
import type { RemoveGit } from "../../packages/cli/src/auto-run/remove-git.ts";
import type { StateReader } from "../../packages/cli/src/auto-run/state-reader.ts";
import type {
	RemoveResult,
	runAutoRunRemove,
} from "../../packages/cli/src/commands/auto-run/remove.ts";
import { lockFiles } from "./git-lock-files.ts";

export const T0 = Date.parse("2026-11-29T12:00:00.000Z");

export type RemoveInput = Parameters<typeof runAutoRunRemove>[0];

export interface Seeded {
	repo: string;
	wt: string;
	branch: string;
	head: string;
	/** What `refs/heads/main` resolved to at seed time. */
	main: string;
	runId: string;
	name: string;
	input: RemoveInput;
}

const dirs: string[] = [];
let counter = 0;

export function removeFixtureDirs(): void {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
}

export function gitIn(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: "pipe",
	}).trim();
}

export function gitStatus(cwd: string, ...args: string[]): number {
	return spawnSync("git", args, { cwd, encoding: "utf8" }).status ?? -1;
}

function makeRepo(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "aiw-rm-")));
	dirs.push(dir);
	gitIn(dir, "init", "-q", "-b", "main");
	gitIn(dir, "config", "user.name", "test");
	gitIn(dir, "config", "user.email", "test@example.com");
	gitIn(dir, "config", "commit.gpgsign", "false");
	writeFileSync(join(dir, ".gitignore"), ".worktrees/\n");
	writeFileSync(join(dir, "README.md"), "hello\n");
	gitIn(dir, "add", ".");
	gitIn(dir, "commit", "-q", "-m", "init");
	gitIn(dir, "commit", "-q", "--allow-empty", "-m", "second");
	return dir;
}

export function workflow(
	over: Partial<WorkflowSnapshot> = {},
): WorkflowSnapshot {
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

export function stubReader(
	read: () => WorkflowSnapshot | null = () => null,
): StateReader {
	return {
		readCollabForWorkspace: () => null,
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: () => read(),
	};
}

function record(over: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: "ar_20261129120000_0a1",
		name: "nightly",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/nightly",
		branch: "feat/nightly",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: new Date(T0 - 3 * 3600_000).toISOString(),
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: "w1",
		...over,
	};
}

/** A repository with one worktree on `feat/<name>` and an empty tip commit, and no run record. */
export function bareWorktree(): { repo: string; wt: string } {
	const repo = makeRepo();
	gitIn(repo, "worktree", "add", "-q", "-b", "feat/bare", ".worktrees/bare");
	const wt = join(repo, ".worktrees", "bare");
	gitIn(wt, "commit", "-q", "--allow-empty", "-m", "tip");
	return { repo, wt };
}

/** One finished run in a real repository. */
export function seed(
	over: {
		state?: "done" | "canceled";
		emptyTree?: boolean;
		/** A record the CLI's own reader judges finished: no workflow, no host, a stopped event. */
		cli?: boolean;
	} = {},
): Seeded {
	counter += 1;
	const n = counter;
	const runId = `ar_20261129120000_${n.toString(16).padStart(3, "0")}`;
	const name = `nightly-${n}`;
	const branch = `feat/${name}`;
	const repo = makeRepo();
	const wt = join(repo, ".worktrees", name);
	if (over.emptyTree) {
		const emptyTree = gitIn(repo, "hash-object", "-t", "tree", "/dev/null");
		const orphan = gitIn(repo, "commit-tree", emptyTree, "-m", "empty");
		gitIn(
			repo,
			"worktree",
			"add",
			"-q",
			"-b",
			branch,
			`.worktrees/${name}`,
			orphan,
		);
	} else {
		gitIn(repo, "worktree", "add", "-q", "-b", branch, `.worktrees/${name}`);
		gitIn(wt, "commit", "-q", "--allow-empty", "-m", "tip");
	}
	const head = gitIn(wt, "rev-parse", "HEAD");
	writeRunRecord(
		record({
			runId,
			name,
			repoRoot: repo,
			worktree: wt,
			branch,
			...(over.cli
				? {
						workflowId: null,
						host: null,
						createdAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
					}
				: { workflowId: "w1", host: { pid: 100, startTime: "t0" } }),
		}),
	);
	if (over.cli)
		appendRunEvent(runId, { at: new Date().toISOString(), type: "stopped" });
	expect(resolveRun(name).worktree).toBe(wt);
	const state = over.state ?? "done";
	return {
		repo,
		wt,
		branch,
		head,
		main: gitIn(repo, "rev-parse", "--verify", "refs/heads/main"),
		runId,
		name,
		input: {
			run: name,
			expectHead: head,
			reader: stubReader(() => workflow({ status: state })),
			nowMs: T0,
			isHostAlive: () => false,
		},
	};
}

export function keptBranchAndRecord(s: Seeded): void {
	expect(gitIn(s.repo, "rev-parse", "--verify", `refs/heads/${s.branch}`)).toBe(
		s.head,
	);
	expect(readRunRecord(s.runId)).not.toBeNull();
}

export function kept(s: Seeded): void {
	keptBranchAndRecord(s);
	expect(existsSync(s.wt)).toBe(true);
}

export function expectAllRemoved(s: Seeded, result: RemoveResult): void {
	expect(result).toEqual({
		outcome: "removed",
		id: s.runId,
		name: s.name,
		worktree: s.wt,
		branch: s.branch,
	});
	expect(existsSync(s.wt)).toBe(false);
	expect(
		gitStatus(s.repo, "show-ref", "--exists", `refs/heads/${s.branch}`),
	).toBe(2);
	expect(existsSync(runDir(s.runId))).toBe(false);
	expect(listRunRecords().some((r) => r.runId === s.runId)).toBe(false);
	expect(gitIn(s.repo, "rev-parse", "--verify", "refs/heads/main")).toBe(
		s.main,
	);
	expect(lockFiles(s.repo)).toEqual([]);
}

/** Wraps `git` so that `show-ref --exists` answers like a git older than 2.43. */
export function withoutExists(git: RemoveGit): RemoveGit {
	return {
		run(cwd, args) {
			if (args[0] === "show-ref" && args.includes("--exists")) {
				return { status: 129, stdout: "", stderr: "usage" };
			}
			return git.run(cwd, args);
		},
		prepareHold: (cwd, lines) => git.prepareHold(cwd, lines),
	};
}
