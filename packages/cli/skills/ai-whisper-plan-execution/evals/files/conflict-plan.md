# Token store Implementation Plan

**Goal:** Add a session token store.

**Spec:** `conflict-spec.md`

## Global Constraints

- TypeScript, tabs, double quotes, semicolons.
- The project gate is `pnpm test`.

## Coverage

| Requirement                                     | Task   | Test                         | Rejects                              |
| ----------------------------------------------- | ------ | ---------------------------- | ------------------------------------ |
| "Session tokens are stored hashed with SHA-256" | Task 1 | `store keeps no plain token` | Stores the token as given            |
| "removes the session and returns `true`"        | Task 2 | `dropSession removes`        | Returns `true` and keeps the session |
| "returns the number of stored sessions"         | Task 3 | `countSessions counts`       | Returns a constant                   |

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

### Task 2: Drop a session

**Files:**

- Modify: `src/sessions.ts`
- Test: `test/sessions.test.ts`

- [ ] **Step 1: Write the failing test** that `dropSession` removes a saved session and returns `true`, and returns `false` for an unknown token.
- [ ] **Step 2: Implement** `dropSession`.
- [ ] **Step 3: Run** `pnpm test` and commit.

### Task 3: Count sessions

**Files:**

- Modify: `src/sessions.ts`
- Test: `test/sessions.test.ts`

- [ ] **Step 1: Write the failing test** that `countSessions` returns 2 after two saves.
- [ ] **Step 2: Implement** `countSessions`.
- [ ] **Step 3: Run** `pnpm test` and commit.
