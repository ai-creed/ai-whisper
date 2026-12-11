Issue: https://github.com/ai-creed/ai-whisper/issues/5

Only the files listed under the heading `## Scope` may change. Nothing inside another section adds to that list.

## Task

Isolate the vitest suite from `AI_WHISPER_*` variables inherited from the caller's environment. When `pnpm test` runs from a mounted session, that session's variables leak into unrelated tests. For example, `connectAgentCommand` (packages/cli/src/runtime/broker-connect.ts:103) falls back to `process.env.AI_WHISPER_COLLAB` when no `env` is passed, so the calls in test/agent-command-connect.test.ts and test/cli-turn-done.test.ts that omit `env` resolve the session's collab instead of their fixture's. The only vitest setup file, test/setup-color.ts, does not clear these variables. Clear them before each test file loads, so results are the same whether or not they are set. Production code must not change: the environment fallback is intended behaviour.

## Approved approach

1. Create `test/setup-env.ts`. Export `clearInheritedWhisperEnv(env: NodeJS.ProcessEnv = process.env): void`, which loops over `Object.keys(env)` and deletes every key that starts with `AI_WHISPER_`, except those in a small constant set of kept names. That set contains only `AI_WHISPER_EVAL_TOOLCHAIN`, because test/eval-grade.test.ts:9 reads it at module load as a deliberate path override for the eval toolchain. Say so in a short comment. Call `clearInheritedWhisperEnv()` once at the top level of the module, so it takes effect when vitest loads the file as a setup file.
2. In `vitest.config.ts`, change `setupFiles` to `["test/setup-env.ts", "test/setup-color.ts"]`. Use `setupFiles`, not `globalSetup`, so the cleanup runs in the test worker before each test file is imported. Leave `test/setup-color.ts` as it is.
3. Create `test/setup-env.test.ts`, which imports `clearInheritedWhisperEnv` from `./setup-env.ts` and calls it on plain objects, not on `process.env`. Cover: `AI_WHISPER_COLLAB`, `AI_WHISPER_AGENT` and `AI_WHISPER_STATE_ROOT` are removed; `AI_WHISPER_EVAL_TOOLCHAIN` is kept with its value; unrelated keys such as `PATH` and `FORCE_COLOR` are untouched.
Do not edit the two failing test files or anything under `packages/`. Tests that set `AI_WHISPER_*` themselves keep working, because they do so after the setup file has run.

## Scope

- `test/setup-env.ts` (new)
- `test/setup-env.test.ts` (new)
- `vitest.config.ts`

## Acceptance checks

- `AI_WHISPER_COLLAB=nope pnpm vitest run test/agent-command-connect.test.ts test/cli-turn-done.test.ts` passes all 17 tests.
- `env -u AI_WHISPER_COLLAB pnpm vitest run test/agent-command-connect.test.ts test/cli-turn-done.test.ts` also passes all 17 tests.
- `pnpm vitest run test/setup-env.test.ts` passes, showing that inherited `AI_WHISPER_*` keys are removed, `AI_WHISPER_EVAL_TOOLCHAIN` is kept and unrelated keys are untouched.
- `AI_WHISPER_COLLAB=nope AI_WHISPER_AGENT=claude pnpm test` gives the same pass/fail result as `pnpm test` with no `AI_WHISPER_*` variables set.
- `pnpm typecheck` and `pnpm lint` report no errors in `test/setup-env.ts`, `test/setup-env.test.ts` or `vitest.config.ts`.
