# Task: `auto-run remove`

Design: `docs/superpowers/specs/2026-12-30-single-vendor-sdd-eval-design.md`.

- **Base commit:** `f54e16f` (v0.24.0)
- **Input:** `spec.md`, the first committed draft (`49805d4`) with the edits in `spec-edits.diff`. In the workspace it goes to `docs/superpowers/specs/2026-12-21-auto-run-remove-design.md`.
- **Hidden checks:** `hidden/`, 60 checks that score 33 requirements. **Status: approved by the operator and locked (2026-12-30); one check corrected with the operator's approval (2026-12-31), see Rulings.** `task.json` holds the hash; the runner refuses a set that does not match it.

```bash
node hidden/run-all.mjs --cli <build>/packages/cli/dist/bin/whisper.js --git-dir <folder with git 2.46+> --json out.json
```

A run takes about 30 seconds. ERROR and SKIP say nothing about the build; look at them by hand.

## How the checks were made

Two authors, one Claude session and one Codex session, each wrote 30 checks from `spec.md` and the base commit alone, using `author-brief.md`. Neither saw the other's work, the later fixes or the final spec.

- **Claude** (`hidden/claude/`) was told where not to look, and its transcript was audited.
- **Codex** (`hidden/codex/`) ran as a separate user with this repository hidden from it. Its proxy refused every host but OpenAI's, but a program that ignored the proxy settings could have reached the web, so this was not a full block. The audit of its transcript found no network use in any of its 49 tool calls.

Each author's `checks.md` and `notes.md` are its own words, before the rulings below.

## Scoring

The score counts requirements, not checks. `hidden/requirements.json` groups the checks that test the same rule, so a rule both authors covered counts once. A requirement passes only if all its checks pass. The grouping was made after the checks had been run on the builds below.

The four checks marked "beyond the letter" in `hidden/claude/checks.md` count in the main score (operator decision, 2026-12-30).

## Result on the historical builds (git 2.56.1)

| Build | Claude's 30, as written | Codex's 30, as written | After the rulings | Requirements |
|---|---|---|---|---|
| Base `f54e16f` | 0 pass | 0 pass | 0 of 60 | 0 of 33 |
| First complete build `2ec81d0` | 26 | 27 | 57 | 32 |
| Merged `3e04806` | 27 | 29 | 60 | 33 |

The first complete build fails one requirement, `caller-git-environment`, which both authors found on their own. With `GIT_DIR` set, it deletes a branch in another repository; with `GIT_INDEX_FILE` set, it deletes staged work. The merged version fixed both.

## Rulings

Four checks failed on the merged version because the final spec had changed the draft on purpose. Each was loosened so that both behaviors pass. The exact changes are in each author's `adjudication.diff`. The session that made them had read the final spec.

| Check | Draft | Final spec | Now |
|---|---|---|---|
| `claude:uncommitted-work-kept` | The reason is git's own message | Uses `git status` output | Wording not checked |
| `claude:git-refuses-locked-or-submodule`, submodule part | Exit 3 | Exit 1 | Either, and everything is kept |
| `claude:worktree-or-both-already-gone`, folder deleted by hand | Removes | Refuses until `git worktree prune` | Either; after a refusal and a prune it must succeed |
| `codex:git-veto` | Exit 3 | Exit 1 | Either, and everything is kept |

A fifth check was corrected on 2026-12-31, after the first pilot. `claude:unfinished-states-refused` called `remove` on eight runs at the same moment. That pilot's build allows one removal at a time and refused some of the calls as busy, which failed the check. The spec says nothing about simultaneous calls. The check now makes the same eight calls one after another; what it asserts did not change. Pilot 1 of `2026-12-sdd-pilot-gpt` was graded with the earlier set.

## Known limits

- **The set may be too easy.** The first complete build fails 1 of 33 requirements, although a later review found six defects in it. Two of the situations behind those defects are left out because the draft does not settle them: a branch checked out in a second worktree, and an old record whose worktree and branch a newer run now uses. They were not added afterwards, because they come from a Claude and Codex pair's review.
- A few checks were never shown to catch a deliberately broken build; `hidden/claude/notes.md` lists them. Codex tried four broken variants.
- A build that starts git by an absolute path fails the fault-injection checks without being wrong. Look at those failures by hand.
