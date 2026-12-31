# Notes on the second gpt-only pilot

`ledger.jsonl` holds what the runner recorded and is never edited. This file says how it was read afterwards.

Recorded: 0 of 33 requirements. The run is valid and ended as `escalated` in plan writing, so no code was written. The 0 is the score of the unchanged base commit. It says nothing about the quality of code this arm writes, and must not be read as headroom.

**Why it stopped.** The fifth plan review still had 3 findings, and 5 is the limit. The limit comes from whisper's own workflow definition. Whisper halts at the same point and hands over to the operator; this eval has no operator.

**What the reviews were about.** Findings per plan review: 6, 1, 2, 3, 3. Each of reviews 3 to 5 said the earlier findings were addressed and reported new ways to lose data. The later ones need unusual setups, for example whisper's state folder placed inside `.git/worktrees/`, or one run's `events.jsonl` symlinked into another run's folder. The reviewer says it reproduced each one; that was not checked again here.

**Next to pilot 1.** Pilot 1 (`2026-12-sdd-pilot-gpt`) was approved in its fifth and last plan review, after 8, 4, 2 and 2 findings. Whether this arm reaches the code at all was a close call both times.

The ledger counts 9 findings on the spec. The reviews listed 7: the runner counted a closing line in bold as a finding (fixed after pilot 3).
