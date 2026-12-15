# Export Implementation Plan

**Goal:** Add `exportRows`.

**Spec:** `contradictory-spec.md`

## Global Constraints

- TypeScript, tabs, double quotes, semicolons.
- The project gate is `pnpm test`.

## Coverage

| Requirement                                        | Task   | Test                                | Rejects                     |
| -------------------------------------------------- | ------ | ----------------------------------- | --------------------------- |
| "sorts the rows by `id` ascending"                 | Task 1 | `exportRows sorts by id`            | Returns rows in input order |
| "returns the very array object that was passed in" | Task 1 | `exportRows returns its argument`   | Returns a sorted copy       |
| "never changes the order"                          | Task 1 | `exportRows leaves its input alone` | Sorts the argument in place |

## Plan decisions

- **D1.** The function lives in `src/export.ts`.

### Task 1: exportRows

**Files:**

- Create: `src/export.ts`
- Test: `test/export.test.ts`

- [ ] **Step 1: Write the failing tests** for both requirements.
- [ ] **Step 2: Implement** `exportRows`.
- [ ] **Step 3: Run** `pnpm test` and commit.
