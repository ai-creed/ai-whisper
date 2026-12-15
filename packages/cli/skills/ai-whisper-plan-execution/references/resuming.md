# Resuming From an Existing Ledger

Part of ai-whisper-plan-execution. Ported from the superpowers project
(subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers). This
plan's workspace already has a ledger at
`<repo-root>/.ai-whisper/plan-execution/<plan-basename>/progress.md`.

If the ledger's first line names your plan file, tasks with a `Task <N>:
complete` line are DONE — do not re-dispatch them; resume at the first
task without one. A task whose last line is a fix round is mid-loop:
resume the loop at the next round. A recorded `Task <N>: base <sha>` line
with no `Task <N>: complete` line, or a `Fix round <K>: base <sha>` line whose
report was never sent, stands: reuse that base and do not record a new one at
`HEAD`, which would leave the commits already made out of the review package.
A ledger whose first line names a different plan file is another plan's
progress: `scripts/workspace` leaves it in place and gives your plan a
separate workspace, where you start your own, fresh.

A ledger that already has `Baseline:` lines keeps them; do not run the
baseline again. A check log whose last entry has no `=== exit:` line did not
finish: run that check again. Only an entry with its `=== exit:` line is a
result.
