# The Pre-flight Scan

Part of ai-whisper-plan-execution. Ported from the superpowers project
(subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers). Run it
once, before dispatching Task 1.

Before dispatching Task 1, scan the plan once for conflicts, writing down
what you checked as you check it:

- tasks that contradict each other or the plan's Global Constraints
- anything the plan explicitly mandates that the review rubric treats as a
  defect (a test that asserts nothing, verbatim duplication of a logic block)

The scan's output is a table, not a verdict. One row for every pair of tasks
that share a file or an interface: the two tasks, what one produces against
what the other consumes, and what you found. One row for every task: whether
its own text agrees with itself — the tests it specifies against the code it
specifies, the files it creates against the files it later touches. "The scan
is clean" without those rows is not a scan you ran.

Write the table to the ledger. Rule on everything you find before execution
begins — each finding against the plan text that mandates it — and record
each ruling in the ledger. If the scan is clean, proceed without comment.
Rule on each conflict it surfaces — the spec is the binding authority, the
plan is its argument — record the ruling beside its row, and dispatch
Task 1. The review loop remains the net for conflicts that only emerge from
implementation.

A ruling that goes against the plan's text is a departure: add it to the
ledger's Departures from the plan list, decided by controller ruling. If the
scan already shows that the spec cannot be met as written, stop before Task 1.

## Format gates and the workspace

The workspace under `.ai-whisper/plan-execution/` holds the ledger, briefs and
reports, and a format gate can pick them up. When the baseline of a format gate
fails only on files inside the workspace, add `.ai-whisper/plan-execution/` to
that formatter's ignore file in one commit, record a `Ruling:` line, not a
departure, and run the baseline for that gate again. If the formatter has no
ignore file you can find, the failure stays on the baseline list.
