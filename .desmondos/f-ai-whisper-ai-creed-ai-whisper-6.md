Issue: https://github.com/ai-creed/ai-whisper/issues/6

Only the files listed under the heading `## Scope` may change. Nothing inside another section adds to that list.

## Task

Make every pause of a workflow take its own workspace snapshot. Resuming a paused workflow sets `pauseSnapshotRef` to `null` in the workflow context (`resumeWorkflow` in `packages/broker/src/control/workflow-control.ts`), and `haltWorkflowForRecovery` does the same for a paused workflow. `maybeCaptureQuiesceSnapshot` treats any value other than `undefined` as already captured, so a later pause takes no snapshot, and the next resume has a null ref and its notice lists no changed files. Fix it so each pause starts without a marker, and the resume notice lists the files changed during that pause.

## Approved approach

1. In `packages/broker/src/control/workflow-control.ts`, in the transaction inside `pauseWorkflow`, change the `updateWorkflowContext` patch from `{ pausedAt: input.now }` to `{ pausedAt: input.now, pauseSnapshotRef: undefined }`. `updateWorkflowContext` spreads the patch over the existing context and stores it with `JSON.stringify`, which drops keys whose value is `undefined`, so the old marker is removed from the stored context. Add a short comment there: each pause takes its own snapshot, so the marker left by an earlier pause or resume (`null` counts as already captured) is removed; `undefined` drops the key when the context is serialized.

2. Leave the rest of the production code as it is. The `maybeCaptureQuiesceSnapshot` call at the end of `pauseWorkflow` then captures right away when no accepted handoff is in flight, and the existing call in `handoffBackRelay` captures at handback otherwise. Do not change the `!== undefined` check in `maybeCaptureQuiesceSnapshot`: within one pause, `null` must keep meaning that the snapshot was tried and is unavailable. Do not change the `null` resets in `resumeWorkflow` and `haltWorkflowForRecovery`. Clearing at pause time also covers workflows already stored with `null`.

3. In `test/workflow-lifecycle.test.ts`, add two tests to the `workflow lifecycle (halt/resume/cancel)` describe block, next to the existing paused-resume tests, using `setupWithGitWorkspace()`:
   a. Repeated pause, nothing in flight: write a second file `notes.md` in `dir`, then add and commit it with `execFileSync("git", ["-C", dir, ...])`. Pause, edit `spec.md`, resume, and check that the notice contains `- spec.md`. Pause again and check that `pauseSnapshotRef` matches `/^[0-9a-f]{7,40}$/`. Edit `notes.md`, resume, and check that `resumeNotice` contains `- notes.md` and does not contain `- spec.md`.
   b. Repeated pause with a handoff in flight: start a phase run with `broker.control.beginPhaseRun`, using the same arguments as `setupWithPhase`. Pause and resume once with no edits and no message. Accept the handoff with `acceptRelayHandoff`, then pause again and check that the context has no own `pauseSnapshotRef` key. Record the handback with `handoffBackRelay`, using the same arguments as the existing in-flight pause test, and check that `pauseSnapshotRef` now matches `/^[0-9a-f]{7,40}$/`. Edit `spec.md`, resume, and check that `resumeNotice` contains `- spec.md`.
   Use increasing `now` timestamps. Do not change existing tests.

## Scope

- `packages/broker/src/control/workflow-control.ts`
- `test/workflow-lifecycle.test.ts`

## Acceptance checks

- `pnpm vitest run test/workflow-lifecycle.test.ts` passes, including the two new repeated-pause tests.
- Both new tests fail when the `pauseSnapshotRef: undefined` change in `pauseWorkflow` is reverted, and pass with it.
- In a git workspace, after pause, resume and a second pause with no accepted handoff in flight, `pauseSnapshotRef` in the workflow context is a commit SHA, not `null`; a tracked file edited during the second pause is listed in the next `resumeNotice`, and a file edited only during the first pause is not.
- When the second pause lands while an accepted handoff is in flight, the workflow context has no `pauseSnapshotRef` key until the handback is recorded; after that it holds a commit SHA, and the next `resumeNotice` lists a tracked file edited after the handback.
- `pnpm vitest run test/notice-path-control.test.ts test/notice-path-escalation.test.ts test/workflow-halt-for-recovery.test.ts test/workflow-repository.test.ts` passes with those files unchanged.
- `pnpm typecheck` reports no errors.
