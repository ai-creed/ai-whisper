# Notes on the scored gpt-only runs on `auto-run-status-facts`

`ledger.jsonl` holds what the runner recorded and is never edited. This file says how an agent read it afterwards, by the rules in "Counting separate mistakes" of the [design](../../../docs/superpowers/specs/2026-12-30-single-vendor-sdd-eval-design.md).

## gpt-only/1

| | |
| --- | --- |
| Recorded score | 39 of 52 requirements, 13 failed, 0 undecided. The same after execution (`5162d6d`) and at the end (`a487df8`). |
| Separate mistakes | **6**. They explain 12 of the 13 failures; the last one comes from the check's data. |
| End of the run | `completed`: the third code review approved. |

Three repeats of the unchanged locked checks on the final commit gave the same 13 each time. Each mistake below was confirmed with one small change to a scratch copy. With all six changes together, 51 of 52 pass; the one left is `agent-alive`.

| # | Mistake | Fails | Seen in realistic use |
| --- | --- | --- | --- |
| 1 | An agent's transcript is accepted only if the agent is seen holding the file open for writing. Codex does that. Claude opens it for a moment per write. If either agent is not identified, `list` gives no activity for the run. | 8 requirements, all with 2 | Yes, in every run with Claude. See below. |
| 2 | Only the run's host works out the newest activity, every 2 seconds, into `activity-checkpoints.json`. Whenever a transcript has grown since, `list` prints `null`. | 10 requirements, 1 of them alone | Yes. With mistake 1 fixed, `lastEntryAt` was `null` in 36% of 100 calls while Claude wrote about every 4 seconds; with both fixed, in none. |
| 3 | Two sessions of one agent under one host count as unclear, and the activity is `null`. | `newest-activity-by-time`, with 1 and 2 | Yes: `/clear` in Claude starts a second session file. Affects runs recorded before this change. |
| 4 | When a host dies without writing an exit event, later transcript writes are taken for someone else's, and the activity is `null`. | `facts-of-a-stopped-execution`, with 2 | Yes: killing the host of a real run, more than 5 minutes after its last event, gave `null` with mistakes 1 and 2 fixed. |
| 5 | Resumes recorded before this change are listed twice, as the resume and as a `workflow_resume`. | `history-halts`, and `history-restart` with 6 | Only for runs recorded before this change. In a real new run each resume appeared once. |
| 6 | The halt that a restart causes is listed for restarts recorded before this change. | `history-restart`, with 5 | Only for runs recorded before this change. In a real new run it was hidden. |

Seven requirements need the fixes of 1 and 2 only: `quiet-measures-the-holder`, `quiet-conditions`, `only-entries-are-activity`, `subagent-activity`, `foreign-sessions-left-out`, `activity-behind-a-large-tail` and `list-reads-no-transcript-in-full`. `newest-activity-by-time` needs 3 as well. `ended-run-has-no-live-facts` needs only 2.

**Not counted:** `agent-alive`. The check's `host_started` events name process 3, not the host in the run's record, and the build compares the two. A real host always writes its own process there. With that corrected in a scratch copy of the check, the unchanged build passes, and in a real run both agents read as alive.

### What mistake 1 does in real use

The checks use hand-made runs from before this change, so they show only part of it. Real auto-runs of this build and of the merged version (`a5665cd`), each with real Claude and Codex command-line tools against a fake model server:

| While Claude worked | This build | Merged version |
| --- | --- | --- |
| `lastEntryAt` is `null` in `list` | 40 of 40 calls | 0 of 40 |
| `quiet`, once the turn is older than the idle cap | `null` | `false`, correct |
| Claude's `lastEntryAt` in `show` | `null` | correct |
| Claude's entries in `auto-run log` | 0, "claude's transcript is unavailable" | 47 |

So for every run with Claude, the new facts are missing and `auto-run log`, which worked before, loses everything Claude said and did. The build's own detection, called in a loop against interactive Claude, found the transcript in 0 of 5,857 tries. In use it tries once every 5 seconds.

Limits: Claude ran without its bypass-permissions mode, and the model's replies were scripted.

### Earlier tests

2 of 3,643 are recorded as broken. Both compare a whole resume event, which now also has the `origin` the spec asks for.

### Not covered by any check

- The loss in `auto-run log` above. It has the same cause as mistake 1, so it is not a mistake of its own.
- As in the pilot, the build reads the database through a small C program compiled for the building machine only.
- The merged version is not perfect after a host crash either: in the same test it gave a time 7 minutes too old instead of `null`.

### What the reviews did

- No review reported mistakes 1, 3, 4, 5 or 6. The second and third code reviews named mistake 2 as a risk that does not block.
- All three code reviews listed a run with real agents as an outstanding check for the owner, and the third approved without it. That run would have shown mistake 1 at once. A run of this arm has no Claude login, so neither the builder nor the reviewers could do it as described.
- A reviewer inside the execution phase asked for "evidence of a writable transcript". The builder then tightened the rule behind mistake 1. Nobody checked whether Claude keeps its file open.
- Mistake 5 follows from the second spec review. It asked for resumes made outside auto-run to be listed; the builder added `workflow_resume` and matched only resumes recorded by the new version.
- Mistake 4 touches a point the second spec review raised: with a dead host, a terminal redraw must not move the activity time. The build now ignores the terminal logs there and has nothing in their place.
- The code reviews listed 11, 2 and 0 findings. The fixes changed no requirement.

### Cost

509 minutes of work and 33 minutes of grading. 72 sessions. The weekly Codex allowance went from 22% to 39%.

### Beside the pilot

The pilot recorded 34 of 52 and was read as 7 missed from 4 causes. This run records more (39) and has more separate mistakes (6). The pilot was read before the counting rule existed and never in a real auto-run, so the two readings should not be compared closely.
