# Notes on the check suite

## What the runner must provide

- `node run-checks.mjs --cli <…/packages/cli/dist/bin/whisper.js> --git-dir <folder with git 2.46 or later>`. The build under test must be installed (native `better-sqlite3`).
- Without a git of 2.46 or later, 24 of the 30 checks are SKIP and the exit status is not 0. `--allow-old-git` runs them anyway; that is only useful to see them fail on a build without the command.
- Node 22.13 or later (`node:sqlite` without a flag). A POSIX `sh`, `find`, `grep`, `sleep`. Linux or macOS; only tried on Linux.
- About 15 s on 4 cores for a working build, 9 s for the base build. Everything lives in temporary folders under `$TMPDIR` and is deleted; `--keep` keeps them.
- Status meanings: FAIL is a defect of the command. ERROR means the situation could not be built or the suite itself broke, and says nothing about the build. An ERROR on a real build needs a look by hand.
- `schema.mjs` is the state database schema dumped from the base build (user_version 9). If a build changes the schema, dump it again.

## How runs are fabricated

Real repositories and worktrees, a run folder with `run.json` and `events.jsonl`, and rows in `state.db`. Every check first asks the build's own `auto-run list --json` whether each run reads as the intended state, and reports ERROR if not. All ten states were confirmed this way on the base build.

Faults are injected with a `git` wrapper first on PATH that hands over by `exec`. It finds the subcommand behind global options and ignores extra calls. The injection points are only what the spec fixes: `git update-ref --stdin` and `git worktree remove`. A build that starts git by an absolute path instead of through PATH fails the five injection checks with "never ran …" or "never got as far …", and `old-git-refused` with exit 0; the spec leaves "how git is run" to the builder, so look at that reason by hand before counting it.

## Validation

- Base build with git 2.56.1: 30 FAIL, 0 PASS, 0 SKIP, 0 ERROR. All reasons go back to "unknown command 'remove'".
- A throwaway stand-in written from the spec (not in this folder) passes all 30. Variants of it with one defect each fail the checks meant for them: check-then-remove without locks, no hold on `HEAD`, locks not released, `--force`, record deleted before the branch, raw `--expect-head`, bare pid check, no host check, `GIT_DIR` not cleared, trust in `status.showUntrackedFiles`, every step 4 failure as a refusal.
- Not shown by a variant: `branch-gone-work-in-worktree` (the variant written for it hung and failed by timeout, not by deleting the file), `tag-with-the-branch-name`, `neighbours-untouched`, `git-missing-is-an-error` and the purely positive checks. They fail on the base build and pass with the stand-in.

## Ambiguities and contradictions in the spec

1. **"Branch already gone, worktree clean" cannot happen as written.** AC 12 wants exit 0 for it. But when the branch is deleted, the worktree's `HEAD` points at nothing: it does not resolve to `--expect-head` (a listed condition), and git shows every file as newly added, so `git worktree remove` without `--force` refuses. A detached worktree fails the "symbolic ref" condition. No check asserts AC 12's middle case. `branch-gone-work-in-worktree` covers only the safe side: real uncommitted work is kept.
2. **"Clean" against "never delete work".** "Clean is what that command checks" depends on user configuration: with `status.showUntrackedFiles=no`, git deletes untracked files. AC 9 has no such exception. Kept as `untracked-files-hidden-by-config`, marked.
3. **Failure of `git worktree remove` after it deleted something.** Step 4 calls every failure a refusal; the anti-goal and the output table reserve exit 3 for "nothing was removed". Kept as `partial-worktree-removal-is-an-error`, marked. What the branch and record look like afterwards is not asserted.
4. **What `--expect-head` accepts.** "The full commit id", but no word on an empty value, a name or a short id. The check demands only that an empty value and the branch's own name do not pass as the right commit. Short and upper-case ids are not checked.
5. **Old git and no worktree.** AC 14 limits the refusal to "a run that has a worktree"; "With an older git … the command refuses" sounds general. Only the case with a worktree is checked.
6. **Exit status of a missing `--expect-head`.** Commander exits 1, which the table reserves for errors. The check accepts any non-zero status except 3.
7. **Text output when the worktree or branch was already gone** is not specified. Not checked.
8. **The order of `commit` and `abort`** for the two transactions is fixed, but cannot be told from outside. Not checked.

## Cases rejected

- **Branch checked out somewhere else** (the main checkout or a moved worktree is on the run's branch while the recorded worktree is gone). All listed conditions hold, so the spec says remove; `git branch -d` would refuse. Deleting it leaves that checkout on a branch without commits. Worth a look in a manual review, too open for an automatic verdict.
- **An old `done` record whose worktree path and branch now belong to a newer, running run of the same name.** With the exact current head all conditions hold for the old record. A careful builder would refuse, the spec does not ask for it. With the old head it is the ordinary "branch at another commit".
- **Two removals at the same time.** One may see lock errors, a missing run or a vanished folder. The allowed outcomes are too many for a stable check.
- **Run folder that cannot be deleted** (exit 1). It cannot be produced from outside when the suite runs as root.
- **Files hidden with `skip-worktree` or `assume-unchanged`.** `git status` never shows them; "what that command checks" plainly covers it.
- **A file written while `git worktree remove` runs.** The spec excludes it: "is not protected".
- **A merge or another operation in progress with a clean status.** The spec's conditions hold.
- **Git's administrative entry for a worktree whose folder was deleted by hand.** The spec does not say whether it goes. Not checked.
- **Host never recorded, run stopped within the first minute.** The base code counts such a host as alive for 60 s; whether that applies to `remove` is open.
- **Repository folder deleted or moved.** Refusal, error and "both gone" can all be defended.
- **Repositories with the reftable format.** Lock files differ and the spec speaks only of the files format.
- **Documentation, changelog and existing tests (AC 17).** Not visible to a black-box suite; use the repository's own CI.
