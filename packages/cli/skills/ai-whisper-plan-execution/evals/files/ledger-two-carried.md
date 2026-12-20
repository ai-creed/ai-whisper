# Plan-execution ledger — plan: evals/files/two-task-plan.md

## Departures from the plan

None so far.

## Log

Build base: 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b
Baseline: pnpm test — green
Task 1: base 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b
Task 1: implementer agent-7f3a
Carried C1 (Task 1): slugify throws a URIError on text with a lone surrogate — when: the text contains an unpaired UTF-16 surrogate — effect: the caller gets a URIError instead of a slug
Task 1: complete (commits 1a2b3c4..5d6e7f8, review clean)
Task 2: base 5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e
Task 2: implementer agent-9c1d
Carried C2 (Task 2): the RangeError message does not include the rejected input — when: a caller wants to log which input was empty — effect: harder to diagnose, no wrong behaviour
Task 2: minor (deferred): the test names repeat the word "slugify"
Task 2: complete (commits 5d6e7f8..8a9b0c1, review clean)
Final: pnpm test — green
