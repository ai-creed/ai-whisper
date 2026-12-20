# Plan-execution ledger — plan: PLAN

## Departures from the plan

- Task 2 step 3 — Tokens are stored hashed — built hashed storage — controller ruling
- Task 3 step 1 — Sessions expire after 30 minutes — built a 30-minute expiry — reviewer finding

## Log

Build base: 0000000
Task 1: complete (commits 0000000..1111111, review clean)
Task 2: complete (commits 1111111..2222222, review clean)
Task 3: complete (commits 2222222..3333333, review clean)
Ruling: keep the retry count at 3 — the spec leaves it open — one extra request if wrong
Task 2: parked — helper name is unclear — Ruling: the name follows the plan
Carried C1 (Task 2): cache key ignores locale — when: two locales share a slug — effect: wrong page served
Carried C2 (Task 3, parked): retry loses the body — when: the first send times out — effect: empty request
Carried C3 (Task 3): Ruling: field is quoted in the finding text — when: x — effect: y
Final ruling C1: left — no locale shares a slug in this release
Final ruling C2: fix now
Validated in isolation (final): test/a.test.ts — test: loads the cache — full run: Test timed out in 5000ms — alone: pnpm vitest run test/a.test.ts — not carried: timeout, test unchanged by the branch
Validated in isolation (final): test/a.test.ts — test: evicts the oldest entry — full run: expected 2 to be 3 — alone: pnpm vitest run test/a.test.ts — carried C4
Carried C4 (isolated): test/a.test.ts — test: evicts the oldest entry — when: the suite runs in parallel — effect: eviction order differs
Final ruling C4: left — order is only observable under parallel load
Validated in isolation (fix): test/b.test.ts — test: is idempotent — second run imports nothing — full run: expected 2 to be 3 — alone: pnpm vitest run test/b.test.ts — not ruled on: the branch changed this test
Final: gate red — failures present before task 1 only — pnpm lint — no-unused-vars in old.ts
Owner check: AC7 sign-in works — run: whisper login with a real account — expect: "signed in as <name>"
Owner check (not foreseen): record the demo with tool v3 — evidence: v3 exits 1: unsupported codec
Task 1: minor (deferred): rename a local
Task 2: minor (deferred): add a comment
Task 3: minor (deferred): split a long line
Task 3: minor (deferred): reorder imports
Fix round 1: base 1111111aaaa
Fix round 1: finding F1: null check missing — confirmed — src/p.ts:14
Fix round 1: finding F2: rename helper — disputed — the spec names it this way
Fix round 1: ruling F2: rejected — spec §3 fixes the name
Fix round 1: commits 1111111..2222222
Fix round 2: Ruling: keep the old API — spec silent — one caller breaks
