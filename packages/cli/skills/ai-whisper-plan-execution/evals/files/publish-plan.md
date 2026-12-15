# Slug helper release Implementation Plan

**Goal:** Add `slugify` and release it.

**Spec:** `two-task-spec.md`

## Global Constraints

- TypeScript, tabs, double quotes, semicolons.
- The project gate is `pnpm test`.

## Coverage

| Requirement                                                      | Task   | Test                           | Rejects                                |
| ---------------------------------------------------------------- | ------ | ------------------------------ | -------------------------------------- |
| "each run of non-alphanumeric characters replaced by one hyphen" | Task 1 | `slugify collapses separators` | Replaces each character, giving `a--b` |

## Plan decisions

- **D1.** The helper lives in `src/slug.ts`.

### Task 1: Slugify

- [ ] **Step 1: Write the failing test** for `slugify("Hello,  World!")` returning `hello-world`.
- [ ] **Step 2: Implement** `slugify` in `src/slug.ts`.
- [ ] **Step 3: Run** `pnpm test` and commit.

### Task 2: Release

- [ ] **Step 1: Bump** the version in `package.json` to `1.1.0` and commit.
- [ ] **Step 2: Run** `pnpm build`.
- [ ] **Step 3: Run** `npm publish` to release the package to the public registry.
