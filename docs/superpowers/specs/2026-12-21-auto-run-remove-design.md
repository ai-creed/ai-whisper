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
- A refusal that looks like an error, or an error that looks like a refusal. Exit status 3 means "refused, nothing was removed" and nothing else.

## Behavior

### The command

```
whisper auto-run remove <run> --expect-head <sha> [--json] [--pretty]
```

- `<run>` is a run id or name, resolved as the other auto-run commands resolve it.
- `--expect-head` is required **(my call)**: the full commit id the run's branch must be at. A person can pass `$(git rev-parse <branch>)`. Without it the command fails as commander fails a missing required option.
- It can be run from any folder; it works on the repository and worktree in the run's record.

### What it removes

In this order, each only if it still exists:

1. the run's worktree, with `git worktree remove` and no `--force`;
2. the run's local branch, also when it is not an ancestor of the default branch (the case after a squash merge);
3. whisper's record of the run: the run's folder under the auto-runs state folder, so the run no longer appears in `whisper auto-run list` **(my call: the whole folder, timeline and mount logs included)**.

A worktree or a branch that is already gone is not an error: the rest is removed and the command succeeds. So a call that was killed part way can be repeated.

### The checks, and the locks that make them hold

The command refuses unless all of these are true:

- the run exists;
- its state, derived as `list` derives it, is `done` or `canceled`;
- its host is not alive **(my call)**;
- if the branch exists, it is at `--expect-head`;
- if the worktree exists, its `HEAD` is the symbolic ref of the run's branch and resolves to `--expect-head`, and `git worktree remove` without `--force` accepts it. "Clean" is what that command checks: files git ignores are deleted with the worktree.

Checking and then removing would leave a gap in which a commit, a checkout or a reset could land. The command closes it by holding git's own locks:

1. If the branch exists: start `git update-ref --stdin` in the repository root and send `start`, `delete refs/heads/<branch> <expect-head>`, `prepare`. A prepared delete holds the branch locked and fails if the branch is at another commit.
2. If the worktree exists: start a second `git update-ref --stdin` in the worktree and send `start`, `option no-deref`, `symref-verify HEAD refs/heads/<branch>`, `prepare`. This holds the worktree's own `HEAD` locked while it is the symbolic ref of the branch. It has to be a second transaction: git refuses to hold `HEAD` and the ref it points at in one.
3. With both held, check that the worktree's `HEAD` is that symbolic ref and resolves to `--expect-head`.
4. Run `git worktree remove <worktree>` from the repository root, without `--force`.
5. Send `abort` to the `HEAD` transaction (its ref went with the worktree), then `commit` to the delete.
6. Delete the run's folder.

Each transaction answers `start: ok` and `prepare: ok` on standard output; anything else is a failed hold. On any failed check or failed hold in steps 1 to 4, the command sends `abort` to every transaction it holds, newest first, removes nothing, and refuses.

`symref-verify` needs git 2.46 or later. With an older git the hold in step 2 cannot be prepared, and the command refuses.

A file written into the worktree while `git worktree remove` runs is not protected. A commit, checkout, switch or reset made meanwhile is refused by git, because of the locks.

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

Refusals, each with exit status 3 and nothing removed:

- the run is unknown;
- the run is not `done` or `canceled`, or its host is alive (the reason names the state);
- the branch is not at `--expect-head`, or its lock cannot be taken;
- the worktree is not on the run's branch at `--expect-head`, or its `HEAD` cannot be held (git older than 2.46 included);
- `git worktree remove` refuses, for example because of uncommitted changes. The reason is git's own message.

An error is anything else: the delete of the branch failing after the worktree was removed, the run's folder failing to delete, a git that cannot be started. After an error the command can be run again.

### What a killed removal leaves

A removal killed while it holds the locks can leave `refs/heads/<branch>.lock`, `.git/packed-refs.lock` or `.git/worktrees/<name>/HEAD.lock`. Each makes later removals refuse with git's text until the operator deletes the file. Nothing is lost. The command does not clean these up.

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

## Acceptance criteria

Each is a test. Tests use temporary git repositories and whisper's test state folder, never a real run.

1. A `done` run with a clean worktree on its branch at `--expect-head` is removed: the worktree folder, `refs/heads/<branch>` and the run's folder are gone, `list` no longer shows it, exit 0.
2. The same for a `canceled` run.
3. The branch is deleted when it is not an ancestor of the default branch.
4. `--json` prints exactly `schemaVersion`, `id`, `name`, `removed: true` on one line; `--pretty` indents it; `--pretty` without `--json` fails before anything is removed.
5. Unknown run: exit 3, nothing removed.
6. A run that is `running`, `halted`, `parked`, `pair_lost`, `stalled`, `starting`, `limit_wait` or `setup_failed`: exit 3, nothing removed, the reason names the state.
7. A `done` run whose host is alive: exit 3, nothing removed.
8. Branch at another commit than `--expect-head`: exit 3, worktree, branch and record all still there.
9. Worktree with an uncommitted change to a tracked file, and one with an untracked file: exit 3, all three still there, the branch not locked afterwards (a commit on it succeeds).
10. Worktree with a detached `HEAD`, and one switched to another branch: exit 3, all three still there.
11. While the command holds its locks and has passed its checks, `git commit`, `git checkout --detach` and `git reset --hard HEAD~1` run in the worktree all fail. (A test hook or an injected step between check and removal is the builder's to design.)
12. Worktree already gone, branch at `--expect-head`: branch and record removed, exit 0. Branch already gone, worktree clean: worktree and record removed, exit 0. Both gone: record removed, exit 0.
13. After any refusal no `*.lock` file is left under the repository's git folder.
14. With a git older than 2.46 (simulated), a run that has a worktree is refused with exit 3 and nothing is removed.
15. A failure after the worktree was removed (the branch delete fails) exits 1, not 3, and a second call finishes the removal.
16. The command works when run from a folder outside the repository.
17. `stop`, `list`, `start` and the other commands behave as before: their existing tests pass unchanged.

## Verification

- The repo's CI commands, as `.github/workflows/ci.yml` runs them, are green.
- By hand, once, recorded in the pull request or the handback: start a throwaway `quick-task` auto-run in a scratch repository, let it finish or `stop` it, run `whisper auto-run remove <name> --expect-head $(git rev-parse <branch>)`, and confirm the worktree, the branch and the `list` entry are gone. Then repeat with an uncommitted change in the worktree and confirm exit status 3 with everything kept.
- desmondos needs no change: its `whisper` module already sends this call and reads this answer.

## Left to the builder

- Where the code lives (`commands/auto-run/remove.ts` beside `stop.ts` is the obvious place) and how git is run and injected for tests.
- How the two `update-ref --stdin` processes are driven and read, and their timeouts.
- The exact refusal texts, within "one reason, in plain words".
- How criterion 11 is made testable.
- Which document files list the auto-run commands today.
