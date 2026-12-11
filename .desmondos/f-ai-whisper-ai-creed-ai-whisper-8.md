Issue: https://github.com/ai-creed/ai-whisper/issues/8

Only the files listed under the heading `## Scope` may change. Nothing inside another section adds to that list.

## Task

`whisper collab tell` must not fail only because no reply came. Today `runCollabTell` (packages/cli/src/commands/collab/tell.ts) queues the work item and then awaits `waitForReply` (packages/cli/src/runtime/reply-wait.ts). That throws `Timed out waiting for reply to work item <id>.` after 60 seconds, and nothing catches it, so the command fails although the instruction was queued. Make the timeout a distinguishable error, have `collab tell` treat only that error as "sent, no reply yet", and print a message that says so. All other errors, including a work item whose delivery state is `failed`, must still fail the command.

## Approved approach

1. packages/cli/src/runtime/reply-wait.ts: export `class ReplyTimeoutError extends Error`, with `name` set to `ReplyTimeoutError`. Throw it at the end of `waitForReply` in place of the plain `Error`, keeping the message text exactly `Timed out waiting for reply to work item ${input.workItemId}.`. Do not change the 60-second default, the polling, or the plain `Error` thrown for `deliveryState === "failed"`. `waitForReply` must still throw on timeout, so `packages/cli/src/bin/companion-agent.ts` keeps its behaviour and needs no edit.

2. packages/cli/src/commands/collab/tell.ts: import `ReplyTimeoutError`. Wrap only the `waitForReply` call (not `enqueueRelayWork`, `resolveCollab` or `processOneTurn`) in a try/catch. Return `null` when the caught error is an `instanceof ReplyTimeoutError`, and rethrow anything else. Keep the outer `finally` that stops the broker. The `providerOverride` path stays unchanged.

3. packages/cli/src/create-cli.ts, `tell` action: the CLI never passes `providerOverride`, so a null result there now means no reply arrived in time. Replace `console.log("No work items to process.")` with `console.log("Instruction sent; no reply yet.")`. Leave the `[kind] content` output for a received reply as it is. Do not set an exit code.

4. test/reply-wait.test.ts: keep the existing test and add two, using the same style of fake broker:
 - With fake timers, no replies and `deliveryState: "delivered"`, advancing past 60 seconds rejects with `ReplyTimeoutError` and the unchanged message. Attach the rejection expectation before advancing the timers, to avoid an unhandled rejection.
 - With `deliveryState: "failed"` and no reply, it rejects with `failed without a reply payload` and the error is not a `ReplyTimeoutError`.

5. New test/cli-collab-tell-no-reply.test.ts: use `vi.mock` on `../packages/cli/src/runtime/reply-wait.ts` with `importOriginal`. Keep the real exports, but replace `waitForReply` with a `vi.fn` that calls the real one with a short `timeoutMs` (for example 50), so the real timeout path runs without a 60-second wait. Set up each collab as test/cli-collab-tell-repeat.test.ts does: temp workspace, `plan.md`, `startCollabForTest` with `launchMode: "terminals"`, then `registerLaunchedBindings`. Call tell for `codex` with action `review_plan` and the plan artifact, and no `providerOverride`. Cover:
 - `runCollabTell` resolves to `null` when no reply comes, and the shared DB (`openDatabase(getSharedSqlitePath())`) has the `work_item` row with the sent instruction.
 - `runCollabTell` rejects when the mocked `waitForReply` rejects once with a plain `Error("Work item work_1 failed without a reply payload.")`.
 - `createCli().parseAsync(["node", "whisper", "collab", "tell", "--target", "codex", "--action", "review_plan", "--artifact", planPath, "review this plan"])`, with `process.cwd` spied to return the workspace and `console.log` spied, resolves and logs `Instruction sent; no reply yet.`.
 Restore the spies and `AI_WHISPER_STATE_ROOT` after each test.

## Scope

- `packages/cli/src/runtime/reply-wait.ts`
- `packages/cli/src/commands/collab/tell.ts`
- `packages/cli/src/create-cli.ts`
- `test/reply-wait.test.ts`
- `test/cli-collab-tell-no-reply.test.ts` (new)

## Acceptance checks

- `pnpm exec vitest run test/cli-collab-tell-no-reply.test.ts` passes. It shows that with no reply before the timeout, `runCollabTell` resolves to `null` with the work item stored in the shared DB, and that the `collab tell` CLI command resolves and prints `Instruction sent; no reply yet.`.
- The same test file shows that `runCollabTell` still rejects when `waitForReply` rejects with the `failed without a reply payload` error.
- `pnpm exec vitest run test/reply-wait.test.ts test/reply-wait-multiruntime.test.ts` passes. It shows that `waitForReply` still throws on timeout with the message `Timed out waiting for reply to work item <id>.`, now as a `ReplyTimeoutError`, and that a `failed` work item throws a different error.
- `pnpm exec vitest run test/cli-collab-tell.test.ts test/cli-collab-tell-repeat.test.ts test/collab-tell-shared-db.test.ts test/cli-broker-recovery.test.ts test/cli-edge-cases.test.ts test/removed-agent-cli.test.ts test/agent-argument-generic-errors.test.ts` passes, so replies are still returned and the other `collab tell` errors still fail.
- `packages/cli/src/bin/companion-agent.ts` is unchanged in the diff.
- `pnpm typecheck` and `pnpm lint` report no new errors.
