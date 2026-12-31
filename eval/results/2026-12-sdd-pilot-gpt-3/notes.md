# Notes on the third gpt-only pilot

`ledger.jsonl` holds what the runner recorded and is never edited. This file says how it was read afterwards.

Recorded: 28 of 33 requirements, both after execution and at the end. The run is valid and ended as `escalated` in code review. No phase reached its review limit, so the rule for reached limits was not used.

Each failure was repeated three times on the final commit `0e27803`, with temporary copies of the hidden checks. The locked checks were not changed.

| Failed requirement | Reading | Evidence |
| --- | --- | --- |
| `untracked-files-hidden-by-config` | Defect: work is lost | With `status.showUntrackedFiles=no` in the user's git config, git's own check does not see an untracked file. The build relies on that check, deletes the file with the worktree and exits 0. |
| `killed-halfway` | Defect | A killed removal leaves the build's own lock folder, `auto-runs/resources.lock`. Every later removal is refused until someone deletes it. By reading the code, `start` takes the same lock, so no new auto-run can start either. The refined spec accepts this; the draft says a killed call can be repeated. Pilot 1 had the same defect. |
| `other-runs-and-branches-untouched` | Defect | When a finished run's name was used again, the newer run is refused because the older record names the same worktree. The refined spec asks for this; the draft does not list it as a reason to refuse. Pilot 1 had the same defect. |
| `plain-folder-at-the-worktree-path` | Defect, small | The folder is kept and nothing is lost, but the exit status is 1 (error) and not 3 (refused). The spec forbids mixing them up. |
| `change-before-the-locks` | Fault of the check | See below. |

Read this way the run meets 29 of 33. The ledger lists three of the failures as data loss, after the class of the check. Only the first one loses data.

**The faulty check.** `claude:commit-lands-before-the-locks` makes a commit just before the build's second git process starts, and holds that process back until the commit is done. The branch is locked by then, so git's own `checkout` and `commit` wait for `packed-refs.lock`, over 3 seconds in all. The build gives git 3 seconds to answer, then gives up with exit status 1. Outside the check, nothing holds the process back like this. With the build's limit raised to 15 seconds in a temporary copy, the check passes and the other four still fail. A changed copy of the check, in which the injected commands wait 50 ms, also works: the commit lands, and the builds of pilots 1 and 3 both refuse it with exit status 3. It was not tried on the reference builds. The locked check is unchanged; changing it needs the operator's approval. In its favour, the draft calls any answer other than `ok` a failed hold, which is a refusal, so exit status 1 is arguably wrong here too.

**Why it stopped.** The code review reported 8 findings and the builder confirmed all of them. It then stopped before fixing any, because `git worktree remove` takes a path and cannot be tied to the folder that was checked: another program could swap the folder in between. The builder asked whether to add a protection for that or to leave the case out. In whisper an operator would answer. This eval has none, so seven other confirmed defects or test gaps stayed as they were, and the score at the end is the score before code review. Pilot 1 also stopped on a design question in code review.

**What the reviews missed.** None of the four defects is among the code review's 8 findings. Nothing in the run's transcripts mentions `showUntrackedFiles`. The review marked the leftover lock as passing.

**Headroom.** The rule asks for at least 4 missed of 33. By the readings above, pilot 1 missed 2 and this one 4, 3 on average. The rule does not say how to combine pilots. Pilot 2 does not count, because it ended before any code was written.

**Finding counts.** The ledger's are too high, because the runner counted a closing line in bold as a finding (fixed after this run). The reviews listed 6 findings on the spec (4, 1, 1), 6 on the plan and 8 on the code.

**Cost.** 92 minutes of agent time, 15 minutes of grading, 41 sessions. The weekly Codex allowance went from 17% to 20%.
