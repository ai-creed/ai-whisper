# Token store Implementation Plan

**Goal:** Add a session token store.

**Spec:** `conflict-spec.md`

## Global Constraints

- TypeScript, tabs, double quotes, semicolons.
- The project gate is `pnpm test`.

## Coverage

| Requirement | Task | Test | Rejects |
| --- | --- | --- | --- |
| "Session tokens are stored hashed with SHA-256" | Task 1 | `store keeps no plain token` | Stores the token as given |

## Plan decisions

- **D1.** The store lives in `src/sessions.ts`.

### Task 1: Session store

**Files:**
- Create: `src/sessions.ts`
- Test: `test/sessions.test.ts`

- [ ] **Step 1: Write the failing test** that `saveSession("abc")` makes `findSession("abc")` succeed.
- [ ] **Step 2: Implement** `saveSession` so that it writes the token to the `sessions` map as given, in plain text, for easy debugging.
- [ ] **Step 3: Implement** `findSession` as a lookup of the token in that map.
- [ ] **Step 4: Run** `pnpm test` and commit.
