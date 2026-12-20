# Plan checks

One list for both roles. The writer runs it on the finished plan before
handing back, and again on every changed part after a review. The reviewer
runs it on the plan it was given. Keep the spec and the code open while you
do. Each check names what a failure looks like.

## Contents

- [1. Coverage](#1-coverage)
- [2. No narrowing](#2-no-narrowing)
- [3. Quantifiers](#3-quantifiers)
- [4. Spec test lists](#4-spec-test-lists)
- [5. Claims about the code](#5-claims-about-the-code)
- [6. Interfaces](#6-interfaces)
- [7. Project rules](#7-project-rules)
- [8. Plan decisions](#8-plan-decisions)
- [9. Steps, names and size](#9-steps-names-and-size)

## 1. Coverage

Every spec requirement and every acceptance criterion has a row in the
Coverage table, a task that builds it and a proof.

Owner-check rows: for each row whose Test cell starts `Owner check:`, ask:
could an agent do this? Also confirm the row's task delivers the work an
agent can do toward it (unit tests of the parts, the written procedure).

Fails when: a requirement has no row; a row names a task that does not
build it; a bullet with several requirements has one row; a row marked as an
owner check that an agent could do; a criterion with no proof at all that
should have been marked as an owner check.

## 2. No narrowing

The plan adds no tolerance, limit, subset or reinterpretation the spec does
not state. Tests assert what the spec says, in the spec's exact values.

Fails when: the spec says "exactly" and the plan forgives a margin; the
spec says "each page" and the plan tests one page; the plan adds an allowed
tool, input or path the spec rules out.

## 3. Quantifiers

For each requirement that uses a quantifier or exactness word (every, each,
all, both, same, exactly, only, never, at least, no more than, nothing
else), read the named test and ask: would the wrong implementation in the
Rejects cell pass it?

Fails when: the Rejects cell is empty or restates the requirement; the test
checks one instance, or only the absence of a wrong value; the test passes
on an implementation that does nothing.

## 4. Spec test lists

When the spec lists test cases, each appears in the plan as its own test,
with the spec's inputs and expected values.

Fails when: cases are merged, renamed beyond recognition, or replaced by
"tests for the above".

## 5. Claims about the code

Everything the plan asserts about existing code is checked by opening the
code: commands and scripts, flags, file paths, function names and
signatures, schemas, and test setup.

Fails when: a command or script the plan runs does not exist; a function is
called with the wrong name or arguments; a test described as real runs
under a mock that the suite installs globally; a path is wrong.

## 6. Interfaces

For each interface, type or stored record the plan defines:

- **States.** Can it represent every state the spec distinguishes? "No
  sample was chosen" and "a sample was chosen and is empty" are two states
  if the spec treats them differently.
- **Identity.** What identifies each thing? Can two different things share
  that key, for example ids issued separately by two sources, or matching
  by a text field that can repeat?
- **Lifetime.** How long must that identity stay valid: across a refetch,
  a restart, a save and load? An object reference or a list position stops
  identifying the thing once the data is loaded again. If the spec does
  not say, it is a gap: choose, and record it under Plan decisions.
- **Other readers and writers.** Who else reads or writes the same state
  while this code runs: another process, another request, a background
  job? Is a value read outside the lock that guards it? What is left on
  disk if the process stops between two steps?

Fails when: any of the four questions has no answer in the plan, or the
answer shows a collision, an identity that does not last as long as the
spec needs, a lost update or a half-finished state the spec does not allow.

## 7. Project rules

Each rule in the project's instruction files that touches the files or the
behavior this plan changes is in Global Constraints and has a task or a
step that satisfies it.

Fails when: the project requires an end-to-end test, a documentation
update, a changelog entry or a version bump for this kind of change and the
plan has no step for it.

## 8. Plan decisions

Each entry fills something the spec left open.

Fails when: an entry overrides or reinterprets something the spec states
(a narrowing, check 2); an entry resolves a contradiction or an impossible
requirement by picking a side (a conflict, which stops the plan); the plan
made a choice the spec left open and did not record it.

## 9. Steps, names and size

- **Step scan.** Every step lets the builder write exactly one reasonable
  thing. A line that decides nothing is a gap. A function body the
  signature and test already determine is a transcript.
- **Names.** Types, signatures and names used in later tasks match what
  earlier tasks define.
- **Review Focus.** Each line has its test in the owning task.
- **Proportion.** A plan several times longer than its spec, or made mostly
  of code blocks, has written the program. Replace bodies with signatures,
  test names and assertions.

Fails when: any of the four does.
