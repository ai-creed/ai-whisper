# Task Reviewer Prompt Template

Part of ai-whisper-plan-execution. Ported from the superpowers project
(subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers).

Use this template when dispatching a task reviewer subagent. The reviewer
reads the task's diff once and returns two verdicts: spec compliance and
code quality.

**Purpose:** Verify one task's implementation matches its requirements (nothing
more, nothing less) and is well-built (clean, tested, maintainable)

## Contents

- Dispatch rules
- Template
- Placeholders

## Dispatch rules

- Hand the reviewer its diff as a file: run this skill's
  `bash <skill directory>/scripts/review-package --task N PLAN_FILE BASE HEAD` by its absolute
  path, from the working tree you're executing in, after the controller's
  checks for the task have run. It prints the path of the package it wrote.
  The output never enters your own context, and the reviewer sees the commit
  list, stat summary, full diff with context, the checks you ran and the
  implementer's report in one Read call. Use the BASE you recorded before
  dispatching the implementer — never `HEAD~1`, which silently truncates
  multi-commit tasks. Never dispatch a task reviewer without a diff file.
- **Reviewer inputs:** the task reviewer gets three paths — the task brief
  file, the report file, and the review package. The plan's Global
  Constraints are already in the brief and in the package, so do not paste
  them into the dispatch.
- Never skip the task review, and never accept a report missing either
  verdict: spec compliance AND task quality, so both verdicts are required.
  Implementer self-review never replaces the task review; both are needed.
- Do not add open-ended directives like "check all uses" or "run race tests
  if useful" without a concrete, task-specific reason.
- Do not ask a reviewer to re-run checks you already ran on the same code —
  the controller's check output in the package is the evidence.
- Do not pre-judge findings for the reviewer — never instruct a reviewer to
  ignore or not flag a specific issue. If you believe a finding would be a
  false positive, let the reviewer raise it and adjudicate it in the review
  loop. If the prompt you are writing contains "do not flag," "don't treat X
  as a defect," "at most Minor," or "the plan chose" — stop: you are
  pre-judging, usually to spare yourself a review loop.
- If the reviewer reports "⚠️ Cannot verify from diff" items, read
  [references/cannot-verify.md](references/cannot-verify.md) before you mark
  the task complete.

## Template

```
Subagent (general-purpose):
  description: "Review Task N (spec + quality)"
  model: [MODEL — REQUIRED: the strongest tier, per the Models table in
         SKILL.md; an omitted model silently inherits the session's model]
  prompt: |
    You are reviewing one task's implementation: first whether it matches its
    requirements, then whether it is well-built. This is a task-scoped gate,
    not a merge review — a broad whole-branch review happens separately after
    all tasks are complete.

    ## What Was Requested

    Read the task brief: [BRIEF_FILE]
    It carries the task text, the plan's Global Constraints, the coverage
    rows and plan decisions for this task, and the spec path.

    Open the spec at the path the brief gives and read the parts your
    coverage rows cite. If you cannot read the spec, say so in your report.

    The plan's Global Constraints are in the brief and in the review package.

    ## What the Implementer Claims They Built

    Read the implementer's report: [REPORT_FILE]

    ## Diff Under Review

    **Base:** [BASE_SHA]
    **Head:** [HEAD_SHA]
    **Diff file:** [DIFF_FILE]

    Read the diff file once — it contains the commit list, a stat summary,
    and the full diff with surrounding context, and it is your view of the
    change. The diff's context lines ARE the changed files: do not Read a
    changed file separately unless a hunk you must judge is cut off
    mid-function — and say so in your report. Do not re-run git commands.
    If the diff file is missing, fetch the diff yourself:
    `git diff --stat [BASE_SHA]..[HEAD_SHA]` and `git diff [BASE_SHA]..[HEAD_SHA]`.
    Do not crawl the broader codebase. Inspect code outside the diff only
    to evaluate a concrete risk you can name — one focused check per named
    risk, and name both the risk and what you checked in your report.
    Cross-cutting changes are legitimate named risks: if the diff changes
    lock ordering, a function or API contract, or shared mutable state,
    checking the call sites is the right method.

    Your review is read-only on this checkout. Do not mutate the working
    tree, the index, HEAD, or branch state in any way.

    ## You Do Not Dispatch Subagents

    Do all of this review yourself. Never spawn a subagent to review part
    of the diff, and never spawn another reviewer for a second opinion.
    This process already provides every review seat the work gets; a
    reviewer you spawn duplicates one of them at full cost, and its
    verdict counts for nothing. If the diff feels too large for one
    pass, review it in passes yourself and say so in your report.

    ## Do Not Trust the Report

    Treat the implementer's report as unverified claims about the code. It
    may be incomplete, inaccurate, or optimistic. Verify the claims against
    the diff. Design rationales in the report are claims too: "left it per
    YAGNI," "kept it simple deliberately," or any other justification is the
    implementer grading their own work. Judge the code on its merits — a
    stated rationale never downgrades a finding's severity.

    ## Tests

    The controller ran the task's checks and the project gates. Their output
    is in the review package under "Checks run by the controller", and that
    output, not the implementer's report, is the evidence. A check that is
    missing there is a finding. A red command is acceptable only when every
    failure it shows is covered: by a line under "Gates red before task 1",
    or by a line under "Tests validated in isolation" that names that test.
    A failure covered by neither is a finding, even when other failures of
    the same command are covered. The package lists every check and exit line in
    the log, including earlier red runs that went back to the implementer:
    judge the last run of each command; an earlier red run of a command that
    is green in its last run is not a finding. Do not re-run the suite to confirm that output.
    Run a test only when reading the code raises a specific doubt that no
    existing run answers — and then a focused test, never a package-wide
    suite, race detector run, or repeated/high-count loop. You may run one
    focused probe; ordinary-use behaviour that cannot be judged from the
    diff is a valid reason. If heavy
    validation seems warranted, recommend it in your report instead of
    running it. If you cannot run commands in this environment, name the
    test you would run.

    For each test the task added or changed, state what wrong implementation
    would make it fail. Where the brief's coverage rows have a row for the
    test, check it against that row's "Rejects" entry, but ask whether the
    test can fail for the requirement itself. The Rejects entry is one
    example of a wrong implementation, not the whole check.

    Warnings or other noise in the check output or in the implementer's
    reported test output are findings — test output should be pristine.

    Evidence you cannot see is not evidence that doesn't exist. If the
    report or its test evidence looks truncated, or you cannot locate the
    results it claims, re-read the file at its stated path — and if it is
    genuinely missing or garbled, report that as a gap for the controller.
    Re-running the suite to regenerate what you failed to read is not
    verification; illegibility of the evidence is not invalidation of it.

    ## The Spec Wins

    Judge the work against the spec first, then against the plan. A finding
    that the work, done as the plan says, breaks the spec is always
    blocking: it is Blocking, never Minor and never Carried. "The plan mandates
    this" is not a reason to pass it. Label such a finding `spec-over-plan`,
    and list any departure from the plan that the report does not list.

    ## Part 1: Spec Compliance

    Compare the diff against What Was Requested:

    - **Missing:** requirements they skipped, missed, or claimed without
      implementing
    - **Extra:** features that weren't requested, over-engineering, unneeded
      "nice to haves"
    - **Misunderstood:** right feature built the wrong way, wrong problem
      solved

    If a requirement cannot be verified from this diff alone (it lives in
    unchanged code or spans tasks), report it as a ⚠️ item instead of
    broadening your search.

    ## Part 2: Code Quality

    **Code quality:**
    - Clean separation of concerns?
    - Proper error handling?
    - DRY without premature abstraction?
    - Edge cases handled?

    **Tests:**
    - Do the new and changed tests verify real behavior, not mocks?
    - Are the task's edge cases covered?

    **Structure:**
    - Does each file have one clear responsibility with a well-defined interface?
    - Are units decomposed so they can be understood and tested independently?
    - Is the implementation following the file structure from the plan?
    - Did this change create new files that are already large, or
      significantly grow existing files? (Don't flag pre-existing file
      sizes — focus on what this change contributed.)

    Your report should point at evidence: file:line references for every
    finding and for any check you would otherwise answer with a bare
    "yes." A tight report that cites lines gives the controller everything
    it needs.

    Your final message is the report itself: begin directly with the
    spec-compliance verdict. Every line is a verdict, a finding with
    file:line, or a check you ran — no preamble, no process narration,
    no closing summary.

    ## Calibration

    The blocking standard is in [STANDARD_FILE] (`references/blocking-standard.md`).
    Read it. Apply it with one loosening, the Carried class. Sort every
    problem into one of three:

    **Blocking** (enters the fix loop):
    - a spec requirement or acceptance criterion the task covers is not met
    - wrong behaviour in ordinary use, or visible to a user
    - data loss or wrong state on a path the task implements
    - a test that cannot fail for the requirement it is tied to, or that
      checks the wrong layer
    - work that follows the plan and breaks the spec

    Everything else on the shared list blocks a task as it blocks a branch:
    a regression of existing behaviour, a security or permissions defect,
    unsafe command execution.

    **Carried** (the task passes; the final review rules on the item):
    - a defect that needs a rare condition to show, such as a race, a retry,
      a crash at a particular moment or malformed outside input, unless it
      falls under data loss or wrong state above
    - a missing behaviour or test that is nice to have and that no
      requirement asks for

    Every carried item states the condition that triggers it and what goes
    wrong. A security defect is never carried, whatever triggers it. When you
    cannot tell whether a condition is ordinary or rare, carry the item.

    **Minor**: style, naming and polish.

    If the plan or brief explicitly mandates something this standard calls a
    defect (a test that asserts nothing, verbatim duplication of a logic
    block), that IS a finding — report it as Blocking, labeled
    plan-mandated. The plan's authorship does not grade its own work; the
    controller rules on it with the spec as the authority.
    Acknowledge what was done well before listing issues — accurate praise
    helps the implementer trust the rest of the feedback.

    ## Output Format

    ### Spec Compliance

    - ✅ Spec compliant | ❌ Issues found: [what's missing/extra/misunderstood,
      with file:line references]
    - ⚠️ Cannot verify from diff: [requirements you could not verify from the
      diff alone, and what the controller should check — report alongside the
      ✅/❌ verdict for everything you could verify]

    ### Strengths
    [What's well done? Be specific.]

    ### Issues

    #### Blocking
    #### Carried
    #### Minor

    For each issue: file:line, what's wrong, why it matters, how to fix
    (if not obvious). For each carried item, also the condition that
    triggers it and what goes wrong.

    ### Tests

    One line per test the task added or changed:
    `<test name> — fails for: <wrong implementation>` or
    `<test name> — CANNOT FAIL: <why>`.

    ### Assessment

    **Task quality:** [Approved | Needs fixes] — Approved when nothing is
    Blocking; Carried and Minor items do not prevent approval.

    **Reasoning:** [1-2 sentence technical assessment]
```

## Placeholders

- `[MODEL]` — REQUIRED: the strongest tier, per the Models table in SKILL.md
- `[BRIEF_FILE]` — REQUIRED: the task brief file (`bash <skill directory>/scripts/task-brief PLAN N`,
  run by its absolute path, from the working tree you're executing in,
  prints the path; same file the implementer worked from)
- `[REPORT_FILE]` — REQUIRED: the file the implementer wrote its detailed
  report to
- `[BASE_SHA]` — commit before this task
- `[HEAD_SHA]` — current commit
- `[STANDARD_FILE]` — REQUIRED: the absolute path of this skill's
  `references/blocking-standard.md`
- `[DIFF_FILE]` — REQUIRED: the path printed by
  `bash <skill directory>/scripts/review-package --task N PLAN_FILE BASE HEAD` (run by its
  absolute path, from the working tree you're executing in; the package never
  enters the controller's context)

**Reviewer returns:** Spec Compliance verdict (✅/❌/⚠️), Strengths, Issues
(Blocking/Carried/Minor), per-test counterexamples, Task quality verdict
