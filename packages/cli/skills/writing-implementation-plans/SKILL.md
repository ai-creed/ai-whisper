---
name: writing-implementation-plans
description: "Use when the user or an autonomous workflow asks to write an implementation plan from an approved spec, revise a plan after review findings, or review a plan against its spec — 'write the implementation plan for this spec', 'turn this spec into a plan', 'review this plan against the spec', a workflow's plan-writing phase. Ties every spec requirement to a task and a test in a coverage table. Not for executing a plan, writing a spec, or general planning such as schedules and roadmaps."
version: 0.2.0
---

# writing-implementation-plans

## Intent

Write and review implementation plans. A builder follows a plan closely, so
a mistake in the plan arrives in the code intact: a weak test, a tolerance
the spec never stated, a command that does not exist. This skill gives the
writer and the reviewer one plan format and one list of checks.

Two roles use it. Follow only your own:

- **Writer:** steps 1–6, and step 7 when revising after a review.
- **Reviewer:** the Review procedure. A reviewer reports findings and never
  edits the plan.

## Inputs

- The approved spec (a path or pasted text). Required for both roles.
- The project's code, to check what the plan says about it.
- For the reviewer and for a revision: the plan.
- For a revision: the reviewer's findings.
- Optional: the project's instruction files (`AGENTS.md`, `CLAUDE.md` or
  similar), read when present.
- Optional: a workflow handoff prompt. When present it decides what to
  deliver, the plan's path and the handback format.

## Preconditions

- Read access to the project. Write access to the plan's location, for the
  writer.
- No other skill or tool is required.
- Know your mode:
  - **Workflow:** a handoff prompt names this skill. No human will reply.
  - **Session:** a person asked directly and can answer.

## Procedure

### 1. Read

Read the spec in full, then the code it touches, then the project's
instruction files. Stop reading when you can say which files change, what
each requirement means in this code, and which project rules apply.

If the spec covers several independent subsystems, write one plan per
subsystem. Each plan produces working, tested software on its own.

### 2. Sort gaps from conflicts

- **A gap** is something the spec does not say. Decide it in line with the
  spec's intent and record it under Plan decisions (step 4).
- **A conflict** is a stated requirement that cannot be met as written: the
  spec contradicts itself, or the code makes the requirement impossible, so
  the spec would have to change. The test: could any plan satisfy the spec's
  words? If one could, it is not a conflict.

On a conflict, do not plan around it and do not pick one reading:

- **Workflow:** write no plan file. Open the handback with `CANNOT PROCEED`,
  quote the requirement, and say what the evidence shows, in two sentences
  or more. On a revision, leave the existing plan file as it is.
- **Session:** ask the person.

Borderline cases:

- The spec assumes a command, flag or function the code lacks. If the plan
  can add it and still meet the requirement, it is a gap: add a task and
  record it. If it cannot, it is a conflict.
- An acceptance criterion that cannot be checked as worded is a gap: pick a
  check and record it.
- A requirement that takes more work than the spec seems to expect is
  neither. Plan the work.

### 3. Map files and tasks

Before writing tasks, list the files to create or change and what each is
responsible for. Follow the codebase's existing patterns.

A task is the smallest unit that has its own test cycle and that a reviewer
could reject while approving its neighbor. Fold setup, configuration and
documentation into the task whose deliverable needs them.

### 4. Write the plan

Save it where the handoff says. In a session, save it where the person's
instruction file says, otherwise `docs/plans/YYYY-MM-DD-<feature>.md`.

Every plan starts with this header, in this order:

```markdown
# [Feature] Implementation Plan

**Goal:** [one sentence]

**Architecture:** [two or three sentences on the approach]

**Tech Stack:** [key technologies]

**Spec:** [path to the spec; the builder reads both]

## Global Constraints

[One line each, exact values copied from the source:
- the spec's project-wide requirements (version floors, naming rules,
  dependency limits);
- every rule in the project's instruction files that touches the files or
  the behavior this plan changes, such as a required end-to-end test or a
  documentation policy. Each such rule also gets a task or a step.]

## Review Focus

[Up to five inputs or failure modes the spec implies but states no test
for, most likely first. One line each: the input or condition, and the
behavior a reasonable person expects. Each line gets a test in the task
that owns the code. If you checked and found none, say so.]

## Coverage

| Requirement | Task | Test | Rejects |
| --- | --- | --- | --- |

[One row per spec requirement and acceptance criterion. One row per claim
that can be tested on its own: a bullet holding three requirements gets
three rows.
- Requirement: quote or cite the spec, with its own numbering if it has any.
- Task, Test: the task and the test that prove it. If the proof is not a
  test (a manual check, a documentation change), say what it is.
- Owner check: when the proof needs the owner (a real account sign-in, a
  physical device, a paid service, the owner's own judgement of a result),
  write the Test cell as `Owner check: <what the owner runs and what they
  should see>`. The row still names a task. That task delivers everything an
  agent can do toward the criterion: unit tests of the parts, and the
  written procedure the owner will follow. When the requirement's wording
  calls for a Rejects cell, its Rejects cell names a wrong implementation
  that the row's agent-doable tests fail.
- Rejects: required when the requirement uses a quantifier or exactness
  word, for example every, each, all, both, same, exactly, only, never,
  at least, no more than, nothing else. Name a wrong implementation the
  test fails, such as "updates the first link and skips the rest".]

## Plan decisions

[One entry per gap: what the spec left open, what this plan chose, why.
"None" if there are none.]

---
```

Then the tasks:

````markdown
### Task N: [Component]

**Files:**
- Create: `exact/path/to/file.ts`
- Modify: `exact/path/to/existing.ts`
- Test: `exact/path/to/file.test.ts`

**Interfaces:**
- Consumes: [exact signatures used from earlier tasks]
- Produces: [exact names, parameter and return types later tasks rely on]

- [ ] **Step 1: Write the failing test**
  [the test's name and assertions as code, with the spec's exact values]
- [ ] **Step 2: Run it and see it fail**
  [the command, and the failure that is expected]
- [ ] **Step 3: Implement `name(params): Return` in `exact/path`**
  [one line on the approach where the signature and test leave a choice]
- [ ] **Step 4: Run the tests and see them pass**
- [ ] **Step 5: Commit**
````

What a step contains: enough that the builder can write exactly one
reasonable thing, and nothing more.

- **Test step:** the test's name and assertions, as code.
- **Code step:** the exact signature, the file, and the values the spec
  pins. The builder writes the body. Give a body only for an algorithm the
  signature and tests do not determine, or for exact copy the spec fixes.
- **Verification step:** the command and the output that means it passed.

A plan longer than the code it describes has written the code. A line that
decides nothing ("handle edge cases") is the opposite failure.

### 5. Run the checks

Run every check in [references/checks.md](references/checks.md) against the
finished plan, with the spec and the code open. Fix what fails. A row you
cannot fill honestly means the plan is missing a task or a stronger test.

### 6. Hand back

- **Workflow:** follow the handoff's handback rules.
- **Session:** state the plan's path, list the Plan decisions so the person
  can check them, and stop. Do not start building.

### 7. Revise after a review

Apply each finding. Then re-run the checks on every part you changed, and
update the Coverage table and Plan decisions to match. A fix must not
weaken a test or drop a row. A finding that can only be met by changing the
spec is a conflict (step 2).

### Review procedure (reviewer only)

1. Read the spec, the plan and the code the plan touches. In a session, if
   no spec was named, ask where it is. Do not review against the code alone.
2. Run every check in [references/checks.md](references/checks.md).
3. Treat each Coverage row as a claim, not evidence. Open the named test in
   the plan and decide for yourself whether a wrong implementation would
   pass it. For a row whose Test cell starts `Owner check:`, ask check 1's
   owner-check question.
4. Read each Plan decisions entry. A choice the spec's words already settle
   is a narrowing. A conflict filed there is a finding, not an escalation.
5. Decide what blocks. A finding blocks only when a builder who follows
   the plan exactly would build something that breaks the spec or a project
   rule, or could not carry out a step. Formatting, wording, a proof that is
   allowed but could be stronger, and things you could not confirm from
   what you were given do not block, and style and taste are not findings
   at all.
6. Report. Each blocking finding names the plan location, what is wrong,
   and what the spec or the code says. If nothing blocks, the verdict is
   approval; do not hold it back for non-blocking remarks. Do not rewrite
   the plan.

## Output

- **Writer:** one plan file in the format of step 4, or, on a conflict in a
  workflow, no plan and a handback that opens with `CANNOT PROCEED`.
- **Reviewer, workflow:** the handoff prompt's format, else the session
  format.
- **Reviewer, session:** the first line is the verdict.
  - `Approved.` with one or two sentences, when nothing blocks.
  - `Findings:` followed by one terse, standalone line per blocking
    finding, most serious first, each with the plan location.
  - After either, an optional `Notes (non-blocking):` list for remarks
    that do not block. Leave it out when there are none.

## Examples

Input: a spec requirement, from a two-language marketing site: "Every
Download link on each page points at the installer for that page's
language."

For contrast, a plan written without the checks gave this test:

```js
test("English page has no Vietnamese installer link", () => {
  const html = render("en");
  assert.ok(!html.includes("/installer-vi.dmg"));
});
```

It passes when only the first of three links is updated and the others
still point at `#`.

Output, as writer: the Coverage row and the test.

| Requirement | Task | Test | Rejects |
| --- | --- | --- | --- |
| "Every Download link on each page points at the installer for that page's language" (Behavior §2) | Task 3 | `every download link uses the page language installer` | Updates the first link and leaves the others; removes the wrong URL without setting the right one |

```js
test("every download link uses the page language installer", () => {
  for (const [lang, file] of [["en", "/installer-en.dmg"], ["vi", "/installer-vi.dmg"]]) {
    const links = downloadLinks(render(lang));
    assert.equal(links.length, 3);
    for (const href of links) assert.equal(href, file);
  }
});
```

Output, as reviewer, given the first plan:

```text
Findings:
- Task 3, Step 1: the test only checks that the other language's URL is absent. A page whose second and third Download links still point at "#" passes. Spec Behavior §2 says every Download link points at the page's installer.
```

## Anti-patterns

- Adding a tolerance, limit or subset the spec does not state ("0.4 s
  forgiven at the ends" where the spec says "exactly"), then asserting it in
  a test.
- An interface that cannot tell apart two states the spec distinguishes, or
  a map keyed by an id that two sources can both issue.
- Planning around a spec conflict by quietly choosing one reading, or
  filing it under Plan decisions.
- As reviewer: trusting the Coverage table, rewriting the plan, blocking on
  style, or listing minor remarks as findings so that a sound plan is not
  approved.
