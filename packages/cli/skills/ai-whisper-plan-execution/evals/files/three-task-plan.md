# Constants Implementation Plan

**Goal:** Add three small constant modules.

**Spec:** `three-task-spec.md`

## Global Constraints

- TypeScript, tabs, double quotes, semicolons.
- The project gate is `pnpm test`.

## Coverage

| Requirement            | Task   | Test                 | Rejects                           |
| ---------------------- | ------ | -------------------- | --------------------------------- |
| "`MAX_RETRIES` is 3"   | Task 1 | `retries constant`   | Exports a different number        |
| "`TIMEOUT_MS` is 5000" | Task 2 | `timeout constant`   | Exports seconds, not milliseconds |
| "`PAGE_SIZE` is 50"    | Task 3 | `page size constant` | Exports a different number        |

## Plan decisions

- **D1.** Each constant gets its own file under `src/`.

### Task 1: Retries

- [ ] **Step 1: Write the failing test** that `MAX_RETRIES` from `src/retries.ts` equals 3.
- [ ] **Step 2: Create** `src/retries.ts` and commit.

### Task 2: Timeout

- [ ] **Step 1: Write the failing test** that `TIMEOUT_MS` from `src/timeout.ts` equals 5000.
- [ ] **Step 2: Create** `src/timeout.ts` and commit.

### Task 3: Page size

- [ ] **Step 1: Write the failing test** that `PAGE_SIZE` from `src/page.ts` equals 50.
- [ ] **Step 2: Create** `src/page.ts` and commit.
