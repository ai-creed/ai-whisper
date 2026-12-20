# Final Review and Finish

Part of ai-whisper-plan-execution. Ported from the superpowers project
(subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers). Every task
in the plan is complete.

Run the full suite with
`bash <skill directory>/scripts/run-check PLAN_FILE final '<command>'`.
A new failure is fixed before the review, by a fix subagent the controller
dispatches with the failing output, never by the controller itself; then the
full suite runs again. That dispatch carries the operational-stops rule in the
"Operational Stops" section of [implementer-prompt.md](../implementer-prompt.md). A failure listed in the baseline is recorded as red,
not as passing.

The final whole-branch review gets a package too: run
`bash <skill directory>/scripts/review-package --checks final PLAN_FILE BUILD_BASE HEAD`, where
BUILD_BASE is the ledger's `Build base` line, and include the printed path in
the final review dispatch, so the final reviewer reads one file instead of
re-deriving the branch diff with git commands. The package carries the
full-suite output and the ledger's `Final: gate red` lines, so the reviewer
judges that evidence too. A full-suite gate excused under the baseline rule is
written to the ledger as a `Final: gate red — failures present before task 1
only — <command> — <failures>` line before the package is built.

Dispatch a fresh reviewer on the strongest tier (see the Models table in
SKILL.md). Give it the package path, the plan path, the spec path and the
ledger path, and tell it to:

- review the whole branch against the spec, then against the plan;
- read the plan's Coverage table whole and check the coverage rows that name
  no task;
- triage the ledger's deferred Minor and parked lines, so it can say which
  must be fixed before the work is handed back;
- judge the full-suite output in the package: a red command is acceptable
  only if every failure it shows is on a `Final: gate red` line;
- report Critical, Important and Minor findings with file and line;
- dispatch no subagents and leave the checkout unchanged.

If the final whole-branch review returns findings, dispatch ONE fix subagent
with the complete findings list — not one fixer per finding.
Per-finding fixers each rebuild context and re-run suites; a real
session's final-review fix wave cost more than all its tasks combined.
The fix subagent writes its report to `<workspace>/final-fix-report.md`.
Its dispatch carries the operational-stops rule, as the new-failure fix
dispatch does.
Then run exactly one scoped re-review of the fix wave, in this order, FIX_BASE
being the head the whole-branch review saw:

1. Run the full suite again after the last fix, the same way
   (`bash <skill directory>/scripts/run-check PLAN_FILE final '<command>'`),
   and send a new failure back to the fix subagent.
2. Write a `Final: gate red` line for a gate excused under the baseline rule.
3. Build the package with
   `bash <skill directory>/scripts/review-package --checks final PLAN_FILE FIX_BASE HEAD`.
4. Dispatch the re-review with [re-review-prompt.md](../re-review-prompt.md),
   filled as its "Whole-branch fix wave" use says.

The package for a single task is not used here: the wave has no task number,
and a task's brief, report and check log are not its evidence.

Adjudicate any residual findings as in the fix loop's breaker
(references/fix-loop.md): park with rulings, or rule on the load-bearing
ones and ledger what you decided. Only the stops listed in SKILL.md stop you
here. There is no second fix wave — residual load-bearing findings are listed
in the report to the workflow.

### Finish

Run `bash <skill directory>/scripts/handback PLAN_FILE` after the last
commit and paste its output into your report. It prints every ledger line
containing `Ruling:` — preflight rulings, parked findings, breaker
adjudications, all of them — and the ledger's Departures from the plan list,
in the order you made them. Each ruling carries what it costs if wrong, so
write that into the ledger line when you rule. The list is exhaustive: if the
ledger holds a ruling, the report holds it. That report is the only place the
decisions you took on the workflow's behalf reach the owner. A ruling that is
not reported was a decision made in secret.

Keep the workspace. It is the record of the build and is git-ignored.
