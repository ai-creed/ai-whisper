# `whisper auto-run remove` — Design

**Date:** 2026-12-21
**Status:** Approved by the operator for an auto-run (2026-12-21). Calls marked **(my call)** were made by the author and were not discussed.
**Extends:** `2026-11-29-auto-run-design.md`, `2026-12-10-auto-run-json-output-design.md`.
**Canonical copy:** `~/.ai-pref-nsync/local-docs/ai-whisper/specs/2026-12-21-auto-run-remove-design.md`
**Repo mirror:** `docs/superpowers/specs/2026-12-21-auto-run-remove-design.md`

---

## Goal and why

A finished auto-run leaves three things behind: its git worktree, its local branch and whisper's record of the run. `whisper auto-run stop` keeps all three on purpose. Nothing removes them, so they pile up, and whoever deletes the worktree with plain git leaves a record in `whisper auto-run list` that points at a folder that is gone.

desmondos, the coding factory that starts one auto-run per issue, calls `whisper auto-run remove <run> --expect-head <sha> --json` after it merges a run's pull request. The command does not exist, so every merged run is reported as "left to clean up" and is removed by hand. The contract desmondos was built and tested against is fixed in `desmondos: docs/specs/2026-12-13-gate-and-merge-design.md` ("Needed from ai-whisper"). This design implements that contract. Where this document and that section differ, that section wins and the difference is a defect of this document.

The command must never delete work. A caller names the commit it believes the branch is at; the command removes the run only while the worktree is clean, on the run's branch, and the branch is at exactly that commit, and it holds both locked while it checks and removes.

## Non-goals

- Removing anything on a remote. The caller deletes the remote branch.
- Removing a run that is not `done` or `canceled`. `stop` it first.
- A `--force` flag, or any way to remove a worktree with uncommitted changes.
- Removing several runs in one call, or by a filter.
- A change to `stop`, `list`, `start` or any other auto-run command, to run states, or to the supervisor skill `ai-whisper-auto-run`. A supervising agent still never removes a run on its own.
- Deleting the run's rows in the state database **(my call)**: other commands do not need them gone, and they are not part of the contract.

## Anti-goals

- Deleting a commit, a branch or a file that the caller did not account for. When in doubt the command refuses and removes nothing.
- Deleting any ref other than `refs/heads/<branch>` itself. A run branch that is a symbolic ref to another branch must never take that branch with it.
- A refusal that looks like an error, or an error that looks like a refusal. Exit status 3 means "refused, nothing was removed" and nothing else. Once the command has started something that can delete, a failure is an error, never a refusal.

## Behavior

### The command

```
whisper auto-run remove <run> --expect-head <sha> [--json] [--pretty]
```

- `<run>` is a run id or name, resolved as the other auto-run commands resolve it.
- `--expect-head` is required **(my call)**: the full commit id the run's branch must be at. A person can pass `$(git rev-parse <branch>)`. Without it the command fails as commander fails a missing required option.
- It can be run from any folder; it works on the repository and worktree in the run's record.

### What it removes

In this order:

1. the run's worktree, with `git worktree remove` and no `--force`;
2. the run's local branch, also when it is not an ancestor of the default branch (the case after a squash merge);
3. whisper's record of the run: the run's folder under the auto-runs state folder, so the run no longer appears in `whisper auto-run list` **(my call: the whole folder, timeline and mount logs included)**.

### Which combinations it accepts

The branch is **present** when `refs/heads/<branch>` exists, and **gone** when it does not.

The worktree's state is read from `git worktree list --porcelain`, run in the repository root, and from the folder in the run's record. Paths are compared after resolving symbolic links.

- **Present**: git lists a worktree at the recorded folder and does not mark it `prunable`.
- **Gone**: git lists no worktree at the recorded folder, no listed worktree has `refs/heads/<branch>` checked out, and nothing exists at the recorded folder.
- **Anything else is unclear**, and the command refuses. The cases are: another listed worktree has the branch checked out (this is what `git worktree move` leaves, and what a second checkout of the branch looks like); git lists the worktree as `prunable` because its folder is missing (git cannot tell a folder deleted by hand from one moved by hand); a folder exists at the recorded path that git does not list (what a failed `git worktree remove` can leave, and also what any unrelated folder created there looks like); the recorded path cannot be inspected, for example because a parent folder denies access (only "no such file" proves that nothing is there). A second checkout of the branch is unclear also when the recorded worktree is still listed: `git worktree add --force` allows it. The reason names the case and what to do. For a moved or second checkout it names the other folder. For `prunable` it says `git worktree prune` if the operator knows the folder was deleted, `git worktree repair` if it was moved. For an unlisted folder it follows the rule under "Advice the command gives about leftover folders" below; it never simply says to delete the folder.

| Worktree | Branch | What the command does |
| --- | --- | --- |
| present | present | all the checks below, then removes all three |
| gone | present | checks the branch, then removes the branch and the record |
| gone | gone | removes the record; `--expect-head` is compared with nothing |
| present | gone | refuses. The worktree's `HEAD` cannot resolve to `--expect-head`, so the check the contract requires cannot pass |
| unclear | either | refuses |

The second and third rows are what make a repeated call finish a removal that was killed or failed part way: the command always removes the worktree before the branch, and the branch before the record.

### The checks, and the locks that make them hold

The command refuses unless all of these are true:

- the run exists;
- its state, derived as `list` derives it, is `done` or `canceled`;
- its host is not alive **(my call)**;
- the worktree and the branch are in one of the three accepted combinations above;
- if the branch is present, it is not a symbolic ref, and it is at `--expect-head`;
- if the worktree is present, its `HEAD` is the symbolic ref of the run's branch and resolves to `--expect-head`, the worktree is not locked with `git worktree lock`, and it is clean. "Clean" means `git status --porcelain --untracked-files=all --ignore-submodules=none`, run in the worktree, prints nothing. This is the check `git worktree remove` makes, with one difference: untracked files always count, whatever `status.showUntrackedFiles` is set to. With that setting at `no`, git's own check does not see an untracked file and deletes it with the worktree. Files git ignores do not count and are deleted with the worktree.

Checking and then removing would leave a gap in which a commit, a checkout or a reset could land. The command closes it by holding git's own locks:

1. If the branch is present: refuse if `git symbolic-ref -q refs/heads/<branch>` succeeds. Otherwise start `git update-ref --stdin` in the repository root and send `start`, `option no-deref`, `delete refs/heads/<branch> <expect-head>`, `prepare`. A prepared delete holds the branch locked and fails if the branch is at another commit. `option no-deref` makes the delete act on `refs/heads/<branch>` itself even if it became a symbolic ref after the check; without it git follows the symbolic ref and deletes its target. With the hold prepared, check once more that the branch is not a symbolic ref.
2. Read the worktree's state as described above. Refuse if it is unclear, or if it is present and the branch is gone.
3. If the worktree is present: start a second `git update-ref --stdin` in the worktree and send `start`, `option no-deref`, `symref-verify HEAD refs/heads/<branch>`, `prepare`. This holds the worktree's own `HEAD` locked while it is the symbolic ref of the branch. It has to be a second transaction: git refuses to hold `HEAD` and the ref it points at in one.
4. With both held, check that the worktree's `HEAD` is that symbolic ref and resolves to `--expect-head`, that the worktree is not locked, and that it is clean, with `--untracked-files=all` given explicitly as above.
5. Run `git -c status.showUntrackedFiles=all worktree remove <worktree>` from the repository root, without `--force`. The `-c` reaches the status check git runs inside the removal, so a file that appears after step 4 is also seen there under any configuration.
6. Send `abort` to the `HEAD` transaction (its ref went with the worktree), then `commit` to the delete.
7. Delete the run's folder.

Each transaction answers `start: ok` and `prepare: ok` on standard output; anything else is a failed hold.

**Step 5 is the line between a refusal and an error.** Nothing before it can delete anything. On any failed check or failed hold in steps 1 to 4, the command sends `abort` to every transaction it holds, newest first, and refuses with exit status 3. From step 5 on, no failure is a refusal.

If `git worktree remove` fails in step 5, the command cannot prove that nothing was deleted: git can fail after it has deleted part of the folder and its own registration of the worktree (a folder it has no permission to delete does this). So the command sends `abort` to both transactions, ignoring a failure to abort the `HEAD` transaction whose lock may have gone with the registration, keeps the branch and the record, and exits with status 1. It then reads git's worktree list once more, only to choose what the message says:

- **Git still lists the worktree and does not mark it `prunable`.** Git refused before it deleted anything, typically because a file was written after step 4. The checkout is intact and may hold new work. The message carries git's text, says that nothing was deleted, and says to resolve what git reported (commit, move away or discard the change, by the operator's own decision) and call the command again. It says nothing about deleting the folder or pruning.
- **Anything else.** The worktree may be partly deleted. The message carries git's text, says that the branch still holds every commit, and follows the rule below.

### Advice the command gives about leftover folders

A folder at the recorded path that git does not list is not known to be disposable. It can be the remains of a failed removal, it can hold a file written after the clean check, and it can be an unrelated folder someone created there. The command never deletes it and never tells the operator to delete it unseen. Both the step 5 error and the "unlisted folder" refusal say, in this order:

1. look at what is in the folder. Files that are part of the commit `--expect-head` (`git ls-tree -r --name-only <expect-head>` lists them) and files git ignores are what a removal would have deleted anyway; anything else is unaccounted work;
2. move anything unaccounted, or anything the operator wants to keep, out of the folder;
3. only then delete the folder, run `git worktree prune` if git still lists the worktree as `prunable`, and call the command again.

The message names the folder and the commit. After step 3 the next call finds the worktree gone and the branch present, and finishes.

`symref-verify` needs git 2.46 or later. With an older git the hold in step 3 cannot be prepared, and the command refuses.

What the locks do not cover:

- A file written into the worktree after git's own check inside `git worktree remove` has passed, while git is deleting the folder. It is deleted with the worktree; this is the gap the contract names. A file written earlier, between step 4 and git's own check, makes git refuse: the command exits 1 with the checkout intact, as described above. A commit, checkout, switch or reset made meanwhile is refused by git, because of the locks.
- A new checkout of the branch in another worktree, made after step 2 read git's list. The window is the few git calls between step 2 and step 6.

### Output and exit status

| Outcome | Exit | Standard output | Standard error |
| --- | --- | --- | --- |
| Removed | 0 | text: `Removed auto-run <name>: worktree <path>, branch <branch>.`; with `--json`: the object below | empty |
| Refused | 3 | empty | one reason, in plain words |
| Error | 1 | empty | the message |

With `--json`, on success, one line:

```json
{"schemaVersion":1,"id":"ar_20261221081225_d337958f","name":"f-piirax-36","removed":true}
```

`--pretty` behaves as it does on `list` and `start`, and is an error without `--json`, checked before anything is removed.

Refusals, each with exit status 3, each decided before step 5, so nothing was removed:

- the run is unknown;
- the run is not `done` or `canceled`, or its host is alive (the reason names the state);
- the branch is a symbolic ref, is not at `--expect-head`, or its lock cannot be taken;
- the worktree's state is unclear: the branch is checked out in another worktree, git lists the worktree as `prunable`, an unlisted folder is at the recorded path, or the recorded path cannot be inspected;
- a newer run records the same worktree or the same branch in the same repository. This happens when a finished run's worktree and branch were cleaned up by hand and its name was started again. The newest record owns them; the reason names that run, and the older record can be removed once the newer run has been;
- the worktree is present and the branch is gone;
- the worktree is not on the run's branch at `--expect-head`, or its `HEAD` cannot be held (git older than 2.46 included);
- the worktree is locked, or has uncommitted changes or untracked files, also when `status.showUntrackedFiles` is `no`. The reason includes what `git status` printed, cut to its first lines when the listing is long; a listing too large to read whole is still this refusal.

Every git call runs in the recorded repository or worktree with git's repository variables (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and the others `git rev-parse --local-env-vars` lists, and `GIT_NAMESPACE`) removed from its environment, so a caller's environment cannot aim the removal at another repository.

Errors, each with exit status 1:

- `git worktree remove` fails in step 5, as described above. Either the checkout is intact, or part of it may be gone; the message says which. The branch and the record are kept;
- the delete of the branch fails to commit after the worktree was removed. The branch and the record are kept;
- the run's folder fails to delete after the worktree and the branch were removed. The folder's other contents are deleted before `run.json` and `events.jsonl`, and the folder is moved aside (to `.removing-<run id>` next to it) before those two go, so a failure leaves the run listed and the call can be repeated;
- a git that cannot be started, or any other unexpected failure.

After an error the command can be run again, in the first case after the operator has done what the message says.

### What a killed removal leaves

A removal killed while it holds the locks can leave `refs/heads/<branch>.lock`, `.git/packed-refs.lock` or `.git/worktrees/<name>/HEAD.lock`. Each makes later removals refuse with git's text until the operator deletes the file. Nothing is lost. The command does not clean these up.

The same holds for a lock file that something else left: the command refuses because it cannot take the hold, and leaves that file where it is. A removal that ends on its own, with any exit status, leaves no lock file that it created.

A removal killed in its last step, after the worktree and the branch are gone, can leave a folder `.removing-<run id>` in the auto-runs folder holding at most `run.json` and `events.jsonl`. The run is no longer listed and the folder can be deleted by hand.

The newer-run check of the refusal list below runs after step 1, under the branch hold, so no new run can take the branch while it is asked.

### Documents

- `docs/auto-run-json-contract.md` gains a section for `remove --json`: the object, the three exit statuses, and that exit status 3 is a refusal that removed nothing. `schemaVersion` stays 1; a new command is an addition.
- The places that list the auto-run commands (README, `docs/workflows.md` or wherever `stop` is described today) gain `remove`, with the sentence that `stop` keeps the worktree and `remove` deletes it.
- `CHANGELOG.md`, under Unreleased.

## Decision log

| # | Decision | Options | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | The shape of the command | As desmondos calls it; something else | As desmondos calls it | The caller is built and tested against it; that spec names this repo as the place the shape is decided, and nothing argues for another |
| 2 | Is `--expect-head` required | Required; optional, defaulting to the branch's current head | Required (my call) | An optional one makes the unsafe form the short form. A person can pass the head in one substitution |
| 3 | What "the record" is | The whole run folder; only `run.json`; a `removed` mark | The whole folder (my call) | The run must leave `list`; logs of a removed run have no reader, and a mark would need every reader to learn it |
| 4 | A run whose host is alive | Refuse; stop it and go on | Refuse (my call) | Removing is not stopping; a live host means the run is not over |
| 5 | State database rows | Leave; delete | Leave (my call) | Not in the contract, and no command needs them gone |
| 6 | A run branch that is a symbolic ref | Refuse; delete the symbolic ref alone | Refuse, and send `option no-deref` anyway (review finding) | A plain delete follows the symbolic ref and deletes its target. Refusing keeps an odd repository untouched; `no-deref` covers a ref that turns symbolic after the check |
| 7 | `git worktree remove` fails | Exit 3 with git's message; exit 1 | Exit 1, after the command's own clean and lock checks refused what they could with exit 3 (review finding) | Git can fail after deleting part of the folder, so its failure cannot promise that nothing was removed |
| 11 | How untracked files are detected | Git's default status; force `--untracked-files=all` | Force it, in the command's check and with `-c` on the removal (review finding) | With `status.showUntrackedFiles=no` git's own check misses an untracked file and deletes it |
| 12 | What the command says about a leftover or unlisted folder | "Delete it"; inspect, keep unknown files, then delete | Inspect first (review finding) | The folder can hold a file written after the clean check, or be unrelated to the run. Advice to delete it unseen would lose that work |
| 8 | How "the worktree is gone" is decided | The recorded folder is missing; git's worktree list plus the folder | Git's list plus the folder (review finding) | A moved worktree has no folder at the recorded path and may hold uncommitted work |
| 9 | A worktree git lists as `prunable` | Treat as gone; refuse | Refuse (my call) | Git reports a folder deleted by hand and one moved by hand the same way. The operator knows which; one `git worktree prune` settles it |
| 10 | Worktree present, branch gone | Remove the worktree and record; refuse | Refuse (review finding) | The contract requires the worktree's `HEAD` to resolve to `--expect-head`, which it cannot. The command never produces this state itself, so no retry depends on it |

## Acceptance criteria

Each is a test. Tests use temporary git repositories and whisper's test state folder, never a real run.

1. A `done` run with a clean worktree on its branch at `--expect-head` is removed: the worktree folder, `refs/heads/<branch>` and the run's folder are gone, `list` no longer shows it, exit 0.
2. The same for a `canceled` run.
3. The branch is deleted when it is not an ancestor of the default branch.
4. `--json` prints exactly `schemaVersion`, `id`, `name`, `removed: true` on one line; `--pretty` indents it; `--pretty` without `--json` fails before anything is removed.
5. Unknown run: exit 3, nothing removed.
6. A run that is `running`, `halted`, `parked`, `pair_lost`, `stalled`, `starting`, `limit_wait` or `setup_failed`: exit 3, nothing removed, the reason names the state.
7. A `done` run whose host is alive: exit 3, nothing removed.
8. Branch at another commit than `--expect-head`: exit 3, worktree, branch and record all still there. A run branch that is a symbolic ref to another branch whose commit is `--expect-head`, with the worktree gone: exit 3, and both the symbolic ref and the other branch still exist.
9. Worktree with an uncommitted change to a tracked file, and one with an untracked file: exit 3, all three still there, the branch not locked afterwards (a commit on it succeeds). A worktree locked with `git worktree lock`: the same. A worktree with a non-ignored untracked file in a repository where `status.showUntrackedFiles` is `no`: exit 3, all three still there, and the file still has its contents.
10. Worktree with a detached `HEAD`, and one switched to another branch: exit 3, all three still there.
11. While the command holds its locks and has passed its checks, `git commit`, `git checkout --detach` and `git reset --hard HEAD~1` run in the worktree all fail. (A test hook or an injected step between check and removal is the builder's to design.)
12. Worktree gone, branch at `--expect-head`: branch and record removed, exit 0. Worktree and branch both gone: record removed, exit 0.
13. After any refusal, the lock files under the repository's git folder are exactly those that were there before the call. Two cases are tested: a refusal with no lock file beforehand leaves none, and a refusal caused by a `refs/heads/<branch>.lock` created beforehand leaves that file and adds none.
14. With a git older than 2.46 (simulated), a run that has a worktree is refused with exit 3 and nothing is removed.
15. A failure after the worktree was removed (the branch delete fails) exits 1, not 3, and a second call finishes the removal.
16. The command works when run from a folder outside the repository.
17. `stop`, `list`, `start` and the other commands behave as before: their existing tests pass unchanged.
18. Worktree present and clean, branch deleted beforehand: exit 3, the worktree folder and the record still there.
19. Worktree moved with `git worktree move` and then given an uncommitted change at the new folder: exit 3, the moved worktree, its change, the branch and the record all still there. The same exit 3 when the branch is checked out in a second worktree while the recorded one is gone.
20. Worktree folder deleted by hand, so that git lists it as `prunable`: exit 3, branch and record still there; after `git worktree prune` a second call exits 0. A folder at the recorded path that git does not list, holding a file: exit 3, the folder, the file's contents, the branch and the record still there, and the reason tells the operator to inspect the folder and keep unknown files before deleting it. It does not tell them to delete it outright.
21. `git worktree remove` failing in step 5, two cases. (a) A real partial deletion (for example a tracked subfolder without write permission, or an injected failure after part of the folder is gone): exit 1, not 3, the branch still at `--expect-head`, the record still there, no lock file created by the call left behind, and the message gives the inspect-first advice. After the leftover folder is deleted and, if needed, `git worktree prune` is run, a second call exits 0. (b) A file written into the worktree after the clean check and before the removal (through the same hook as criterion 11): exit 1, the whole checkout and the new file's contents still there, git still lists the worktree, and the message says nothing was deleted and does not mention deleting the folder or pruning. A second call with the file still there exits 3; after the file is removed it exits 0.

## Verification

- The repo's CI commands, as `.github/workflows/ci.yml` runs them, are green.
- By hand, once, recorded in the pull request or the handback: start a throwaway `quick-task` auto-run in a scratch repository, let it finish or `stop` it, run `whisper auto-run remove <name> --expect-head $(git rev-parse <branch>)`, and confirm the worktree, the branch and the `list` entry are gone. Then repeat with an uncommitted change in the worktree and confirm exit status 3 with everything kept.
- desmondos needs no change: its `whisper` module already sends this call and reads this answer.

## Left to the builder

- Where the code lives (`commands/auto-run/remove.ts` beside `stop.ts` is the obvious place) and how git is run and injected for tests.
- How the two `update-ref --stdin` processes are driven and read, and their timeouts.
- The exact refusal and error texts, within "one reason, in plain words" and what this document says each must name.
- How criterion 11 is made testable.
- Which document files list the auto-run commands today.
