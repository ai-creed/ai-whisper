# Writing the input

Part of ai-whisper-auto-run.

### 1a. Writing the input

When the operator has delegated a ticket to you, write the input file first,
in the format of the type you chose. Point at these formats; do not restate
them:

- `quick-task`: the four-section brief of `ai-whisper-quick-task` (`## Task`,
  `## Approved approach`, `## Scope`, `## Acceptance checks`), with Scope
  within the cap. `start` refuses a failing brief.
- `complex-bug-fixing`: the bug report contract of `ai-whisper-bugfix`
  (symptoms, reproduction steps, expected vs actual), plus environment and any
  ticket evidence.
- `ralph-loop`: a goal file with explicit completion criteria.

**Precision rule.** Every statement comes from the ticket or the code. If the
ticket lacks what the input needs (no reproduction steps, no clear
acceptance), or the brief fails the scope gate, do not start the run, and
report the ticket as skipped with the reason. Never shrink Scope to fit the
cap. Never invent reproduction steps.

**Delegated starts.** When the operator has told you to write inputs and run
them on your own, that instruction is the approval: start runs without asking
per ticket. Without that instruction, show the input and ask once.

**No pacing rule.** Runs execute in parallel. A repo's own skill may limit how
many to start.
