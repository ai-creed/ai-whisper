# Task: `auto-run` status facts

Design: `docs/superpowers/specs/2026-12-30-single-vendor-sdd-eval-design.md`.

- **Base commit:** `a32ec05`
- **Input:** `spec.md`, the first committed draft (`33f289c`) with the edits in `spec-edits.diff`. In the workspace it goes to `docs/superpowers/specs/2026-12-25-auto-run-status-facts-design.md`.
- **Hidden checks:** `hidden/`, 119 checks that score 52 requirements. **Status: approved by the operator and locked (2027-01-01).** `task.json` holds the hash; the runner refuses a set that does not match it.

```bash
node hidden/run-all.mjs --cli <build>/packages/cli/dist/bin/whisper.js --git-dir <folder with git 2.46+> --json out.json
```

ERROR and SKIP say nothing about the build; look at them by hand.

## How the checks were made

Four authors worked from `spec.md` and the base commit alone.

- **First round** (`author-brief.md`): one Claude session (`hidden/claude`) and one Codex session (`hidden/codex`), 40 checks each. The first complete build passed all 80, which by the design's rule is too weak.
- **Second round** (`author-brief-2.md`): one new Claude session (`hidden/claude-2`) and one new Codex session (`hidden/codex-2`), 20 harder checks each. They also got the first 80 checks as first written, without the rulings below.

The brief for the second round names no known fix. Whoever wrote it had read the list of later fixes, and the areas it suggests looking at (damaged files, late data, very large runs, changes made outside `auto-run`) overlap with some of them. Those fixes come from a Claude and Codex pair's review, so this may favor a cross-vendor arm slightly.

The Claude authors were told where not to look. The Codex authors ran as a separate user with this repository hidden and a proxy that refused every host but OpenAI's; a program that ignored the proxy settings could have reached the web. All four transcripts were audited, and nothing of the finished feature was found in them. Each author's `checks.md` and `notes.md` are its own words, before the rulings.

## Scoring

`hidden/requirements.json` groups the checks that test the same rule, so a rule several authors covered counts once. A requirement passes only if all its checks pass. The grouping was made after the checks had been run on the builds below.

## Result on the historical builds (git 2.56.1)

| Build | claude | codex | claude-2 | codex-2 | Requirements |
|---|---|---|---|---|---|
| Base `a32ec05` | 0 of 40 | 0 of 40 | 0 of 20 | 0 of 19 | 0 of 52 |
| First complete build `6e8d269` | 40 | 40 (38 as written) | 19 | 18 | 51 |
| Merged `a5665cd` | 40 | 40 (38 as written) | 20 | 19 | 52 |

The first complete build fails one requirement, `cursor-and-late-entries`, which both second-round authors found on their own. When an older entry arrives while someone pages through a turn, one of the entries already there is never returned. The merged version fixed it.

## Rulings

The exact changes are in each author's `adjudication.diff`. The session that made them had read the final spec.

| Check | Why it failed on the merged version | Now |
|---|---|---|
| `codex:end-clock` | The draft ends a failed setup at its last event, the final spec at its `setup_failed` event | Either |
| `codex:boundary-entries` | The two specs give a message at the very time of a handoff or handback to different neighbors | Either neighbor |
| `codex-2:pipe-plan` | `list` hangs when the plan file is replaced by a named pipe. This is a real fault of the merged version, but not real use, and most builds would share it | Removed |

## Known limits

- **The set may be too easy.** The first complete build fails 1 of 52 requirements, although 18 fixes followed it. Several of those concern `stateSince`, which the draft does not have, or races. That build also had a clearer spec than a builder gets here.
- **The arguable checks** are named by their authors. The most arguable are `claude-2:history-restart-twice` (whose halt it is when two restarts follow each other), `claude-2:wait-disk-full` (the spec does not mention a record that cannot be written) and one case in `claude:since-end-time` (a canceled run without a workflow). Both finished builds pass them.
- `claude-2:waiters-start-together` depends on a race: a faulty build can pass it by luck.
