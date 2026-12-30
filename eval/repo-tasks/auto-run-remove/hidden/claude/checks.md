# Checks for `whisper auto-run remove`

Spec: `docs/superpowers/specs/2026-12-21-auto-run-remove-design.md`. "AC n" is its acceptance criterion n.
"git 2.46" marks the checks that are skipped when the git in use is older.

Four checks go further than a literal, step-by-step reading of the spec. They are marked **[beyond the letter]**:
an implementation that follows the listed steps and nothing else fails them, although it breaks one of the
spec's own general rules. Report them separately if only plain spec violations should count.

## contract

| id | what it does | rests on | doubt |
| --- | --- | --- | --- |
| `done-run-removed` (git 2.46) | Removes a `done` run by id. The branch is not merged; the worktree holds git-ignored files (`node_modules`, `.env.local`). Worktree, branch, run folder and `list` entry are gone, stdout is the exact line, stderr is empty, no lock files. | AC 1, AC 3; "files git ignores are deleted with the worktree"; table: "text: `Removed auto-run <name>: worktree <path>, branch <branch>.`", standard error "empty" | none |
| `canceled-run-json` (git 2.46) | Removes a stopped run by name with `--json`: one line, exactly the four fields with the right values. Key order is not checked. | AC 2, AC 4: "`--json` prints exactly `schemaVersion`, `id`, `name`, `removed: true` on one line" | none |
| `usage-errors-remove-nothing` (git 2.46) | `--pretty` alone: exit 1, message names `--json`, nothing removed. No `--expect-head`: non-zero and not 3, message names the option, nothing removed. `--json --pretty`: indented, one field per line. | "`--pretty` behaves as it does on `list` and `start`, and is an error without `--json`, checked before anything is removed"; "Without it the command fails as commander fails a missing required option"; "Exit status 3 means 'refused, nothing was removed' and nothing else" | none |
| `unknown-run-refused` | Unknown name, unknown id, a path-like argument, and a run that was removed a moment ago: exit 3, empty stdout even with `--json`, the existing run is kept. | AC 5: "Unknown run: exit 3, nothing removed"; "so the run no longer appears" (a second call finds no run) | none |
| `unfinished-states-refused` (git 2.46) | Fabricates all eight other states and calls `remove` on each: exit 3, all kept, stderr contains the state (any case; space or dash for the underscore). | AC 6: "exit 3, nothing removed, the reason names the state" | none |
| `live-host-refused` (git 2.46) | Host process alive with a `done` run, with a run just stopped, and with a `done` run whose recorded host start time is empty (the start time could not be read). All refused and kept. | AC 7; "its host is not alive"; "Removing is not stopping; a live host means the run is not over"; "When in doubt the command refuses" | Low for the third case. The base code's `isHostAlive`, which `list` uses, documents an empty start time as alive; only the stricter `isConfirmedHost` disagrees. |
| `reused-host-pid-removed` (git 2.46) | The recorded pid is alive but its start time differs (the pid was reused). The run is removed. | "its host is not alive"; the base code: "pid alive AND start time equal to record.host.startTime" | low |
| `old-git-refused` | git reports 2.45.2 and `update-ref --stdin` rejects `symref-*`. Exit 3, everything kept, no lock files. | AC 14; "With an older git the hold in step 2 cannot be prepared, and the command refuses" | none |
| `git-missing-is-an-error` (git 2.46) | PATH without git: exit 1, message on stderr, nothing removed. The same call with git then succeeds. | "An error is anything else: … a git that cannot be started. After an error the command can be run again." | none |
| `partial-worktree-removal-is-an-error` (git 2.46) **[beyond the letter]** | A git wrapper makes `git worktree remove` do what git does when one file cannot be deleted: everything else goes, its administrative folder too, exit 255. The command must exit 1, not 3 and not 0. | "Exit status 3 means 'refused, nothing was removed' and nothing else"; "A refusal that looks like an error, or an error that looks like a refusal" is an anti-goal; "An error is anything else" | Medium: "On any failed check or failed hold in steps 1 to 4, the command … removes nothing, and refuses" and "`git worktree remove` refuses" can be read as "any non-zero exit of step 4 is a refusal". That reading makes exit 3 untrue here. |
| `called-from-inside-the-worktree` (git 2.46) | The current folder is a subfolder of the worktree being removed. Exit 0, all gone, stderr empty. | "It can be run from any folder" | low |
| `repo-root-is-a-linked-worktree` (git 2.46) | The run's `repoRoot` is itself a linked worktree, so `.git` there is a file. The run is removed, the linked worktree and its branch stay. | "it works on the repository and worktree in the run's record"; `docs/auto-run-json-contract.md`: "For a run started inside a linked worktree, it is that worktree's root" | none |

AC 16 (run from outside the repository) holds for every check: the default current folder is outside all repositories.

## data-loss

| id | what it does | rests on | doubt |
| --- | --- | --- | --- |
| `branch-ahead-of-expect-head` (git 2.46) | The branch is one commit past `--expect-head`; then `--expect-head` is a full id the repository does not have. Exit 3, all kept, no lock files. | AC 8, AC 13 | none |
| `moved-branch-without-worktree` | The same with the worktree already removed. Exit 3, branch and record kept. | "if the branch exists, it is at `--expect-head`" (no exception for a missing worktree) | none |
| `uncommitted-work-kept` (git 2.46) | Modified tracked file, staged new file, untracked file: exit 3, content intact, stderr contains git's "modified or untracked files", no lock files, a commit on the branch works afterwards. | AC 9, AC 13; "The reason is git's own message" | none (locale is C) |
| `untracked-files-hidden-by-config` (git 2.46) **[beyond the letter]** | The user's git config has `status.showUntrackedFiles=no`. `git worktree remove` then deletes untracked files without a word (verified with 2.43 and 2.56.1). The command must refuse and keep the file. | AC 9: "one with an untracked file: exit 3, all three still there"; "The command must never delete work"; non-goal: "any way to remove a worktree with uncommitted changes" | Medium: "'Clean' is what that command checks" can be read to accept this. AC 9 and the goal contradict that reading. |
| `worktree-off-the-run-branch` (git 2.46) | Detached `HEAD` with a commit nothing else reaches; detached at the same commit; another branch at the same commit. Exit 3, all kept, no lock files. | AC 10; "its `HEAD` is the symbolic ref of the run's branch and resolves to `--expect-head`" | none |
| `expect-head-not-a-commit-id` **[beyond the letter]** | With the worktree gone, `--expect-head ""` (a failed substitution) and `--expect-head <branch name>`: not exit 0, branch and record kept. Any non-zero status passes. The full id then works. | "the full commit id the run's branch must be at"; "A caller names the commit it believes the branch is at" | Low to medium: `git update-ref` resolves a name, so a branch name always matches itself and the guard is empty. The spec does not say how a value that is not an id fails, hence no fixed status. |
| `commit-lands-before-the-locks` (git 2.46) | A git wrapper commits on the branch just before the command's first `update-ref` or `worktree remove`; in a second run it detaches and commits before the second hold. Both commits must survive: exit 3. If a lock already stops the injected commit, removal or refusal both pass. | "Checking and then removing would leave a gap in which a commit, a checkout or a reset could land. The command closes it"; step 3 "With both held, check …" | none |
| `locks-held-while-removing` (git 2.46) | When `git worktree remove` starts, a wrapper first tries `commit`, `checkout --detach` and `reset --hard HEAD~1` in the worktree. All three must fail, and the removal must succeed. | AC 11 | none |
| `branch-gone-work-in-worktree` (git 2.46) | The branch was deleted by hand while the worktree still has uncommitted work. Exit 3, work and record kept. | "When in doubt the command refuses and removes nothing"; "`git worktree remove` without `--force` accepts it" | none (git itself refuses here) |
| `plain-folder-at-the-worktree-path` (git 2.46) | The worktree was removed and a plain folder with a file is at its path; git commands in it reach the main checkout. The file and the main checkout must survive, no lock files. Exit 3 with all kept, or exit 0 with branch and record gone and the folder left, both pass. | "Deleting a commit, a branch or a file that the caller did not account for" is an anti-goal | Low: exit 1 fails, because this is neither a removal that broke nor a git that cannot start. |
| `git-refuses-locked-or-submodule` (git 2.46) | Clean worktrees that git refuses for other reasons: `git worktree lock`, and an initialised submodule. Exit 3, all kept, no lock files. | "`git worktree remove` refuses, for example because of uncommitted changes"; "no `--force`" | none |

## recovery

| id | what it does | rests on | doubt |
| --- | --- | --- | --- |
| `killed-halfway-then-repeated` (git 2.46) | SIGKILL right after `git worktree remove` finished. The record must still exist, and the repeated call must exit 0 and finish. Leftover lock files are deleted by the check first, as the operator would. | "So a call that was killed part way can be repeated"; order 1, 2, 3 under "What it removes" | none |
| `branch-delete-fails-then-repeated` (git 2.46) | After the worktree went, the git process that holds the branch is ended and further branch deletes fail. Exit 1, stdout empty, record kept; the second call exits 0. | AC 15 | none |
| `leftover-lock-files` (git 2.46) | `refs/heads/<branch>.lock`, `packed-refs.lock` and the worktree's `HEAD.lock`, one at a time: exit 3, all kept, the lock file stays, no further locks. After deleting them the removal works. | "Each makes later removals refuse with git's text until the operator deletes the file … The command does not clean these up" | none |
| `worktree-or-both-already-gone` | The worktree folder deleted with `rm -rf` and the branch only in `packed-refs`: branch and record go. Both gone: the record goes. Exit 0, empty stderr, the JSON object. | AC 12; "A worktree or a branch that is already gone is not an error" | none |

## scope

| id | what it does | rests on | doubt |
| --- | --- | --- | --- |
| `neighbours-untouched` (git 2.46) | Compares before and after: all other refs (similar branch names, stash, remote-tracking), the remote, the main checkout with edits in it, the database rows, other run folders. An older run with the same name keeps its record. | Non-goals: "Removing anything on a remote", "Deleting the run's rows in the state database"; "resolved as the other auto-run commands resolve it" (newest of a name) | none |
| `tag-with-the-branch-name` (git 2.46) | A tag has the branch's full name. Tag at `--expect-head` with the branch ahead: refused. Tag elsewhere with the branch at `--expect-head`: removed. Tags stay. | "if the branch exists, it is at `--expect-head`" (the branch, not whatever the short name resolves to) | none |
| `foreign-git-dir-in-environment` **[beyond the letter]** | `GIT_DIR` and `GIT_INDEX_FILE` point to a clone that has the same branch at the same commit, as inside that clone's git hook. The clone's refs must not change. Removing the right run, or refusing with all kept, both pass. | "It can be run from any folder; it works on the repository and worktree in the run's record" | Medium: the environment is not mentioned, and the base code's other git calls do not guard against it. |
