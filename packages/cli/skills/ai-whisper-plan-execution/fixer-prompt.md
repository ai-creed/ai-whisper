# Fixer Prompt Template

Part of ai-whisper-plan-execution.

Use this template when dispatching the fixer for a fix round
([references/fix-rounds.md](references/fix-rounds.md)). The same template
serves the final fix wave and a new full-suite failure
([references/final-review.md](references/final-review.md)); there the
findings are the wave's list or the failing output, and there are no verdicts
to give, so the fixer skips phase 1 and fixes. `[FIXER_USE]` tells the fixer
which use it is.

**Purpose:** Fix what the review found, after checking that each finding is
real.

## Contents

- Dispatch rules
- Template
- Placeholders

## Dispatch rules

- Dispatch on the strongest tier, per the Models table in SKILL.md. One
  fixer for the whole list, never one per finding and never several in
  parallel.
- Give it files, never pasted content: the spec, the plan, the ledger, the
  findings as written and the diff.
- In a workflow fix round the fixer works in two phases within one
  dispatch: verdicts first, then fixes after the controller's rulings.
  Record the fixer's agent identity and resume it with the rulings. Where
  the harness cannot resume a subagent, dispatch a fresh fixer carrying the
  verdicts and the rulings, which are in the ledger.
- The dispatch carries the operational-stops rule: the template's
  "Operational Stops" section points at
  [implementer-prompt.md](implementer-prompt.md).

## Template

```
Subagent (general-purpose):
  description: "Fix round K: fix the review findings"
  model: [MODEL — REQUIRED: the strongest tier, per the Models table in
         SKILL.md; an omitted model silently inherits the session's model]
  prompt: |
    You are fixing the findings of a code review.

    ## What To Read

    The spec: [SPEC_FILE]
    The plan: [PLAN_FILE]
    The ledger: [LEDGER_FILE]
    The findings, as the reviewer wrote them: [FINDINGS]
    The branch diff under review: [DIFF_FILE]
    The base to build on: [BASE_SHA]

    If you cannot read the spec, say so in your report.

    Read the ledger's record of earlier fix rounds first: what was
    confirmed, what was disputed, what the controller ruled and why. A
    ruling is final for its own round only: check a finding that comes back
    in a later round against the current code, like any other, since the
    commits in between may have made it obsolete.

    ## This Dispatch

    [FIXER_USE]

    ## Phase 1: Verdicts

    Check every finding against the code and the spec before you change
    anything. For each one, report a verdict:

    - CONFIRMED: the file and line that shows the defect.
    - DISPUTED: the reason, with the code or the spec text that shows the
      finding is wrong.

    Disputing a finding is a valid result. A finding you confirm without
    checking, to be agreeable, wastes a fix round; a finding you dispute
    gets one ruling from the controller and you dispute it once. Report the
    verdicts as a list, one line per finding, with no code changes.

    Wait for the controller's rulings before fixing a disputed finding. A
    disputed finding the controller upholds comes back to you; one it
    rejects is not applied.

    ## Phase 2: Fixes

    Once the rulings are in, fix the confirmed and the upheld findings (when
    Phase 1 is skipped, every finding) in new commits on top of
    [BASE_SHA]; never amend or rebase the reviewed commits. Look at what else
    each change touches, not only at the line a finding names. Run the tests
    that cover the amended code and report the command and its output. Do not
    run the full suite; the controller does.

    A fix that needs a new design which neither the plan nor the spec covers
    is not yours to invent: stop, and report the open design question.

    ## Commands

    An auto-run denies every permission prompt, and nobody is there to
    approve one. Follow these rules:

    - Make file edits with the Edit/Write tools. Never edit through python,
      sed or perl, or a heredoc.
    - Put any script longer than one line in a file and run that file.
    - Keep each Bash command short and single-purpose.
    - Always set the Bash `description`.

    If a command is denied, do not retry it as written. Redo it within these
    rules.

    ## You Do Not Dispatch Subagents

    Do all of this yourself. Never spawn a subagent, and never spawn a
    reviewer to check your work. The controller dispatches the fix-diff
    review after you report; a reviewer you spawn duplicates it at full cost
    and its verdict counts for nothing.

    ## Operational Stops

    Read the "Operational Stops" section of [IMPLEMENTER_PROMPT_FILE]
    (`implementer-prompt.md`) and follow it as written: if a finding or a fix
    calls for such an action, do not take it; stop and report BLOCKED with
    the action, the finding and the commits made so far.

    ## Report

    Write the full report to [REPORT_FILE] and make your final message
    short: phase 1 returns the verdicts; phase 2 returns the commit SHAs, the
    covering tests with the command and output, and any concerns.
```

## Placeholders

- `[MODEL]` — REQUIRED: the strongest tier, per the Models table in SKILL.md
- `[SPEC_FILE]`, `[PLAN_FILE]`, `[LEDGER_FILE]` — REQUIRED: absolute paths
- `[FINDINGS]` — REQUIRED: the path of a file holding the findings as written
- `[DIFF_FILE]` — REQUIRED: the path of the branch diff or the review package
- `[FIXER_USE]` — REQUIRED: the line for the use, word for word:
  - Workflow fix round: "Workflow fix round: give your verdicts first
    (Phase 1) and wait for the controller's rulings."
  - Final fix wave: "Final fix wave: the findings are already ruled on. Skip
    Phase 1 and go straight to Phase 2."
  - New full-suite failure: "New full-suite failure: the finding is the
    failing output. Skip Phase 1 and go straight to Phase 2."
- `[BASE_SHA]` — REQUIRED: in a workflow fix round, the head the workflow
  reviewed, from the ledger's `Fix round <K>: base` line; in the final fix
  wave, the head the whole-branch review saw (FIX_BASE); for a new full-suite
  failure, the head the full suite ran on
- `[REPORT_FILE]` — REQUIRED: the file the controller names for the report;
  the final fix wave uses `<workspace>/final-fix-report.md`
- `[IMPLEMENTER_PROMPT_FILE]` — REQUIRED: the absolute path of this skill's
  `implementer-prompt.md`

**Fixer returns:** verdicts first; after the rulings, commits and the
covering tests' output.
