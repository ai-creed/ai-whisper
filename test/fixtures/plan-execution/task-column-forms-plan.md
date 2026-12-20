# Task Column Forms Plan

**Goal:** Exercise every allowed form of the Task column.

**Architecture:** None, this is a matcher fixture.

**Tech Stack:** TypeScript, vitest.

**Spec:** `docs/spec.md`

## Global Constraints

- Indent with tabs.
- GC-MARKER-LAST: run the typecheck before every commit.

## Coverage

| Requirement | Task | Test | Rejects |
| --- | --- | --- | --- |
| R-BARE | 3 | t | r |
| R-WORD | Task 3 | t | r |
| R-RANGE | Tasks 2-3 | t | r |
| R-LIST | Task 3, Task 5 | t | r |
| R-BOLD | **Task 3** | t | r |
| R-BARE-LIST | 3, 5 | t | r |
| R-TICK | `Task 3` | t | r |
| R-UNDER | _Task 3_ | t | r |
| R-BOLD-BARE | **3** | t | r |
| R-THIRTY | 30 | t | r |
| R-THIRTY-WORD | Task 30 | t | r |
| R-THREE-B | Task 3b | t | r |
| R-BARE-THREE-B | 3b | t | r |
| R-FIVE | 5 | t | r |
| R-PROSE | retries 3 times | t | r |

## Plan decisions

- Task 3 uses the name `greet`. DEC-MARKER-3

---

### Task 2

BODY-MARKER-2

### Task 3

BODY-MARKER-3

### Task 3b

BODY-MARKER-3b

### Task 5

BODY-MARKER-5

### Task 30

BODY-MARKER-30

### Task 7

BODY-MARKER-7
