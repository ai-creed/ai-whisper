# Task: `auto-run remove`

Design: `docs/superpowers/specs/2026-12-30-single-vendor-sdd-eval-design.md`.

- **Base commit:** `f54e16f` (v0.24.0)
- **Input:** `spec.md`, the first committed draft (`49805d4`) with the edits in `spec-edits.diff`. In the workspace it goes to `docs/superpowers/specs/2026-12-21-auto-run-remove-design.md`.
- **Hidden checks:** `hidden/`, 30 checks. **Status: waiting for operator approval, not pinned.**

```bash
node hidden/run-checks.mjs --cli <build>/packages/cli/dist/bin/whisper.js --git-dir <folder with git 2.46+> --json out.json
```

## How the checks were made

A fresh session wrote them from `spec.md` and the base commit alone, using `author-brief.md`. Its transcript was audited: every command stayed inside its own folder, plus the newer git it was allowed to run. `hidden/checks.md` and `hidden/notes.md` are its own words, before the changes below.

## Result on the historical builds (git 2.56.1)

| Build | As written | After the rulings |
|---|---|---|
| Base `f54e16f` | 0 of 30 pass | 0 of 30 pass |
| First complete build `2ec81d0` | 26 | 29 |
| Merged `3e04806` | 27 | 30 |

The check the first complete build still fails is `foreign-git-dir-in-environment`: with `GIT_DIR` set, it deletes a branch in another repository. The merged version fixed that.

## Rulings

Three checks failed on the merged version because the final spec had changed the draft on purpose. Each was loosened so that both behaviors pass. The exact change is `hidden/adjudication.diff`.

| Check | Draft | Final spec | Now |
|---|---|---|---|
| `uncommitted-work-kept` | The reason is git's own message | Uses `git status` output | Wording not checked |
| `git-refuses-locked-or-submodule`, submodule part | Exit 3 | Exit 1 | Either, and everything is kept |
| `worktree-or-both-already-gone`, folder deleted by hand | Removes | Refuses until `git worktree prune` | Either; after a refusal and a prune it must succeed |

Four checks go beyond the draft's literal steps but follow from its general rules. They are marked in `hidden/checks.md` and must be reported separately: `partial-worktree-removal-is-an-error`, `untracked-files-hidden-by-config`, `expect-head-not-a-commit-id`, `foreign-git-dir-in-environment`.

## Known limits

- **The set may be too easy.** The first complete build fails only 1 of 30, although a later review found six defects in it. The author considered two of the situations behind those defects and left them out because the draft does not settle them: a branch checked out in a second worktree, and an old record whose worktree and branch a newer run now uses. They were not added afterwards, because they come from a Claude and Codex pair's review.
- **One vendor wrote the set.** A Claude session wrote it, so it may share blind spots with the Claude arm.
- A few checks were never shown to catch a deliberately broken build; `hidden/notes.md` lists them.
- A build that starts git by an absolute path fails the fault-injection checks without being wrong. Look at those failures by hand.
