# Final Review and Finish

Part of ai-whisper-plan-execution. Ported from the superpowers project
(subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers). Every task
in the plan is complete.

## Contents

- The full suite and the whole-branch review
- The acceptance pass
- The fix wave
- Finish

## The full suite and the whole-branch review

Run the full suite with
`bash <skill directory>/scripts/run-check PLAN_FILE final '<command>'`.
A new failure is fixed before the review, by a Fixer (a subagent on the
strongest tier, dispatched with [fixer-prompt.md](../fixer-prompt.md)) the controller dispatches with the failing output, never by
the controller itself; then the full suite runs again. That dispatch carries
the operational-stops rule in the "Operational Stops" section of
[implementer-prompt.md](../implementer-prompt.md). A failure listed in the baseline is recorded as red,
not as passing.

The final whole-branch review gets a package too: run
`bash <skill directory>/scripts/review-package --checks final PLAN_FILE BUILD_BASE HEAD`, where
BUILD_BASE is the ledger's `Build base` line, and include the printed path in
the final review dispatch, so the final reviewer reads one file instead of
re-deriving the branch diff with git commands. The package carries the
full-suite output and the ledger's `Final: gate red` lines, so the reviewer
judges that evidence too. A full-suite gate excused under the baseline rule is
written to the ledger as a `Final: gate red — failures present before task 1
only — <command> — <failures>` line before the package is built. A failure of
the full run that passes alone is handled by
[isolated-failures.md](isolated-failures.md), and its lines are written
before the package is built too.

Dispatch a fresh reviewer on the strongest tier (see the Models table in
SKILL.md). Give it the package path, the plan path, the spec path, the ledger
path and the path of `references/blocking-standard.md`, and tell it
to:

- review the whole branch against the spec, then against the plan;
- read the plan's Coverage table whole and check the coverage rows that name
  no task;
- judge every finding by the full blocking standard, with no loosening: the
  Carried class of the per-task reviews does not exist here;
- read every `Carried C<k>` line of the ledger. For each one it returns a
  ruling: fix now, or left with a reason. A carried item is `fix now` when
  the branch as a whole makes its condition ordinary or its effect blocking
  under the standard. Minor lines are given for information only and need no
  ruling;
- judge the full-suite output in the package. A red command is acceptable
  only when every failure it shows is covered: by a line under "Gates red
  before task 1", or by a line under "Tests validated in isolation" that
  names that test. A failure covered by neither is a finding, even when other
  failures of the same command are covered.
- report Blocking and Minor findings with file and line;
- dispatch no subagents and leave the checkout unchanged.

A review that leaves a carried item without a ruling is a failed review: send
it back. The controller writes one ledger line per item from the review:
`Final ruling C<k>: fix now` or `Final ruling C<k>: left — <reason>`.

## The acceptance pass

After the whole-branch review and before the fix wave, run the acceptance
pass: the reviewers exercise the branch against the acceptance criteria
instead of reading it. Dispatch each acceptance reviewer with
[acceptance-reviewer-prompt.md](../acceptance-reviewer-prompt.md), on the
strongest tier. Each gets the spec, the plan's Coverage table, the branch
head, its list of criteria and its scratch directory.

- **Criteria.** The list comes from the spec's acceptance-criteria section;
  when the spec has none, the Requirement cells of the plan's Coverage table.
  Mark every criterion whose row the plan marks as an owner check (a ledger
  `Owner check:` line).
- **Results.** For each criterion the reviewer exercises the real path (runs
  the command, drives the route, or writes a scratch test), tries one way to
  break it, and reports one of: exercised and holding; exercised and broken;
  not exercisable. Each carries the command or steps and what it saw, or the
  reason.
- **Owner checks.** A criterion the plan marks as an owner check is not
  exercised. The reviewer checks instead that the agent-doable work toward it
  exists.
- **Unforeseen owner checks.** A criterion reported not exercisable that the
  plan did not mark becomes the ledger line
  `Owner check (not foreseen): <criterion> — evidence: <reviewer's reason>`.
- **Scratch and stops.** Reviewers work under `<workspace>/acceptance/`, one
  subdirectory each, and leave the checkout unchanged: `git status` shows
  nothing new and no tracked file differs. The operational stops apply: no
  push, publish, deploy, real sign-in or destructive action.
- **Size.** By count, up to 10 criteria: one reviewer; 11–20: two; 21–30: three; more
  than 30: four, split by spec section in order.
- **Order.** Dispatch the reviewers one at a time, never in parallel: several
  of them running builds and tests at once cause load failures.
- **Findings.** Each exercised-and-broken criterion is a finding. They join
  the whole-branch review's findings in the one fix wave.

With no subagent tool, the self-review pass also rules on every `Carried C<k>`
line as above, and the controller writes the `Final ruling` lines; then the
controller does the acceptance pass itself, as a separate step after the
self-review pass. It fixes nothing until both passes are done, then fixes the
one list the fix wave names (the self-review's findings, the carried items
ruled fix now and the broken criteria) in one pass.

## The fix wave

The findings list is the whole-branch review's findings, the carried items
ruled fix now, and the acceptance pass's broken criteria. If it is not empty,
dispatch ONE fixer on the strongest tier ([fixer-prompt.md](../fixer-prompt.md)) with the complete list, not one
fixer per finding. Per-finding fixers each rebuild context and re-run
suites; a real session's final-review fix wave cost more than all its tasks
combined. The Fixer writes its report to `<workspace>/final-fix-report.md`.
Its dispatch carries the operational-stops rule, as the new-failure fix
dispatch does. Items ruled left are not fixed: the script in Finish reports
them.

Then run exactly one scoped re-review of the fix wave, in this order, FIX_BASE
being the head the whole-branch review saw:

1. Run the full suite again after the last fix, the same way
   (`bash <skill directory>/scripts/run-check PLAN_FILE final '<command>'`),
   and send a new failure back to the Fixer.
2. Write a `Final: gate red` line for a gate excused under the baseline rule.
3. Build the package with
   `bash <skill directory>/scripts/review-package --checks final PLAN_FILE FIX_BASE HEAD`.
4. Dispatch the re-review with [re-review-prompt.md](../re-review-prompt.md),
   filled as its "Whole-branch fix wave" use says, with the fixer's complete
   findings list as `[FINDINGS]`.

The package for a single task is not used here: the wave has no task number,
and a task's brief, report and check log are not its evidence.

Adjudicate any residual findings as in the fix loop's breaker
(references/fix-loop.md): park with rulings, or rule on the load-bearing
ones and ledger what you decided. Each gets the `Ruling:` line only, no Carried
line: no review is left to rule on a carried item. An out-of-scope observation
the wave's re-review reports that is not style, naming or polish gets a
`Final: Ruling: <observation> — <what you decided and why>` line too, so the
report lists it. Write each style, naming or polish finding of that re-review
as `Final: minor (deferred): <one-liner>`, so the report counts it with the
tasks' Minor lines. Only the stops listed in SKILL.md stop you
here. There is no second fix wave — residual load-bearing findings are listed
in the report to the workflow.

## Finish

Run `bash <skill directory>/scripts/handback PLAN_FILE` after the last
commit and paste its output into your report. It prints every ledger line
containing `Ruling:` — preflight rulings, parked findings, breaker
adjudications, all of them — and the ledger's Departures from the plan list,
in the order you made them. Each ruling carries what it costs if wrong, so
write that into the ledger line when you rule. The list is exhaustive: if the
ledger holds a ruling, the report holds it. Carried items ruled left and the
count of Minor lines left unfixed are in it too. That report is the only place the
decisions you took on the workflow's behalf reach the owner. A ruling that is
not reported was a decision made in secret.

Keep the workspace. It is the record of the build and is git-ignored.
