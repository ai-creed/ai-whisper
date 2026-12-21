import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createRemoveGit,
	readBranchState,
	readWorktreeState,
	type HoldResult,
	type RefHold,
	type RemoveGit,
} from "../packages/cli/src/auto-run/remove-git.ts";
import { withoutExists } from "./helpers/auto-run-remove-fixture.ts";
import { lockFiles } from "./helpers/git-lock-files.ts";

const dirs: string[] = [];
const git = createRemoveGit();

function gitIn(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: "pipe",
	}).trim();
}

function makeRepo(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "aiw-rm-git-")));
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

function addWorktree(repo: string, name: string): string {
	gitIn(
		repo,
		"worktree",
		"add",
		"-q",
		"-b",
		`feat/${name}`,
		`.worktrees/${name}`,
	);
	return join(repo, ".worktrees", name);
}

function mustHold(result: HoldResult): RefHold {
	if (!result.ok) throw new Error(`hold was not prepared: ${result.message}`);
	return result.hold;
}

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

describe("readWorktreeState", () => {
	let repo: string;
	let wt: string;
	let run: { repoRoot: string; worktree: string; branch: string };

	beforeEach(() => {
		repo = makeRepo();
		wt = addWorktree(repo, "nightly");
		run = { repoRoot: repo, worktree: wt, branch: "feat/nightly" };
	});

	it("a listed, existing worktree is present", () => {
		expect(readWorktreeState(git, run)).toEqual({
			kind: "present",
			locked: false,
		});
	});

	it("a locked worktree is present and locked", () => {
		gitIn(repo, "worktree", "lock", wt);
		expect(readWorktreeState(git, run)).toEqual({
			kind: "present",
			locked: true,
		});
	});

	it("gone only when not listed, not checked out elsewhere and nothing at the path", () => {
		gitIn(repo, "worktree", "remove", wt);
		expect(readWorktreeState(git, run)).toEqual({ kind: "gone" });
		mkdirSync(wt);
		expect(readWorktreeState(git, run)).toEqual({
			kind: "unclear",
			why: "unlisted-folder",
		});
		rmSync(wt, { recursive: true });
		const other = join(repo, ".worktrees", "other");
		gitIn(repo, "worktree", "add", "-q", other, "feat/nightly");
		expect(readWorktreeState(git, run)).toEqual({
			kind: "unclear",
			why: "elsewhere",
			otherPath: other,
		});
	});

	it("a moved worktree is unclear and carries the new path", () => {
		const moved = join(repo, ".worktrees", "moved");
		gitIn(repo, "worktree", "move", wt, moved);
		expect(readWorktreeState(git, run)).toEqual({
			kind: "unclear",
			why: "elsewhere",
			otherPath: moved,
		});
	});

	it("a hand-deleted worktree is unclear: prunable", () => {
		rmSync(wt, { recursive: true });
		expect(readWorktreeState(git, run)).toEqual({
			kind: "unclear",
			why: "prunable",
		});
	});

	it("an unlisted folder at the path is unclear", () => {
		gitIn(repo, "worktree", "remove", wt);
		mkdirSync(wt);
		writeFileSync(join(wt, "note.txt"), "keep\n");
		expect(readWorktreeState(git, run)).toEqual({
			kind: "unclear",
			why: "unlisted-folder",
		});
	});

	it("a dangling symlink at the path counts as something there", () => {
		gitIn(repo, "worktree", "remove", wt);
		symlinkSync(join(repo, "does-not-exist"), wt);
		expect(readWorktreeState(git, run)).toEqual({
			kind: "unclear",
			why: "unlisted-folder",
		});
	});

	it("a recorded path through a symlink is still present", () => {
		const link = join(repo, "..", `${repo.split("/").pop()}-link`);
		symlinkSync(repo, link);
		dirs.push(link);
		expect(
			readWorktreeState(git, {
				...run,
				repoRoot: link,
				worktree: join(link, ".worktrees/nightly"),
			}),
		).toEqual({ kind: "present", locked: false });
	});

	it("a branch checked out in the main worktree is elsewhere", () => {
		gitIn(repo, "worktree", "remove", wt);
		gitIn(repo, "checkout", "-q", "feat/nightly");
		expect(readWorktreeState(git, run)).toEqual({
			kind: "unclear",
			why: "elsewhere",
			otherPath: repo,
		});
	});
});

describe("prepareHold", () => {
	let repo: string;
	let wt: string;
	let head: string;

	beforeEach(() => {
		repo = makeRepo();
		wt = addWorktree(repo, "nightly");
		head = gitIn(repo, "rev-parse", "refs/heads/feat/nightly");
	});

	it("a prepared delete holds the branch: a commit in the worktree fails until abort", async () => {
		const hold = mustHold(
			await git.prepareHold(repo, [
				"option no-deref",
				`delete refs/heads/feat/nightly ${head}`,
			]),
		);
		expect(() => gitIn(wt, "commit", "--allow-empty", "-m", "x")).toThrow();
		expect(await hold.abort()).toBe(true);
		gitIn(wt, "commit", "--allow-empty", "-m", "x");
		expect(lockFiles(repo)).toEqual([]);
	});

	it("prepare fails when the branch is at another commit, and leaves no lock", async () => {
		const otherSha = gitIn(repo, "rev-parse", "main~1");
		const held = await git.prepareHold(repo, [
			"option no-deref",
			`delete refs/heads/feat/nightly ${otherSha}`,
		]);
		expect(held).toEqual({
			ok: false,
			message: expect.stringContaining("but expected"),
		});
		expect(lockFiles(repo)).toEqual([]);
	});

	it("a prepared no-deref delete of a symbolic ref leaves its target", async () => {
		const mainSha = gitIn(repo, "rev-parse", "refs/heads/main");
		gitIn(repo, "symbolic-ref", "refs/heads/alias", "refs/heads/main");
		const hold = mustHold(
			await git.prepareHold(repo, [
				"option no-deref",
				`delete refs/heads/alias ${mainSha}`,
			]),
		);
		expect((await hold.commit()).ok).toBe(true);
		expect(
			git.run(repo, ["show-ref", "--exists", "refs/heads/alias"]).status,
		).toBe(2);
		expect(gitIn(repo, "rev-parse", "refs/heads/main")).toBe(mainSha);
	});

	it("the HEAD hold blocks checkout --detach and is refused on a detached worktree", async () => {
		const lines = [
			"option no-deref",
			"symref-verify HEAD refs/heads/feat/nightly",
		];
		const hold = mustHold(await git.prepareHold(wt, lines));
		expect(() => gitIn(wt, "checkout", "--detach")).toThrow();
		await hold.abort();
		gitIn(wt, "checkout", "--detach");
		expect((await git.prepareHold(wt, lines)).ok).toBe(false);
	});
});

describe("readBranchState", () => {
	it.each([false, true] as const)(
		"tells present, gone, symbolic and unknown apart (without --exists: %s)",
		(old) => {
			const repo = makeRepo();
			addWorktree(repo, "nightly");
			const g = old ? withoutExists(git) : git;
			gitIn(repo, "branch", "packed");
			gitIn(repo, "pack-refs", "--all");
			gitIn(repo, "symbolic-ref", "refs/heads/dang", "refs/heads/none");
			writeFileSync(join(repo, ".git/refs/heads/bad"), "garbage\n");
			expect(readBranchState(g, repo, "feat/nightly")).toEqual({
				kind: "present",
			});
			expect(readBranchState(g, repo, "packed")).toEqual({ kind: "present" });
			expect(readBranchState(g, repo, "missing")).toEqual({ kind: "gone" });
			expect(readBranchState(g, repo, "dang")).toEqual({
				kind: "symbolic",
				target: "refs/heads/none",
			});
			expect(readBranchState(g, repo, "bad").kind).toBe("unknown");
		},
	);

	describe("on a git without --exists", () => {
		function answering(
			match: (args: string[]) => boolean,
			result: { status: number; stdout: string; stderr: string },
		): RemoveGit {
			const base = withoutExists(git);
			return {
				run: (cwd, args) => (match(args) ? result : base.run(cwd, args)),
				prepareHold: (cwd, lines) => base.prepareHold(cwd, lines),
			};
		}

		it("a garbage loose ref is unknown, not gone", () => {
			const repo = makeRepo();
			writeFileSync(join(repo, ".git/refs/heads/bad"), "garbage\n");
			const g = answering((args) => args[0] === "symbolic-ref", {
				status: 1,
				stdout: "",
				stderr: "",
			});
			expect(readBranchState(g, repo, "bad").kind).toBe("unknown");
		});

		it("a missing ref is unknown when for-each-ref writes to standard error", () => {
			const repo = makeRepo();
			const g = answering((args) => args[0] === "for-each-ref", {
				status: 0,
				stdout: "",
				stderr: "warning: ignoring broken ref refs/heads/missing",
			});
			expect(readBranchState(g, repo, "missing").kind).toBe("unknown");
		});

		it("a missing ref is unknown when for-each-ref fails", () => {
			const repo = makeRepo();
			const g = answering((args) => args[0] === "for-each-ref", {
				status: 1,
				stdout: "",
				stderr: "",
			});
			expect(readBranchState(g, repo, "missing").kind).toBe("unknown");
		});
	});
});

describe("run", () => {
	it("returns a non-zero status instead of throwing, and throws when cwd does not exist", () => {
		const repo = makeRepo();
		expect(git.run(repo, ["rev-parse", "--verify", "nope"]).status).not.toBe(0);
		expect(() => git.run(join(repo, "missing"), ["status"])).toThrow();
	});
});
