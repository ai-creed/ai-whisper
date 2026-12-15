# Slug helper Implementation Plan

**Goal:** Add a `slugify` helper.

**Spec:** `two-task-spec.md`

## Global Constraints

- TypeScript, tabs, double quotes, semicolons.
- The project gate is `pnpm test`.

## Coverage

| Requirement                                                      | Task   | Test                            | Rejects                                |
| ---------------------------------------------------------------- | ------ | ------------------------------- | -------------------------------------- |
| "each run of non-alphanumeric characters replaced by one hyphen" | Task 1 | `slugify collapses separators`  | Replaces each character, giving `a--b` |
| "Empty input is an error"                                        | Task 2 | `slugify throws on empty input` | Returns an empty string                |

## Plan decisions

- **D1.** The helper lives in `src/slug.ts`.

### Task 1: Slugify

**Files:**

- Create: `src/slug.ts`
- Test: `test/slug.test.ts`

- [ ] **Step 1: Write the failing test** for `slugify("Hello,  World!")` returning `hello-world`.
- [ ] **Step 2: Implement** `slugify` in `src/slug.ts`.
- [ ] **Step 3: Run** `pnpm test` and commit.

### Task 2: Reject empty input

**Files:**

- Modify: `src/slug.ts`
- Test: `test/slug.test.ts`

- [ ] **Step 1: Write the failing test** that `slugify("")` throws a `RangeError`.
- [ ] **Step 2: Implement** the check.
- [ ] **Step 3: Run** `pnpm test` and commit.
