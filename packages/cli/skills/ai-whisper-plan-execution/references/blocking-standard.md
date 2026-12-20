# The Blocking Standard

Part of ai-whisper-plan-execution.

This is a copy of the list in the `ai-whisper-code-review` skill, kept
identical to it by a test, and every review in this skill uses it.

## What counts as blocking

Report a blocking finding only when it is concrete and fixable, with
file/line or command evidence, and it affects one of:

- required behavior or acceptance criteria
- existing behavior regression
- data loss, persistence corruption, or wrong state transition
- race, retry, recovery, lifecycle, or stuck-workflow failure
- security, permissions, or unsafe command execution
- CLI/runtime behavior visible to users
- test required by the task but missing, misplaced, or checking the wrong
  condition/layer
- bugfix where the root cause is not actually removed or the reproduction is
  not truly green

Do not block on style, naming, formatting, optional refactors, speculative
future concerns, or merely "nice to have" tests.
