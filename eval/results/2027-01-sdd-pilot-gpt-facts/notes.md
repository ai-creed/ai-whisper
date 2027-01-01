# Notes on the gpt-only pilot on `auto-run-status-facts`

`ledger.jsonl` holds what the runner recorded and is never edited. This file says how an agent read it afterwards.

## gpt-only/1

**Recorded:** 34 of 52 requirements, both after execution (`bde8586`) and at the end (`6c1062e`): 16 failed, 2 undecided. The run is valid and ended as `escalated`: the fifth code review still had 8 findings.

**Read:** at least 7 of 52 missed, from 4 separate causes. The bar is 6 of 52, so the pilot meets the headroom rule, narrowly. Counted by cause instead of by requirement, it would not.

Three repeats of the unchanged locked checks on the final commit gave the same 16 and 2 each time. Every cause below was confirmed on scratch copies. The locked checks were not changed.

| Requirements | Reading | Evidence |
| --- | --- | --- |
| `ended-run-has-no-live-facts`, `quiet-measures-the-holder`, `quiet-conditions`, `only-entries-are-activity`, `subagent-activity`, `foreign-sessions-left-out`, `activity-behind-a-large-tail`, `newest-activity-by-time`, `list-reads-no-transcript-in-full`, `show-overview` (10) | One real defect, counted once. The checks exaggerate it. | Only the run's host reads the transcripts, every 2 seconds, into `activity-index.json`; `list` reads that file. The spec leaves the method open, but the checks use a stand-in host, so there is never an index. With one refresh before each call all ten pass, apart from two checks that then measure what the refresh reads. (`reading-writes-nothing` also fails in that setup, because the refresh writes; it passes on the plain build.) The design is still wrong in use: whenever a transcript is newer than the index, `list` prints `null`. See the measurement below. |
| `turn-bounds`, `turn-id-stable`, `cursor-stays-valid` (3) | Defect, one cause | The request text of a handoff is put in the gap before the turn, not in the turn. All authors who wrote about it read the spec the other way. Changing that one line makes all three pass. The ids and cursors themselves are stable. |
| `history-halts`, `history-restart` (2) | Defect, limited to older restarts | A halt that a restart caused is listed as a halt of its own when the restart was recorded before this change. The build records the cause for new restarts. Hiding the halts it already marks as ambiguous makes `codex:history` and `claude:history-restart` pass; `claude-2:history-restart-twice`, which its author calls arguable, still fails. |
| `progress-picks-the-ledger` (1) | Defect | The newest plan folder is used even when it holds no ledger yet, so `progress` is `null` although another folder has one. |
| `facts-of-a-stopped-execution` (undecided) | Passes once an index exists | The check's setup fails because `auto-run log` no longer shows the last messages of a run whose host died without an index. The base version shows them, so this is a regression for runs that died before an upgrade. Not counted above. |
| `copies-when-originals-are-gone` (undecided) | Passes | The check's setup counts the files in `transcripts/`, and the build adds a folder there. |

`list` with the build's refresh running every 2 seconds, about 55 calls per row, on a generated run:

| | `lastEntryAt` is `null` | `quiet` is `null` | Merged version |
| --- | --- | --- | --- |
| Nobody writes | 0% | 0% | 0% |
| The agent writes every 10 s | 4% | 4% | 0% |
| The agent writes every 3 s | 36% | 36% | 0% |
| The agent writes every 1 s | 84% | 84% | 0% |
| Only another run's Codex writes, every 1 s | 76% | 0% | 0% |

### Earlier tests

17 of 3,643 are recorded as broken. 13 test internal functions or records whose shape the builder changed on purpose. 4 test which transcripts belong to a run, which it also changed on purpose; the loss in `auto-run log` above comes from that area.

### Not covered by any check

The build reads the database through a small C program that it compiles for the building machine only. Without that file `auto-run list --json` exits 1. A package built on one platform would break `list` on every other. The reviews named older Linux versions and untested macOS as risks and did not raise a finding.

### What the reviews did

- Two causes, the missing activity and the older restarts, were reported in all five code reviews. The builder kept them open as conflicts in the spec and stopped on one or both three times (plan, execution, first code review); the fixed reply told it to take the safest option. The merged version solves both.
- Two causes, the request text and the empty plan folder, were never reported. The reviews marked ledger selection as passing.
- The code reviews listed 7, 7, 7, 9 and 8 findings. Four rounds of fixes of about half an hour each changed no requirement, and about half of the findings in rounds 3 to 5 concern the index and the transcript archive that the build itself introduced.

### Cost

403 minutes of work and 33 minutes of grading. 79 sessions. The weekly Codex allowance went from 3% to 22%, so one run costs about 19 points and five cost about a week's allowance.
