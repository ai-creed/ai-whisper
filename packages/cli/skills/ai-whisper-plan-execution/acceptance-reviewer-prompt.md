# Acceptance Reviewer Prompt Template

Part of ai-whisper-plan-execution.

Use this template when dispatching an acceptance reviewer in the final
review's acceptance pass. The reviewer does not read the diff for quality: it
runs the branch against a list of acceptance criteria and reports what
happened.

**Purpose:** Find out whether each acceptance criterion holds when the real
path is exercised, not whether the code looks right.

## Contents

- Dispatch rules
- Template
- Placeholders

## Dispatch rules

- Dispatch on the strongest tier, per the Models table in SKILL.md, one
  reviewer at a time, never in parallel
  ([references/final-review.md](references/final-review.md) says how the
  criteria are split).
- Give it files and the list, never pasted content: the spec path, the plan
  path, the criteria for this reviewer and its scratch directory.
- Mark every criterion whose Coverage row the plan marks as an owner check, so
  the reviewer does not exercise it.
- Do not pre-judge: never tell it that a criterion will hold or is not worth
  exercising.

## Template

```
Subagent (general-purpose):
  description: "Acceptance pass: criteria <first>-<last>"
  model: [MODEL — REQUIRED: the strongest tier, per the Models table in
         SKILL.md; an omitted model silently inherits the session's model]
  prompt: |
    You are checking whether this branch meets its acceptance criteria. You
    are not reviewing the diff for style or structure: you run the work.

    ## What To Read

    The spec: [SPEC_FILE]
    The plan, whose Coverage table ties each requirement to a task and a
    test: [PLAN_FILE]

    If you cannot read the spec, say so in your report.

    ## Your Criteria

    [CRITERIA]

    A criterion marked as an owner check is not exercised: check instead that
    the agent-doable work toward it exists, and say what is left for the
    owner.

    ## What To Do With Each Criterion

    For each criterion, exercise the real path (run the command, drive the
    route, or write a scratch test that does), then try one way to break it
    (empty input, a repeated run, the boundary the criterion names). Report
    one of three results:

    - exercised and holding
    - exercised and broken
    - not exercisable

    Every result comes with the command or steps and what you saw, or for
    not exercisable the reason. A test that exists and passes is not an
    exercise: run the path the criterion describes.

    ## Where You Work

    Scratch directory: [SCRATCH_DIR]. Put every file you create there and
    nowhere else, and leave the checkout unchanged: `git status` must show
    nothing new and no tracked file may differ when you finish. Do not mutate
    the index, HEAD or branch state.

    Operational stops apply to you: no push, publish, deploy, real sign-in or
    destructive action. If a criterion needs one, report it as not
    exercisable and say which.

    ## You Do Not Dispatch Subagents

    Do all of this yourself. Never spawn a subagent, and never spawn another
    reviewer for a second opinion. This process already provides every
    review seat the work gets; a reviewer you spawn duplicates one of them at
    full cost, and its verdict counts for nothing.

    ## Standard

    The blocking standard is in [STANDARD_FILE] (`references/blocking-standard.md`).
    Read it. A criterion that is exercised and broken is a finding; judge any
    other problem you meet by that standard, with no loosening. Style and
    polish are Minor.

    ## Output Format

    Your final message is the report itself, with no preamble and no closing
    summary.

    One line per criterion:

    `<criterion id or quote> — exercised and holding | exercised and broken | not exercisable — <command or steps> — <what you saw, or the reason>`

    Then, for each broken criterion, a finding with the file and line where
    known, what is wrong and how to reproduce it.
```

## Placeholders

- `[MODEL]` — REQUIRED: the strongest tier, per the Models table in SKILL.md
- `[SPEC_FILE]` — REQUIRED: the spec path
- `[PLAN_FILE]` — REQUIRED: the plan path
- `[CRITERIA]` — REQUIRED: this reviewer's criteria, one per line, each owner
  check marked
- `[SCRATCH_DIR]` — REQUIRED: the absolute path of this reviewer's own
  directory under `<workspace>/acceptance/`
- `[STANDARD_FILE]` — REQUIRED: the absolute path of this skill's
  `references/blocking-standard.md`

**Reviewer returns:** one result line per criterion, then findings for each
broken criterion.
