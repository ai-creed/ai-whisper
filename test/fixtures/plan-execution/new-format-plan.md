# Greeting Plan

**Goal:** Add a greeting helper.

**Architecture:** One small module with a single exported function.

**Tech Stack:** TypeScript, vitest.

**Spec:** `docs/spec.md`

## Global Constraints

- Indent with tabs.
- GC-MARKER-LAST: run the typecheck before every commit.

## Review Focus

Check that every requirement maps to a test that rejects a wrong implementation.

## Coverage

| Requirement | Task | Test | Rejects |
| --- | --- | --- | --- |
| "Greeting ends with an exclamation mark" (Behavior) | Task 3 | `greets with bang` | Drops the mark |
| Error handling section | Task 3, Task 5 | `rejects empty name` | Returns an empty greeting |
| R-RANGE unlocatable requirement | Tasks 2-5 | `range test` | Skips the middle tasks |
| R-THIRTY | Task 30 | `thirty test` | REJ-THIRTY |
| R-THREE-B | Task 3b | `three-b test` | REJ-THREE-B |
| R-NONE | manual check | read the page | REJ-NONE |
| REQ-TWO | Task 2 | `two test` | REJ-TWO |

## Plan decisions

- Task 3 uses the name `greet`. DEC-MARKER-3
- Task 5 retries 3 times. DEC-MARKER-5
- All files use LF line endings. DEC-MARKER-GLOBAL

---

### Task 2

BODY-MARKER-2

### Task 3

BODY-MARKER-3

```ts
### Task 99: inside a fence
const trailing = "two spaces follow";  
```

### Task 3b

BODY-MARKER-3b

### Task 5

BODY-MARKER-5

### Task 6

BODY-MARKER-6

### Task 6b

BODY-MARKER-6b

### Task 30

BODY-MARKER-30
