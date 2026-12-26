import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createRemoveGit,
	type GitResult,
	type HoldResult,
	type RemoveGit,
} from "../packages/cli/src/auto-run/remove-git.ts";
import { leftoverAdvice } from "../packages/cli/src/auto-run/remove-messages.ts";
import {
	deriveRunState,
	STALL_MS,
} from "../packages/cli/src/auto-run/run-state.ts";
import {
	appendRunEvent,
	readRunRecord,
	resolveRun,
	runDir,
	writeRunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import { observeRun } from "../packages/cli/src/auto-run/wait.ts";
import { runAutoRunPark } from "../packages/cli/src/commands/auto-run/park.ts";
import {
	runAutoRunRemove,
	type RemoveResult,
} from "../packages/cli/src/commands/auto-run/remove.ts";
import {
	T0,
	bareWorktree,
	expectAllRemoved,
	gitIn,
	gitStatus,
	kept,
	keptBranchAndRecord,
	removeFixtureDirs,
	seed,
	stubReader,
	withoutExists,
	workflow,
	type Seeded,
} from "./helpers/auto-run-remove-fixture.ts";
import { lockFiles } from "./helpers/git-lock-files.ts";

const real = createRemoveGit();

function reasonOf(result: RemoveResult): string {
	expect(result.outcome).toBe("refused");
	return result.outcome === "refused" ? result.reason : "";
}

function wrapGit(hooks: {
	run?: (cwd: string, args: string[]) => GitResult | undefined;
	prepareHold?: (
		cwd: string,
		lines: string[],
	) => Promise<HoldResult> | undefined;
}): RemoveGit {
	return {
		run: (cwd, args) => hooks.run?.(cwd, args) ?? real.run(cwd, args),
		prepareHold: (cwd, lines) =>
			hooks.prepareHold?.(cwd, lines) ?? real.prepareHold(cwd, lines),
	};
}

function ref(s: Seeded): string {
	return `refs/heads/${s.branch}`;
}

function recommit(s: Seeded): void {
	s.head = gitIn(s.wt, "rev-parse", "HEAD");
	s.input = { ...s.input, expectHead: s.head };
}

async function withMode(
	dir: string,
	mode: number,
	body: () => Promise<void>,
): Promise<void> {
	chmodSync(dir, mode);
	try {
		await body();
	} finally {
		chmodSync(dir, 0o755);
	}
}

function removeWorktree(s: Seeded): void {
	gitIn(s.repo, "worktree", "remove", s.wt);
}

describe("runAutoRunRemove", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "aiw-rm-state-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
		removeFixtureDirs();
	});

	it.each(["done", "canceled"] as const)(
		"removes a %s run: worktree, branch and run folder are gone and list no longer shows it",
		async (state) => {
			const s = seed({ state });
			expectAllRemoved(s, await runAutoRunRemove(s.input));
		},
	);

	it("deletes a branch that is not merged into main", async () => {
		const s = seed();
		expect(
			gitStatus(s.repo, "merge-base", "--is-ancestor", s.head, "main"),
		).not.toBe(0);
		expectAllRemoved(s, await runAutoRunRemove(s.input));
	});

	it("removes a run when the process cwd is outside the repository", async () => {
		const s = seed();
		const before = process.cwd();
		process.chdir(os.tmpdir());
		try {
			expectAllRemoved(s, await runAutoRunRemove(s.input));
		} finally {
			process.chdir(before);
		}
	});

	it("an ignored file does not block removal", async () => {
		const s = seed();
		writeFileSync(path.join(s.wt, ".gitignore"), ".worktrees/\n*.log\n");
		gitIn(s.wt, "add", ".gitignore");
		gitIn(s.wt, "commit", "-q", "-m", "ignore logs");
		recommit(s);
		writeFileSync(path.join(s.wt, "x.log"), "noise");
		expectAllRemoved(s, await runAutoRunRemove(s.input));
	});

	it("unknown run is refused", async () => {
		const s = seed();
		const result = await runAutoRunRemove({ ...s.input, run: "nope" });
		expect(reasonOf(result)).toBe("No auto-run named nope.");
		kept(s);
	});

	describe.each([
		"running",
		"halted",
		"parked",
		"pair_lost",
		"stalled",
		"starting",
		"limit_wait",
		"setup_failed",
	] as const)("a %s run", (state) => {
		it("is refused and the reason names the state", async () => {
			const s = seed();
			const at = new Date(T0).toISOString();
			let input = { ...s.input, isHostAlive: () => true };
			const running = stubReader(() => workflow({ status: "running" }));
			if (state === "running") input = { ...input, reader: running };
			else if (state === "halted" || state === "parked") {
				input = {
					...input,
					reader: stubReader(() =>
						workflow({ status: "halted", haltReason: "x" }),
					),
				};
				if (state === "parked") {
					runAutoRunPark({
						run: s.name,
						reason: "r",
						origin: null,
						reader: input.reader,
						nowMs: T0,
						isHostAlive: () => true,
					});
				}
			} else if (state === "pair_lost")
				input = { ...input, reader: running, isHostAlive: () => false };
			else if (state === "stalled") {
				input = {
					...input,
					reader: stubReader(() =>
						workflow({
							status: "running",
							updatedAt: new Date(T0 - STALL_MS).toISOString(),
						}),
					),
				};
			} else if (state === "starting") {
				writeRunRecord({ ...readRunRecord(s.runId)!, workflowId: null });
				input = { ...input, reader: stubReader(() => null) };
			} else if (state === "limit_wait") {
				input = { ...input, reader: running };
				appendRunEvent(s.runId, { at, type: "limit_wait" });
			} else {
				appendRunEvent(s.runId, { at, type: "setup_failed", detail: "d" });
			}
			expect(deriveRunState(observeRun(s.runId, input))).toBe(state);
			expect(reasonOf(await runAutoRunRemove(input))).toContain(` is ${state}`);
			kept(s);
		});
	});

	it("a done run whose host is alive is refused", async () => {
		const s = seed();
		const result = await runAutoRunRemove({
			...s.input,
			isHostAlive: () => true,
		});
		expect(reasonOf(result)).toContain("host is still alive");
		kept(s);
	});

	it("branch at another commit is refused; worktree, branch and record remain", async () => {
		const s = seed();
		const result = await runAutoRunRemove({ ...s.input, expectHead: s.main });
		expect(reasonOf(result)).toContain("is not at");
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("a zero-padded expect-head is refused with the worktree gone", async () => {
		const s = seed();
		if (s.head.length !== 40) return;
		const padded = s.head + "0".repeat(24);
		removeWorktree(s);
		const result = await runAutoRunRemove({ ...s.input, expectHead: padded });
		expect(reasonOf(result)).toContain(`is at ${s.head}, not `);
		keptBranchAndRecord(s);
		expect(lockFiles(s.repo)).toEqual([]);

		const present = seed();
		const again = await runAutoRunRemove({
			...present.input,
			expectHead: present.head + "0".repeat(24),
		});
		reasonOf(again);
		kept(present);
	});

	describe("a branch whose ref cannot be read", () => {
		function garble(s: Seeded): string {
			removeWorktree(s);
			const file = path.join(s.repo, ".git", "refs", "heads", s.branch);
			writeFileSync(file, "garbage\n");
			return file;
		}

		it.each([
			["real git", false],
			["a git without show-ref --exists", true],
		] as const)(
			"is refused and the record kept with %s",
			async (_label, old) => {
				const s = seed();
				const file = garble(s);
				const git = old ? withoutExists(real) : real;
				const result = await runAutoRunRemove({ ...s.input, git });
				expect(reasonOf(result)).toContain("Could not tell whether branch");
				expect(readFileSync(file, "utf8")).toBe("garbage\n");
				expect(readRunRecord(s.runId)).not.toBeNull();
			},
		);
	});

	it("a failed existence lookup is refused", async () => {
		const s = seed();
		const git = wrapGit({
			run: (_cwd, args) =>
				args[0] === "show-ref" && args.includes("--exists")
					? { status: 1, stdout: "", stderr: "error: boom" }
					: undefined,
		});
		const reason = reasonOf(await runAutoRunRemove({ ...s.input, git }));
		expect(reason).toContain("Could not tell whether branch");
		expect(reason).toContain("boom");
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("on a git without show-ref --exists, a present run is removed", async () => {
		const s = seed();
		const result = await runAutoRunRemove({
			...s.input,
			git: withoutExists(real),
		});
		expectAllRemoved(s, result);
	});

	describe("a symbolic run branch", () => {
		it.each([
			["at expect-head", "refs/heads/main"],
			["dangling", "refs/heads/none"],
		] as const)(
			"%s is refused; the symbolic ref and its target both remain",
			async (_label, target) => {
				const s = seed();
				removeWorktree(s);
				gitIn(s.repo, "update-ref", "-d", ref(s));
				gitIn(s.repo, "symbolic-ref", ref(s), target);
				const result = await runAutoRunRemove({
					...s.input,
					expectHead: s.main,
				});
				expect(reasonOf(result)).toContain("symbolic ref");
				expect(gitIn(s.repo, "symbolic-ref", ref(s))).toBe(target);
				expect(gitIn(s.repo, "rev-parse", "refs/heads/main")).toBe(s.main);
				expect(readRunRecord(s.runId)).not.toBeNull();
			},
		);
	});

	it("a branch that turns symbolic after the first check is refused", async () => {
		const s = seed();
		let calls = 0;
		const git = wrapGit({
			run: (cwd, args) => {
				if (cwd === s.repo && args.join(" ") === `symbolic-ref -q ${ref(s)}`) {
					calls += 1;
					if (calls === 2)
						return { status: 0, stdout: "refs/heads/main\n", stderr: "" };
				}
				return undefined;
			},
		});
		reasonOf(await runAutoRunRemove({ ...s.input, git }));
		expect(calls).toBe(2);
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("a failed symbolic re-check under the hold is refused", async () => {
		const s = seed();
		let calls = 0;
		const git = wrapGit({
			run: (cwd, args) => {
				if (cwd === s.repo && args.join(" ") === `symbolic-ref -q ${ref(s)}`) {
					calls += 1;
					if (calls === 2)
						return { status: 128, stdout: "", stderr: "fatal: boom" };
				}
				return undefined;
			},
		});
		const reason = reasonOf(await runAutoRunRemove({ ...s.input, git }));
		expect(reason).toContain("Could not tell whether branch");
		expect(reason).toContain("boom");
		expect(calls).toBe(2);
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("a branch that is symbolic but not detected never takes its target with it", async () => {
		const s = seed();
		removeWorktree(s);
		gitIn(s.repo, "update-ref", "-d", ref(s));
		gitIn(s.repo, "symbolic-ref", ref(s), "refs/heads/main");
		const git = wrapGit({
			run: (cwd, args) =>
				cwd === s.repo && args.join(" ") === `symbolic-ref -q ${ref(s)}`
					? { status: 1, stdout: "", stderr: "" }
					: undefined,
		});
		await runAutoRunRemove({ ...s.input, expectHead: s.main, git });
		expect(gitIn(s.repo, "rev-parse", "--verify", "refs/heads/main")).toBe(
			s.main,
		);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("uncommitted tracked change is refused and a commit on the branch then succeeds", async () => {
		const s = seed();
		writeFileSync(path.join(s.wt, "README.md"), "hello\nmore\n");
		expect(reasonOf(await runAutoRunRemove(s.input))).toContain("README.md");
		kept(s);
		gitIn(s.wt, "commit", "--allow-empty", "-m", "after");
	});

	it("untracked file is refused and a commit on the branch then succeeds", async () => {
		const s = seed();
		writeFileSync(path.join(s.wt, "new.txt"), "x");
		expect(reasonOf(await runAutoRunRemove(s.input))).toContain("new.txt");
		kept(s);
		gitIn(s.wt, "commit", "--allow-empty", "-m", "after");
	});

	it("a worktree locked with git worktree lock is refused", async () => {
		const s = seed();
		gitIn(s.repo, "worktree", "lock", s.wt);
		expect(reasonOf(await runAutoRunRemove(s.input))).toContain("locked");
		kept(s);
		gitIn(s.wt, "commit", "--allow-empty", "-m", "after");
	});

	it("a worktree HEAD that resolves to another commit is refused", async () => {
		const s = seed();
		const git = wrapGit({
			run: (cwd, args) =>
				cwd === s.wt && args.join(" ") === "rev-parse --verify HEAD"
					? { status: 0, stdout: `${s.main}\n`, stderr: "" }
					: undefined,
		});
		expect(reasonOf(await runAutoRunRemove({ ...s.input, git }))).toContain(
			`, not ${s.head}`,
		);
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("untracked file with status.showUntrackedFiles=no is refused and keeps its contents", async () => {
		const s = seed();
		gitIn(s.repo, "config", "status.showUntrackedFiles", "no");
		const work = path.join(s.wt, "work");
		writeFileSync(work, "keep");
		reasonOf(await runAutoRunRemove(s.input));
		kept(s);
		expect(readFileSync(work, "utf8")).toBe("keep");
	});

	it("detached HEAD is refused", async () => {
		const s = seed();
		gitIn(s.wt, "checkout", "-q", "--detach");
		reasonOf(await runAutoRunRemove(s.input));
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("worktree switched to another branch is refused", async () => {
		const s = seed();
		gitIn(s.wt, "checkout", "-q", "-b", "other");
		reasonOf(await runAutoRunRemove(s.input));
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("while the holds are prepared, commit --allow-empty, checkout --detach and reset --hard HEAD~1 all fail", async () => {
		const a = bareWorktree();
		gitIn(a.wt, "commit", "-q", "--allow-empty", "-m", "probe");
		gitIn(a.wt, "checkout", "-q", "--detach");
		const b = bareWorktree();
		gitIn(b.wt, "reset", "-q", "--hard", "HEAD~1");

		const s = seed();
		expect(resolveRun(s.name).worktree).toBe(s.wt);
		let calls = 0;
		const attempt = (...args: string[]) =>
			expect(() =>
				execFileSync("git", args, { cwd: s.wt, stdio: "pipe" }),
			).toThrow();
		const result = await runAutoRunRemove({
			...s.input,
			beforeWorktreeRemove: () => {
				calls += 1;
				attempt("commit", "--allow-empty", "-m", "probe");
				attempt("checkout", "--detach");
				attempt("reset", "--hard", "HEAD~1");
				expect(
					gitIn(s.wt, "status", "--porcelain", "--untracked-files=all"),
				).toBe("");
				expect(gitIn(s.wt, "rev-parse", "HEAD")).toBe(s.head);
			},
		});
		expect(calls).toBe(1);
		expectAllRemoved(s, result);
	});

	describe("worktree gone", () => {
		it.each([false, true] as const)(
			"branch at expect-head: removes branch and record (without --exists: %s)",
			async (old) => {
				const s = seed();
				removeWorktree(s);
				const git = old ? withoutExists(real) : real;
				expectAllRemoved(s, await runAutoRunRemove({ ...s.input, git }));
			},
		);

		it.each([false, true] as const)(
			"worktree and branch gone: removes the record whatever expect-head is (without --exists: %s)",
			async (old) => {
				const s = seed();
				removeWorktree(s);
				gitIn(s.repo, "branch", "-D", s.branch);
				const git = old ? withoutExists(real) : real;
				expectAllRemoved(
					s,
					await runAutoRunRemove({
						...s.input,
						expectHead: "0".repeat(40),
						git,
					}),
				);
			},
		);
	});

	it("worktree present and clean, branch deleted beforehand: refused, worktree and record kept", async () => {
		const s = seed({ emptyTree: true });
		gitIn(s.repo, "update-ref", "-d", ref(s));
		expect(
			gitIn(
				s.wt,
				"status",
				"--porcelain",
				"--untracked-files=all",
				"--ignore-submodules=none",
			),
		).toBe("");
		expect(reasonOf(await runAutoRunRemove(s.input))).toContain(
			"is gone but its worktree",
		);
		expect(existsSync(s.wt)).toBe(true);
		expect(readRunRecord(s.runId)).not.toBeNull();
		expect(gitStatus(s.repo, "show-ref", "--exists", ref(s))).toBe(2);
	});

	describe.each([false, true] as const)(
		"branch deleted first: %s",
		(deleted) => {
			function check(s: Seeded, other: string) {
				expect(existsSync(other)).toBe(true);
				if (deleted) expect(readRunRecord(s.runId)).not.toBeNull();
				else keptBranchAndRecord(s);
			}

			it("a moved worktree with an uncommitted change is refused", async () => {
				const s = seed();
				const moved = path.join(s.repo, ".worktrees", "moved");
				gitIn(s.repo, "worktree", "move", s.wt, moved);
				writeFileSync(path.join(moved, "work.txt"), "mine");
				if (deleted) gitIn(s.repo, "update-ref", "-d", ref(s));
				expect(reasonOf(await runAutoRunRemove(s.input))).toContain(moved);
				check(s, moved);
				expect(readFileSync(path.join(moved, "work.txt"), "utf8")).toBe("mine");
			});

			it("the branch checked out in a second worktree while the recorded one is gone is refused", async () => {
				const s = seed();
				removeWorktree(s);
				const other = path.join(s.repo, ".worktrees", "other");
				gitIn(s.repo, "worktree", "add", "-q", other, s.branch);
				if (deleted) {
					gitIn(s.repo, "update-ref", "-d", ref(s));
					expect(gitIn(s.repo, "worktree", "list", "--porcelain")).toContain(
						`branch ${ref(s)}`,
					);
				}
				expect(reasonOf(await runAutoRunRemove(s.input))).toContain(other);
				check(s, other);
			});
		},
	);

	it("a hand-deleted worktree is refused, and succeeds after git worktree prune", async () => {
		const s = seed();
		rmSync(s.wt, { recursive: true });
		const reason = reasonOf(await runAutoRunRemove(s.input));
		expect(reason).toContain("git worktree prune");
		expect(reason).toContain("git worktree repair");
		expect(existsSync(s.wt)).toBe(false);
		keptBranchAndRecord(s);
		gitIn(s.repo, "worktree", "prune");
		expectAllRemoved(s, await runAutoRunRemove(s.input));
	});

	it("an unlisted folder with a file is refused with inspect-first advice", async () => {
		const s = seed();
		removeWorktree(s);
		mkdirSync(s.wt);
		const note = path.join(s.wt, "note");
		writeFileSync(note, "mine");
		const reason = reasonOf(await runAutoRunRemove(s.input));
		expect(reason.endsWith(leftoverAdvice(s.wt, s.head))).toBe(true);
		expect(readFileSync(note, "utf8")).toBe("mine");
		kept(s);
	});

	it("a refusal with no lock beforehand leaves none", async () => {
		const s = seed();
		writeFileSync(path.join(s.wt, "dirty.txt"), "x");
		reasonOf(await runAutoRunRemove(s.input));
		expect(lockFiles(s.repo)).toEqual([]);
		kept(s);
	});

	it("a refusal caused by an existing branch lock leaves that file and adds none", async () => {
		const s = seed();
		const lock = path.join(s.repo, ".git", "refs", "heads", `${s.branch}.lock`);
		writeFileSync(lock, "x");
		reasonOf(await runAutoRunRemove(s.input));
		kept(s);
		expect(lockFiles(s.repo)).toEqual([lock]);
		expect(readFileSync(lock, "utf8")).toBe("x");
	});

	it("a stale HEAD.lock is refused and left in place", async () => {
		const s = seed();
		const lock = path.join(s.repo, ".git", "worktrees", s.name, "HEAD.lock");
		writeFileSync(lock, "");
		reasonOf(await runAutoRunRemove(s.input));
		kept(s);
		expect(lockFiles(s.repo)).toEqual([lock]);
	});

	it("when symref-verify cannot be prepared the run is refused and nothing is removed", async () => {
		const s = seed();
		const git = wrapGit({
			prepareHold: (_cwd, lines) =>
				lines.some((line) => line.startsWith("symref-verify"))
					? Promise.resolve({
							ok: false,
							message: "fatal: unknown command: symref-verify",
						})
					: undefined,
		});
		expect(reasonOf(await runAutoRunRemove({ ...s.input, git }))).toContain(
			"git 2.46",
		);
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it.skipIf(process.getuid?.() === 0)(
		"git worktree remove failing part way exits 1, keeps branch and record, gives inspect-first advice, and a retry after cleanup succeeds",
		async () => {
			const s = seed();
			mkdirSync(path.join(s.wt, "sub"));
			writeFileSync(path.join(s.wt, "sub", "f.txt"), "tracked");
			gitIn(s.wt, "add", "sub");
			gitIn(s.wt, "commit", "-q", "-m", "sub");
			recommit(s);
			const sub = path.join(s.wt, "sub");
			let message = "";
			try {
				chmodSync(sub, 0o555);
				await runAutoRunRemove(s.input).catch((error: Error) => {
					message = error.message;
				});
			} finally {
				chmodSync(sub, 0o755);
			}
			expect(message).toContain("may be partly deleted");
			expect(message).toContain("git:");
			expect(message.endsWith(leftoverAdvice(s.wt, s.head))).toBe(true);
			expect(gitIn(s.repo, "rev-parse", ref(s))).toBe(s.head);
			expect(readRunRecord(s.runId)).not.toBeNull();
			expect(lockFiles(s.repo)).toEqual([]);
			rmSync(s.wt, { recursive: true });
			gitIn(s.repo, "worktree", "prune");
			expectAllRemoved(s, await runAutoRunRemove(s.input));
		},
	);

	it("a file written after the clean check: exit 1, checkout and file intact, no delete or prune advice; retry refuses, then succeeds once the file is gone", async () => {
		const s = seed();
		gitIn(s.repo, "config", "status.showUntrackedFiles", "no");
		const late = path.join(s.wt, "late.txt");
		let message = "";
		await runAutoRunRemove({
			...s.input,
			beforeWorktreeRemove: () => writeFileSync(late, "late"),
		}).catch((error: Error) => {
			message = error.message;
		});
		expect(message).toContain("nothing was deleted");
		expect(message).toContain("contains modified or untracked files");
		expect(message).not.toMatch(
			/\bdelete\b|deleting|--force|prune|remove the folder/i,
		);
		expect(readFileSync(late, "utf8")).toBe("late");
		const listed = gitIn(s.repo, "worktree", "list", "--porcelain");
		expect(listed).toContain(s.wt);
		expect(listed).not.toContain("prunable");
		kept(s);
		expect(lockFiles(s.repo)).toEqual([]);

		reasonOf(await runAutoRunRemove(s.input));
		kept(s);
		rmSync(late);
		expectAllRemoved(s, await runAutoRunRemove(s.input));
	});

	it("a failed branch commit after the worktree is removed throws, and a second call finishes", async () => {
		const s = seed();
		const git = wrapGit({
			prepareHold: async (cwd, lines) => {
				const prepared = await real.prepareHold(cwd, lines);
				if (!prepared.ok || !lines.some((line) => line.startsWith("delete")))
					return prepared;
				return {
					ok: true,
					hold: {
						abort: () => prepared.hold.abort(),
						commit: async () => {
							await prepared.hold.abort();
							return { ok: false, message: "boom" };
						},
					},
				};
			},
		});
		await expect(runAutoRunRemove({ ...s.input, git })).rejects.toThrow(
			"deleting branch",
		);
		expect(existsSync(s.wt)).toBe(false);
		keptBranchAndRecord(s);
		expect(lockFiles(s.repo)).toEqual([]);
		expectAllRemoved(s, await runAutoRunRemove(s.input));
	});

	it.skipIf(process.getuid?.() === 0)(
		"a run folder that cannot be deleted throws after worktree and branch are gone",
		async () => {
			const s = seed();
			const dir = runDir(s.runId);
			await withMode(dir, 0o555, async () => {
				await expect(runAutoRunRemove(s.input)).rejects.toThrow();
			});
			expect(existsSync(s.wt)).toBe(false);
			expect(gitStatus(s.repo, "show-ref", "--exists", ref(s))).toBe(2);
			expect(readRunRecord(s.runId)).not.toBeNull();
			expectAllRemoved(s, await runAutoRunRemove(s.input));
		},
	);

	it.skipIf(process.getuid?.() === 0)(
		"a run folder that can only be deleted in part keeps the record for a retry",
		async () => {
			const s = seed();
			// Named to sort after the record: a plain recursive delete would reach the record first.
			const stuck = path.join(runDir(s.runId), "zz-stuck");
			mkdirSync(stuck);
			writeFileSync(path.join(stuck, "file"), "x");
			await withMode(stuck, 0o555, async () => {
				await expect(runAutoRunRemove(s.input)).rejects.toThrow();
			});
			expect(readRunRecord(s.runId)).not.toBeNull();
			expect(deriveRunState(observeRun(s.runId, s.input))).toBe("done");
			expectAllRemoved(s, await runAutoRunRemove(s.input));
		},
	);

	it.skipIf(process.getuid?.() === 0)(
		"a run folder whose parent cannot be written throws and keeps the record for a retry",
		async () => {
			const s = seed();
			const dir = runDir(s.runId);
			await withMode(path.dirname(dir), 0o555, async () => {
				await expect(runAutoRunRemove(s.input)).rejects.toThrow();
			});
			expect(readRunRecord(s.runId)).not.toBeNull();
			expect(deriveRunState(observeRun(s.runId, s.input))).toBe("done");
			expectAllRemoved(s, await runAutoRunRemove(s.input));
		},
	);

	it("git repository variables in the environment do not redirect the removal", async () => {
		const s = seed();
		removeWorktree(s);
		const clone = path.join(root, "clone");
		gitIn(root, "clone", "-q", s.repo, clone);
		gitIn(clone, "branch", s.branch, s.head);
		const saved = {
			dir: process.env.GIT_DIR,
			index: process.env.GIT_INDEX_FILE,
		};
		process.env.GIT_DIR = path.join(clone, ".git");
		process.env.GIT_INDEX_FILE = path.join(clone, ".git", "index");
		let result: RemoveResult;
		try {
			result = await runAutoRunRemove(s.input);
		} finally {
			for (const [key, value] of [
				["GIT_DIR", saved.dir],
				["GIT_INDEX_FILE", saved.index],
			] as const) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
		expect(gitIn(clone, "rev-parse", "--verify", ref(s))).toBe(s.head);
		expectAllRemoved(s, result);
	});

	it("a run whose worktree and branch a newer run also records is refused until the newer run is removed", async () => {
		const s = seed();
		const older = readRunRecord(s.runId)!;
		const newerId = "ar_20261129130000_fff";
		writeRunRecord({
			...older,
			runId: newerId,
			createdAt: new Date(Date.parse(older.createdAt) + 60_000).toISOString(),
		});
		const reason = reasonOf(
			await runAutoRunRemove({ ...s.input, run: s.runId }),
		);
		expect(reason).toContain(newerId);
		expect(reason).toContain("Nothing was removed.");
		kept(s);
		expect(readRunRecord(newerId)).not.toBeNull();
		expect(lockFiles(s.repo)).toEqual([]);

		const newer = await runAutoRunRemove({ ...s.input, run: newerId });
		expect(newer.outcome).toBe("removed");
		expect(existsSync(s.wt)).toBe(false);
		expect(readRunRecord(newerId)).toBeNull();
		expect(readRunRecord(s.runId)).not.toBeNull();
		expectAllRemoved(s, await runAutoRunRemove({ ...s.input, run: s.runId }));
	});

	it("an older run on the same worktree and branch does not block the newest one", async () => {
		const s = seed();
		const newest = readRunRecord(s.runId)!;
		const olderId = "ar_20261129110000_eee";
		writeRunRecord({
			...newest,
			runId: olderId,
			createdAt: new Date(Date.parse(newest.createdAt) - 60_000).toISOString(),
		});
		const result = await runAutoRunRemove({ ...s.input, run: s.runId });
		expect(readRunRecord(olderId)).not.toBeNull();
		expectAllRemoved(s, result);
	});

	it("the branch checked out in a second worktree while the recorded one is present is refused", async () => {
		const s = seed();
		const other = path.join(s.repo, ".worktrees", "other");
		gitIn(s.repo, "worktree", "add", "-q", "--force", other, s.branch);
		writeFileSync(path.join(other, "work.txt"), "mine");
		expect(reasonOf(await runAutoRunRemove(s.input))).toContain(other);
		kept(s);
		expect(gitIn(other, "rev-parse", "--verify", "HEAD")).toBe(s.head);
		expect(readFileSync(path.join(other, "work.txt"), "utf8")).toBe("mine");
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it.skipIf(process.getuid?.() === 0)(
		"a recorded path that cannot be inspected is refused",
		async () => {
			const s = seed();
			removeWorktree(s);
			mkdirSync(s.wt);
			const note = path.join(s.wt, "note");
			writeFileSync(note, "mine");
			await withMode(path.dirname(s.wt), 0o000, async () => {
				const reason = reasonOf(await runAutoRunRemove(s.input));
				expect(reason).toContain("could not be inspected");
				expect(reason).toContain("Nothing was removed.");
			});
			expect(readFileSync(note, "utf8")).toBe("mine");
			keptBranchAndRecord(s);
			expect(lockFiles(s.repo)).toEqual([]);
		},
	);

	it("a status listing larger than the output buffer is a refusal, not an error", async () => {
		const s = seed();
		const long = "u".repeat(200);
		for (let i = 0; i < 5200; i += 1) {
			writeFileSync(path.join(s.wt, `${long}-${i}`), "");
		}
		const reason = reasonOf(await runAutoRunRemove(s.input));
		expect(reason).toContain("has uncommitted changes or untracked files");
		expect(reason).toContain(`?? ${long}-`);
		expect(reason.length).toBeLessThan(20_000);
		kept(s);
		expect(existsSync(path.join(s.wt, `${long}-5199`))).toBe(true);
		expect(lockFiles(s.repo)).toEqual([]);
	});

	it("an abbreviated or symbolic expect-head throws before anything is touched", async () => {
		const s = seed();
		for (const bad of [s.head.slice(0, 7), "main"]) {
			await expect(
				runAutoRunRemove({ ...s.input, expectHead: bad }),
			).rejects.toThrow("full commit id");
			kept(s);
		}
		removeWorktree(s);
		for (const bad of [s.head.slice(0, 7), "main"]) {
			await expect(
				runAutoRunRemove({ ...s.input, expectHead: bad }),
			).rejects.toThrow("full commit id");
			keptBranchAndRecord(s);
		}
	});

	it("a run whose repository is gone throws and keeps the record", async () => {
		const s = seed();
		rmSync(s.repo, { recursive: true, force: true });
		await expect(runAutoRunRemove(s.input)).rejects.toThrow(
			"could not be started",
		);
		expect(readRunRecord(s.runId)).not.toBeNull();
	});
});
