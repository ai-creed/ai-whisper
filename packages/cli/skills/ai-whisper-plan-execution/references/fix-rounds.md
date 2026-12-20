# Fix Rounds After the Workflow's Code Review

Part of ai-whisper-plan-execution. The workflow's code review returned
findings on the commits you handed over. The controller does not fix them in
its own session when it has a subagent tool: one fixer does.

1. Record `Fix round <K>: base <sha>`, the head the workflow reviewed, before
   anything changes.
2. Dispatch one fixer on the strongest tier with
   [fixer-prompt.md](../fixer-prompt.md): the spec, the plan, the ledger, the
   findings as written and the branch diff. Never one fixer per finding, and
   never several in parallel. The dispatch carries the operational-stops rule
   by pointing at the "Operational Stops" section of
   [implementer-prompt.md](../implementer-prompt.md).
3. The fixer checks every finding against the code and the spec and reports a
   verdict for each before changing anything: confirmed, with the file and
   line that shows the defect, or disputed, with the reason. Disputing is a
   valid result. Write one ledger line per finding:
   `Fix round <K>: finding F<i>: …`, in the full forms
   [ledger.md](ledger.md) gives (`— confirmed — <file:line>`,
   `— disputed — <reason>`).
4. The controller rules on the disputed findings only, and may read code to do
   so. A fixer disputes a finding once. A finding the controller upholds is
   final for that round. Write one line per ruling:
   `Fix round <K>: ruling F<i>: …` (`upheld — <reason>` or
   `rejected — <reason>`, as [ledger.md](ledger.md) gives them).
   - Upheld: the finding goes back to the fixer.
   - Rejected: the finding is not applied. It goes in the report with its
     reason, so the workflow reviewer can overrule it.
5. The fixer fixes the confirmed and the upheld findings in new commits on top
   of that base; never amend or rebase the reviewed commits. Write
   `Fix round <K>: commits <a7>..<b7>` when it reports. Where the harness
   cannot resume a subagent, dispatch a fresh fixer with the verdicts and the
   rulings from the ledger.
6. Run the affected checks and the full suite with
   `scripts/run-check PLAN_FILE fix '<command>'`.
   [isolated-failures.md](isolated-failures.md) applies: a failure that
   passes alone is validated in isolation, and an excused gate still gets its
   `Fix: gate red` line. Carrying has closed, so a test that would be carried
   is listed in the report as validated in isolation and not ruled on.
7. Run `scripts/review-package --checks fix PLAN_FILE <base> HEAD` and
   dispatch one strongest-tier reviewer over the whole fix diff with the
   package, the findings, the spec and the plan. Tell it to look at what else
   the change touches, not only at the findings, and to read this skill's
   `references/blocking-standard.md` whole. Nothing can be carried
   in a fix round, because no later review inside execution exists to rule on
   it: anything that meets the standard blocks the handback. Write each style,
   naming or polish finding of that review as
   `Fix round <K>: minor (deferred): <one-liner>`.
8. If the review finds a problem, the same fixer is resumed with it and the
   diff is reviewed once more; then report anything still open.
9. The ledger holds each round: every finding's verdict, each ruling with its
   reason, the commits. The next round's fixer reads that record first.
10. Run `scripts/handback PLAN_FILE` again after the last commit and before
    the report, so the workflow's reviewer reads this round's rejected
    findings and not the first report's. The fix-diff review is named in the
    report.

If every finding was rejected there is no fix diff: build no package, dispatch
no reviewer, and report each rejected finding with its reason. A fix that
needs a new design neither the plan nor the spec covers is a stop.

With no subagent tool, the controller checks, fixes and reviews in separate
passes, and still writes the per-finding verdict and ruling lines.
