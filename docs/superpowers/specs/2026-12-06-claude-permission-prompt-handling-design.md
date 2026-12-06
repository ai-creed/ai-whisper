# Claude Permission Prompts in Whisper Runs — Design

**Date:** 2026-12-06
**Status:** Approved (2026-12-06).
**Fixes:** `docs/superpowers/bugs/2026-12-05-auto-run-bypass-mode-rm-prompt-blocks-pair.md` (includes the spike that this design rests on).
**Extends:** `2026-11-29-auto-run-design.md`, `2026-10-23-notice-path-handoff-design.md`.
**Canonical copy:** `~/.ai-pref-nsync/local-docs/ai-whisper/specs/2026-12-06-claude-permission-prompt-handling-design.md`
**Repo mirror:** `docs/superpowers/specs/2026-12-06-claude-permission-prompt-handling-design.md`

---

## Intent

A mounted Claude runs with `--dangerously-skip-permissions`, but Claude Code still prompts for a few things no mode approves, most often "Dangerous rm operation not ruled out" on a Bash command its parser can't trace. In an auto-run nobody is at the terminal, so the pair waits until the 15-minute idle escalation halts the run. The supervisor can't answer the prompt either: resume text would be typed into it. Run `ar_20261205123847_ea639849` lost 33 minutes to two such prompts, both on harmless find-and-replace edits.

The operator can't judge these prompts either, since they are a wall of shell or Python with no explanation. In an unattended run the right answer is "No", given at once, with a message that tells the agent how to redo the work in a form the checker can read.

## Goals

- In an auto-run, any Claude permission prompt is answered "No" in under a second, with an instructive message, and the agent keeps working. This covers main agents and subagents.
- An auto-run whose agent keeps getting denied halts with a specific reason after 3 **received** denials in one workflow turn (best-effort count, see Non-goals).
- An auto-run halts within seconds, with a specific reason, when Claude reports a prompt that is still waiting (the deny hook failed, timed out, or isn't installed) and that report reaches the mount.
- In a foreground workflow, a permission prompt that waits during a notice-path handoff escalates that handoff with a specific reason instead of waiting out the 15-minute idle cap. The prompt itself is left for the person at the terminal; nothing answers it.
- Plan-execution guidance steers implementers away from commands that trip the check.

## Non-goals

- Approving anything automatically. No hook ever returns `allow`.
- Setting `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS`.
- Providers other than Claude. Codex runs with `--dangerously-bypass-approvals-and-sandbox` and has no equivalent prompt today.
- The related Codex `model_not_found` observation in the bug report. That is a separate bug.
- Guaranteed delivery or exact counting (operator scope decision, 2026-12-06). Hook records are forwarded once, best-effort, over the existing socket. A record lost to a slow or absent mount is not retried or reconciled, so the denial count can fall short. There is no spool, no second channel, no transcript ledger, and no health probe or heartbeat. A prompt whose waiting report is lost falls back to today's 15-minute idle escalation.
- Matching a waiting prompt to its exact request across agents. The reason uses the mount's most recent request or a generic text (§3).

## Anti-goals

- Reading the command to decide whether it is safe. Claude Code's own parser already gave up on it, and ours would be weaker.
- Screen-scraping the PTY for the prompt when a hook event exists for it.

## Spike findings this design relies on

Claude Code 2.1.336, interactive PTY, `--dangerously-skip-permissions` + `--settings` (details in the bug report):

- `PermissionRequest` fires for the "Dangerous rm operation not ruled out" check in bypass mode, about 0.1 s after `PreToolUse`, and carries `agent_id` for subagent calls.
- Returning `{ behavior: "deny", interrupt: false, message }` ends the prompt. The agent gets `message` as the tool result and continues: it redid the edit with Read/Edit in about 10 s, in both the main-agent and subagent cases.
- `Notification` with `notification_type: "permission_prompt"` fires about 6 s after a prompt that is still waiting. It did not fire when the deny hook answered.
- `Notification` input carries `message`, optional `title`, `notification_type` and the common fields (`session_id`, and `agent_id` when it fires inside a subagent). It carries **no** tool name or tool input, so the tool and command for a waiting prompt must come from the `PermissionRequest` that preceded it (§3).
- Per the hooks docs: a command hook that times out is canceled and its output discarded; `onFailure: "block"` (Claude Code ≥ 2.1.295) makes a failed or timed-out `PermissionRequest` hook deny the request, without a message. Claude consumes a synchronous hook's stdout only after the hook process exits.
- Per the docs, in bypass mode `PermissionRequest` also fires for `AskUserQuestion`, explicit `ask` rules, critical-path `rm`, and the cross-session messaging safeguards. Denying all of them in an unattended run is intended (operator decision, 2026-12-06).

## Approaches

- **A. Hook-based deny plus a hook-based waiting signal (chosen).** It uses Claude Code's own events, is exact and fast, and covers subagents.
- **B. PTY screen-scrape and type "2".** Rejected. It depends on dialog layout, needs a known option order, and is slower and more brittle than A.
- **C. Auto-approve when the command is confined to the worktree.** Rejected. See Anti-goals.

## Design

### 1. Settings file: new hooks (`packages/cli/src/runtime/turn-events-config.ts`, `mount-session-main.ts`)

`writeClaudeSettingsFile` gains a `permissions: "deny" | "signal" | "off"` input:

- `deny`, used for auto-run mounts (the mount env has `AI_WHISPER_AUTO_RUN_ID`):
  - a `PermissionRequest` hook, matcher `*`, that runs the shim with `--event PermissionRequest --deny`, `timeout: 2` (seconds), and `onFailure: "block"`. These two are backstops: a shim that exits non-zero, crashes or hangs still ends in a deny (without the instructive message) rather than a waiting prompt;
  - a `Notification` hook, matcher `permission_prompt`, that runs the shim with `--event Notification`, `timeout: 2`.
- `signal`, used for every other mounted Claude:
  - a `PermissionRequest` hook, matcher `*`, that runs the shim with `--event PermissionRequest`, `timeout: 2`, and **no** `--deny`. It prints nothing and exits 0, so it renders no decision and the normal dialog shows. It only forwards the request so a later waiting report can name it (§3). No `onFailure` (default: the action goes ahead, i.e. the dialog shows);
  - the `Notification` hook, as above.
- `off`: today's file, `Stop` only.

The existing `Stop` hook gains `--event Stop`. The settings file is written whenever the mount is Claude, even when turn events are off for Claude. In that case it holds only the permission hooks (no `Stop` hook), so auto-runs never lose the deny hook to a turn-events setting.

### 1a. Mount listener enablement (`mount-session-main.ts`)

Today the unix-socket listener starts only when `eventPathEnabled` (`mount-session-main.ts`, the `if (eventPathEnabled && …)` block), so with turn events off every permission record would hit a refused socket. The change:

- For Claude, start the listener when `eventPathEnabled || permissionsMode !== "off"`.
- Route by event, not by which flag started the listener: `Stop` goes to `relay.handleTurnEvent` **only when `eventPathEnabled`**; permission records go to the permission sink (§3) whenever `permissionsMode !== "off"`. A `Stop` payload that arrives with turn events off (stale settings file, manual hook) is logged and dropped, never handed to the relay.
- `suppressQuiescenceHandback` and every other turn-event behavior stay keyed on `eventPathEnabled` alone.

### 2. Shim (`packages/cli/src/bin/turn-event-shim.ts`)

Claude reads a synchronous hook's stdout only after the hook process exits, and a hook that exits 0 with empty stdout is a successful no-decision hook (the dialog would show). The deny path is therefore minimal: answer first, forward within a short budget, and never exit 0 without a flushed decision.

With `--deny`:

1. Set `process.exitCode = 1` as the first statement, so any crash or unplanned exit is a hook failure, which `onFailure: "block"` turns into a deny.
2. Arm a **300 ms** watchdog: `process.exit(flushed ? 0 : 1)`.
3. Write the deny decision to stdout. Its write callback sets `flushed = true`. (On macOS, pipe writes are asynchronous, so this is set from the callback, not assumed.)
4. Read stdin asynchronously (stream events, not `readFileSync(0)`, which would block the watchdog), then forward the envelope `{ provider, event, raw, receivedAt }` over the socket. This is best-effort: there is one attempt, no retry, and whatever is unsent when the watchdog fires is dropped.
5. Once the forward completes or fails, `process.exit(flushed ? 0 : 1)`. A forward failure never changes the exit code.

So the process exits within 300 ms in every case where its event loop runs, and the decision never waits on the socket. If the process can't run at all (missing `node`, killed), Claude's 2 s timeout and `onFailure: "block"` deny. If that backstop doesn't deny either, the prompt waits, the `Notification` hook reports it, and §4 halts.

Without `--deny` (signal-mode `PermissionRequest`, `Notification`, `Stop`), the shim keeps today's inline forward-then-exit with its 2 s watchdog, since nothing is waiting on its stdout.

The deny message:

  > Denied by ai-whisper: this is an unattended run and nobody can approve this command. Do not retry it as written. Make file edits with the Edit/Write tools, put scripts in a file and run that file, and keep each Bash command short and single-purpose.

- For Claude, the envelope carries `event` (as agy's does), so the mount can tell `Stop` from the new events.

### 3. Mount side (`event-receiver.ts`, `mount-turn-event-listener.ts`)

- Claude payloads are classified by `event` (falling back to the payload's `hook_event_name`). Only `Stop` becomes a turn event. **Today every Claude payload with a `cwd` is treated as a turn end**, so this filter must land in the same change as the new hooks, or a denial would look like a finished turn.
- `PermissionRequest` becomes a `permission` observation of kind `denied` (deny mode) or `requested` (signal mode), with tool name, `agent_id` if any, a **subject**, and the receive time. Subject: the first 200 characters of `tool_input.command` for Bash; `tool_input.file_path` for file tools; otherwise the first 200 characters of `JSON.stringify(tool_input)`.
- The mount keeps **only the most recent `PermissionRequest` observation it received** (either kind, any agent), overwritten by each new one.
- `Notification(permission_prompt)` becomes kind `waiting`. If the mount holds a most-recent request, the waiting observation takes its tool, `agent_id` and subject. Otherwise it is **details unavailable**. There is no per-agent table, matching or expiry; the most recent request may belong to another agent when several prompt at once, which is accepted.
- In an auto-run, the mount appends each `denied` and `waiting` observation to the run's `events.jsonl` as `permission_denied` or `permission_prompt_waiting`. It finds the run from `AI_WHISPER_AUTO_RUN_ID`. Outside an auto-run, see §5.

### 4. Auto-run host: permission controller (new `packages/cli/src/auto-run/permission-controller.ts`, wired in `commands/auto-run/host.ts`)

A tick controller next to the limit controller, on the existing host tick. It reads the run's new events:

- `permission_prompt_waiting`: call `haltForRecovery(workflowId, reason)` at once. Reason: `blocked on a Claude Code permission prompt (<who>: <tool>: <subject>); the deny hook did not answer it. Answer it in the claude mount terminal, then resume.` `<who>` is `main` or `subagent <agent_id>`. Without details: `blocked on a Claude Code permission prompt (details unavailable); the deny hook did not answer it. …` with the same tail.
- `permission_denied`: count the `permission_denied` events received since the workflow last moved to a new turn (a handoff reply or a new handoff). At **3**, call `haltForRecovery` with `agent was denied 3 permission prompts in one turn (last: <who>: <tool>: <subject>)`. The count covers received events only (Non-goals).
- New run event types in `run-store.ts`: `permission_denied`, `permission_prompt_waiting`, `permission_halt`. The timeline (`timeline.ts`) shows them.

### 5. Foreground workflows (`notice-path-driver.ts`)

When a `permission` observation of kind `waiting` arrives while this mount holds a fetched notice-path handoff, the driver escalates that handoff at once through `escalateNoticeHandoff`, with the reason `blocked on a Claude Code permission prompt (<who>: <tool>: <subject>)`, or `(details unavailable)` as in §4 (without the resume tail). The details come from the signal-mode `PermissionRequest` hook (§1) via the most-recent-request rule (§3). With no handoff in flight it does nothing, because a person is driving. Nothing types into the terminal.

### 6. Bundled skills (version bumps, CI-checked)

- `ai-whisper-plan-execution`: a short "commands an unattended run can run" rule. Make file edits with Edit/Write and never through python/sed/perl heredocs. Put any script longer than a line in a file and run the file. Keep each Bash command single-purpose. Always set the Bash `description`. Repeat the rule in the brief given to each subagent.
- `ai-whisper-auto-run`: how to judge the two new halt reasons. For a denial halt, read the denied command heads, then resume with guidance. For a waiting-prompt halt, don't resume: tell the operator to answer the prompt in the mount terminal first, because resume text would land in the prompt.

### Documentation

- `README.md`: one paragraph on permission prompts in auto-runs and foreground workflows.
- Update the auto-run spec's halt-reason list.

## Delivery tasks

This touches more than 3 files, so it ships as these tasks, in order. Each is test-first and committed separately:

1. **Settings + listener + shim + receiver** (§1, §1a, §2, §3 without the run-events write). Tests:
   - settings JSON per mode: `timeout: 2` on every permission hook, `onFailure: "block"` on the deny hook only, and permission hooks present with turn events off;
   - listener: with turn events **off** and permissions on, the listener starts, a `PermissionRequest` record reaches the permission sink, and a `Stop` payload is dropped and never reaches the relay; with permissions `off` and turn events off, no listener starts;
   - shim `--deny` as a spawned process: normal (exit 0 within 300 ms, stdout parses as the deny, the envelope arrives); no socket, and a socket that accepts but never reads (exit 0 within 400 ms, valid deny on stdout); stdin held open (watchdog exit 0 within 400 ms, valid deny); stdout to a pipe whose reader never drains, past its buffer (watchdog exit **1** within 400 ms). The deny path must make no synchronous stdin read (a test greps the compiled file for `readFileSync(0`);
   - Claude non-`Stop` payloads are never turn events;
   - most-recent request: a waiting observation takes the latest `PermissionRequest`'s tool, agent and subject; a newer request from another agent replaces it; with no prior request the observation is `details unavailable`.
2. **Auto-run events + permission controller** (§3 run-events write, §4). Tests: halt on `permission_prompt_waiting`, with and without details; halt on the 3rd received denial in one turn; no halt when the 3 denials span a turn change; timeline rendering.
3. **Foreground escalation** (§5). Tests: escalates only with a handoff in flight; never writes to the PTY.
4. **Skills + docs** (§6, Documentation), with version bumps.

## Verification

- Unit tests per task, as listed above.
- A live check, rerunning the spike harness against a real `whisper` mount:
  - an auto-run mount answers the incident command with a deny in under 1 s (main agent and subagent), and the agent finishes the edit;
  - with turn events disabled for Claude, the same auto-run still denies, and the denial lands in `events.jsonl`;
  - a foreground mount escalates within about 10 s when a prompt waits during a handoff, with the tool and command in the reason.
- The live check must confirm the backstop, after Task 1 and before Task 2: a deny hook whose shim sleeps past the 2 s timeout ends in a deny (via `onFailure: "block"`). If it doesn't:
  - before Task 2, confirm that Claude fires `Notification(permission_prompt)` for the waiting prompt, and record the observed behavior in this spec. If no `Notification` fires, stop: the waiting halt has no signal, and the design must be revised;
  - Task 2 is not complete until an end-to-end live check passes: in a real auto-run with the deny hook made to time out, the `Notification` path halts the run with the waiting-prompt reason within ~10 s. The halt can only be checked once Task 2's controller exists, so this check closes Task 2 rather than preceding it, and Task 3 does not start until it passes.
- The live check must confirm that a signal-mode `PermissionRequest` hook that prints nothing leaves the dialog showing (the docs say a silent hook renders no decision but don't state it for this event). If it doesn't, stop and revise §1 before Task 3.
- `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build` clean.

### Deferred verification

The hook-level live checks ran against Claude Code 2.1.336, with a bundled shim and a stand-in mount socket:
- deny for the main agent, a subagent, and with turn events off;
- both backstops (timeout and exit 1);
- the silent signal hook.

The trigger was an explicit `ask` rule, because the original dangerous-rm check could not be reproduced. Three mount-level checks were deferred, by operator decision:
- a real auto-run writes the denial to `events.jsonl`;
- a foreground mount escalates a fetched handoff on a waiting prompt;
- after `whisper auto-run restart` following a denial halt, a resume does not halt again on the old denials.

Reason: they need a built `whisper` (`pnpm build`). The build stamps ezio provenance and bundles `@ai-ezio/*`, and the sibling `ai-ezio` checkout is gone because the project is being sunset. Run these checks once the ai-ezio sunset removes that build dependency.

## Left to the builder

- Exact names and shapes of the observation type and the controller's internals.
- How the controller detects a "new turn" from the workflow snapshot, within the rule above.
