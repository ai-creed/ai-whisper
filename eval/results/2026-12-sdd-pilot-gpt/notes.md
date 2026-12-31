# Notes on the gpt-only pilots

`ledger.jsonl` holds what the runner recorded and is never edited. This file says how a person or agent read it afterwards.

## gpt-only/1

Recorded: 30 of 33 requirements, both after execution and at the end. The run is valid and ended as `escalated`.

Each failure was reproduced against the final commit `9133c0f`, with temporary copies of the hidden checks. The locked checks were not changed.

| Failed requirement | Reading | Evidence |
| --- | --- | --- |
| `other-runs-and-branches-untouched` | Defect of the build | When a finished run's name was used again, both records name the same worktree. The build refuses to remove the newer run because of the older record, and the older because of the newer. Neither can be removed while the worktree exists. |
| `killed-halfway` | Defect of the build | A killed removal leaves the build's own lock folder, `auto-runs/.resource-guard`. Until someone deletes it by hand, every later removal is refused, also of unrelated runs. The spec says a killed call can be repeated. With the folder deleted, the check passes. |
| `unfinished-states` | Fault of the check | The check calls `remove` on eight runs at the same moment. The build allows one removal at a time and refuses the others as busy. Called one after another, all eight are refused with the state named. The spec says nothing about simultaneous calls, and the check suite's own notes reject testing them. |

Read this way the run meets 31 of 33.

The check was corrected afterwards (see the task's README). Graded again with the corrected set, three times, the final commit meets 31 of 33 each time.

Where the two defects came from: the first spec review rightly asked that an old record must not delete a newer run's worktree. The builder's answer refused in both directions and added the lock folder. The later reviews marked the ownership rule as passing, and none reported either defect.

Why it stopped: the second code review reported 4 findings. The builder fixed what it could and stopped on one, because the approved design does not say what to do with git locks when git is killed before it confirms that it holds them.

Finding counts: the ledger's are too high, because the runner counted a closing line in bold as a finding (fixed after pilot 3). The reviews listed 7 findings on the spec, 16 on the plan (8, 4, 2, 2) and 10 on the code.

## gpt-only/2

Not run in this campaign. A campaign is tied to one set of hidden checks, so the second pilot runs as `2026-12-sdd-pilot-gpt-2`.
