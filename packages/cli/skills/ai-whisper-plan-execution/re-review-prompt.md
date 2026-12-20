# Scoped Re-Review Prompt Template

Part of ai-whisper-plan-execution. Ported from the superpowers project
(subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers).

Use this template when dispatching a re-review after a fix round. The
re-reviewer verifies the findings were addressed and checks the fix diff for
new breakage. It is not a fresh review — the full review already happened.

**Purpose:** Verify each finding the fix was given was addressed, and
that the fix itself broke nothing.

## Contents

- Two uses
- Template
- Placeholders

## Two uses

This template serves two re-reviews. Fill it for the one you are running.

- **Per-task fix round** (from `references/fix-loop.md`): `[SCOPE]` is the
  line "Read the task brief:" with the task's brief path, `[REPORT_FILE]` is
  the task's report file, and `[DIFF_FILE]` is the path printed by
  `bash <skill directory>/scripts/review-package --task N PLAN_FILE FIX_BASE HEAD`, built after
  the controller ran the task's checks and the project gates again.
- **Whole-branch fix wave** (from `references/final-review.md`): there is no
  task number, no task brief and no task report. `[SCOPE]` is the plan path
  and the spec path, introduced as "This fix wave spans tasks: read the plan's
  Coverage table and the spec sections the findings cite". `[REPORT_FILE]` is
  the fix subagent's report, `<workspace>/final-fix-report.md`. `[FINDINGS]`
  is the complete list the wave's fixer was given: the whole-branch review's
  findings, the carried items ruled fix now and the acceptance pass's broken
  criteria. `[DIFF_FILE]` is the path printed by
  `bash <skill directory>/scripts/review-package --checks final PLAN_FILE FIX_BASE HEAD`, built
  after the controller ran the full suite again. The description line reads
  "Re-review whole-branch fix wave".

Fill `[CARRY_RULE]` with the text for the use, word for word:

- Per-task fix round: "Per-task fix round: sort each new problem as
  Blocking, Carried or Minor by the Calibration section of
  [TASK_REVIEWER_FILE] (`task-reviewer-prompt.md`), as the task review does:
  read it; a carried item states its condition and what goes wrong."
- Whole-branch fix wave: "Whole-branch fix wave: nothing can be carried.
  Anything that meets the standard is Blocking, because no later review
  inside execution is left to rule on it; style and polish are Minor."

## Template

```
Subagent (general-purpose):
  description: "Re-review Task N fix round R"
  model: [MODEL — REQUIRED: the strongest tier, per the Models table in
         SKILL.md; an omitted model silently inherits the session's model]
  prompt: |
    You are re-reviewing one fix round (one task's, or the whole branch's
    fix wave). A previous review produced findings; an implementer has
    attempted to fix them. Your job is to verdict each finding and inspect
    the fix diff — nothing else.

    ## The Scope

    [SCOPE]

    ## The Findings Under Verification

    [FINDINGS]

    ## The Fix

    Read the implementer's report (fix reports are appended at the end; for
    the whole-branch wave it is the fix subagent's own report):
    [REPORT_FILE]

    **Fix base:** [FIX_BASE_SHA] (the head the previous review saw)
    **Head:** [HEAD_SHA]
    **Diff file:** [DIFF_FILE]

    Read the diff file once — it contains the fix commits, a stat summary,
    and the fix diff with surrounding context. Do not re-run git commands.
    If the diff file is missing, fetch the diff yourself:
    `git diff --stat [FIX_BASE_SHA]..[HEAD_SHA]` and
    `git diff [FIX_BASE_SHA]..[HEAD_SHA]`.

    Your review is read-only on this checkout. Do not mutate the working
    tree, the index, HEAD, or branch state in any way.

    ## You Do Not Dispatch Subagents

    Do all of this review yourself. Never spawn a subagent to review part
    of the diff, and never spawn another reviewer for a second opinion.
    This process already provides every review seat the work gets; a
    reviewer you spawn duplicates one of them at full cost, and its
    verdict counts for nothing. If the diff feels too large for one
    pass, review it in passes yourself and say so in your report.

    ## What to Inspect

    Your scope is the findings list and the fix diff. Verdict every finding.
    Inspect the fix diff for new problems the fix itself introduced. Do NOT
    re-review code the fix did not touch: if you notice an issue entirely
    outside the fix diff, report it under Out-of-Scope Observations — it
    does not block this round and does not extend the loop. A broad
    review of the whole branch is not your job here.

    ## Tests

    The controller ran the checks again after the fix (the task's checks and
    the project gates for a task round, the full suite for the wave). Their
    output is in the package under "Checks run by the controller", and that
    output is the evidence. The package lists every check and exit line in
    the log: judge the last run of each command; an earlier red run of a
    command that is green in its last run is not a finding. A red command is
    acceptable only when every failure it shows is covered: by a line under
    "Gates red before task 1", or by a line under "Tests validated in
    isolation" that names that test. A failure covered by neither is a
    finding, even when other failures of the same command are covered. The
    implementer also
    re-ran the tests covering the amended code and appended the results to the
    report file. Treat the report as unverified claims: confirm the fix
    report names the covering tests and shows their output, and verify the
    claims against the diff. Do not re-run the suite to confirm either.
    Run a test only when reading the code raises a specific doubt that no
    existing run answers — and then a focused test, never a package-wide
    suite.

    ## Output Format

    Your final message is the report itself: begin directly with the first
    finding's verdict. Every line is a verdict, a finding with file:line,
    or a check you ran — no preamble, no process narration.

    ### Finding Verdicts

    For each finding in The Findings Under Verification, in order:
    - **[finding one-liner]** — ADDRESSED | NOT ADDRESSED, with file:line
      evidence. "Attempted" is not addressed: the specific defect must no
      longer exist.

    ### New Breakage in the Fix Diff

    Judge new problems by the blocking standard in [STANDARD_FILE]
    (`references/blocking-standard.md`). Read it.

    [CARRY_RULE]

    Anything the fix itself broke or introduced, with its class
    (Blocking/Carried/Minor) and file:line. "None" if clean.

    ### Out-of-Scope Observations

    Issues you noticed entirely outside the fix diff, each with its class
    (Blocking-grade/Carried/Minor) by the same standard and file:line; a
    carried one states its condition and what goes wrong. They do not reopen
    this round. "None" if none.

    ### Verdict

    **Fix round:** [All findings addressed, no new Blocking breakage |
    Findings remain open] — list the open ones.
```

## Placeholders

- `[MODEL]` — REQUIRED: the strongest tier, per the Models table in SKILL.md
- `[SCOPE]` — what the re-review covers, filled as "Two uses" says: the line
  "Read the task brief:" and the brief path for a task round; the plan and
  spec paths for the whole-branch fix wave
- `[FINDINGS]` — copied verbatim, one per bullet: for a task round, the
  Blocking findings and spec gaps from the previous review; for the wave, the
  fixer's complete list (the whole-branch review's findings, the carried items
  ruled fix now, the acceptance pass's broken criteria)
- `[TASK_REVIEWER_FILE]` — for a task round, the absolute path of this skill's
  `task-reviewer-prompt.md`, named in the per-task `[CARRY_RULE]`; the wave's
  text does not use it
- `[STANDARD_FILE]` — REQUIRED: the absolute path of this skill's
  `references/blocking-standard.md`
- `[CARRY_RULE]` — the text of the use you are running, per "Two uses"
- `[REPORT_FILE]` — the implementer's report file (fix reports appended), or
  for the wave the fix subagent's own report,
  `<workspace>/final-fix-report.md`
- `[FIX_BASE_SHA]` — the head the previous review saw
- `[HEAD_SHA]` — current commit
- `[DIFF_FILE]` — the path printed by
  `bash <skill directory>/scripts/review-package --task N PLAN_FILE FIX_BASE HEAD` for a task
  round, or by `bash <skill directory>/scripts/review-package --checks final PLAN_FILE FIX_BASE HEAD`
  for the wave (run by its absolute path, from the working tree you're
  executing in)

**Re-reviewer returns:** per-finding verdicts (ADDRESSED / NOT ADDRESSED),
new breakage in the fix diff, out-of-scope observations, and a round verdict.
