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
- An auto-run whose agent keeps getting denied halts with a specific reason after 3 denials in one workflow turn.
- An auto-run halts within seconds, with a specific reason, if a prompt still ends up waiting (the hook failed, timed out, or isn't installed).
- In a foreground workflow, a permission prompt that waits during a notice-path handoff escalates that handoff with a specific reason instead of waiting out the 15-minute idle cap. The prompt itself is left for the person at the terminal; nothing answers it.
- Plan-execution guidance steers implementers away from commands that trip the check.

## Non-goals

- Approving anything automatically. No hook ever returns `allow`.
- Setting `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS`.
- Providers other than Claude. Codex runs with `--dangerously-bypass-approvals-and-sandbox` and has no equivalent prompt today.
- The related Codex `model_not_found` observation in the bug report. That is a separate bug.

## Anti-goals

- Reading the command to decide whether it is safe. Claude Code's own parser already gave up on it, and ours would be weaker.
- Screen-scraping the PTY for the prompt when a hook event exists for it.

## Spike findings this design relies on

Claude Code 2.1.336, interactive PTY, `--dangerously-skip-permissions` + `--settings` (details in the bug report):

- `PermissionRequest` fires for the "Dangerous rm operation not ruled out" check in bypass mode, about 0.1 s after `PreToolUse`, and carries `agent_id` for subagent calls.
- Returning `{ behavior: "deny", interrupt: false, message }` ends the prompt. The agent gets `message` as the tool result and continues: it redid the edit with Read/Edit in about 10 s, in both the main-agent and subagent cases.
- `Notification` with `notification_type: "permission_prompt"` fires about 6 s after a prompt that is still waiting. It did not fire when the deny hook answered.
- Per the docs, in bypass mode `PermissionRequest` also fires for `AskUserQuestion`, explicit `ask` rules, critical-path `rm`, and the cross-session messaging safeguards. Denying all of them in an unattended run is intended (operator decision, 2026-12-06).

## Approaches

- **A. Hook-based deny plus a hook-based waiting signal (chosen).** It uses Claude Code's own events, is exact and fast, and covers subagents.
- **B. PTY screen-scrape and type "2".** Rejected. It depends on dialog layout, needs a known option order, and is slower and more brittle than A.
- **C. Auto-approve when the command is confined to the worktree.** Rejected. See Anti-goals.

## Design

### 1. Settings file: new hooks (`packages/cli/src/runtime/turn-events-config.ts`, `mount-session-main.ts`)

`writeClaudeSettingsFile` gains a `permissions: "deny" | "signal" | "off"` input:

- `deny`, used for auto-run mounts (the mount env has `AI_WHISPER_AUTO_RUN_ID`):
  - a `PermissionRequest` hook, matcher `*`, that runs the shim with `--event PermissionRequest --deny`, a `timeout` of 10 s, and a failure mode that denies (`onFailure: "block"`, which denies on this event);
  - a `Notification` hook, matcher `permission_prompt`, that runs the shim with `--event Notification`.
- `signal`, used for every other mounted Claude: only the `Notification` hook.
- `off`: today's file, `Stop` only.

The existing `Stop` hook gains `--event Stop`. The settings file is written whenever the mount is Claude, even when turn events are off for Claude. In that case it holds only the permission hooks, so auto-runs never lose the deny hook to a turn-events setting.

### 2. Shim (`packages/cli/src/bin/turn-event-shim.ts`)

- With `--deny`, the shim prints the deny decision to stdout **first**, before any socket work, the same way it already prints agy's allow decision. That way every exit path, including the watchdog, answers the prompt. The message:

  > Denied by ai-whisper: this is an unattended run and nobody can approve this command. Do not retry it as written. Make file edits with the Edit/Write tools, put scripts in a file and run that file, and keep each Bash command short and single-purpose.

- For Claude, the envelope carries `event` (as agy's does), so the mount can tell `Stop` from the new events.

### 3. Mount side (`event-receiver.ts`, `mount-turn-event-listener.ts`)

- Claude payloads are classified by `event` (falling back to the payload's `hook_event_name`). Only `Stop` becomes a turn event. **Today every Claude payload with a `cwd` is treated as a turn end**, so this filter must land in the same change as the new hooks, or a denial would look like a finished turn.
- `PermissionRequest` (deny) and `Notification(permission_prompt)` become `permission` observations with: kind (`denied` / `waiting`), tool name, `agent_id` if any, the first 200 characters of the command, and the time.
- In an auto-run, the mount appends each observation to the run's `events.jsonl` as `permission_denied` or `permission_prompt_waiting`. It finds the run from `AI_WHISPER_AUTO_RUN_ID`. Outside an auto-run, see §5.

### 4. Auto-run host: permission controller (new `packages/cli/src/auto-run/permission-controller.ts`, wired in `commands/auto-run/host.ts`)

A tick controller next to the limit controller. It reads the run's new events:

- `permission_prompt_waiting`: call `haltForRecovery(workflowId, reason)` at once. Reason: `blocked on a Claude Code permission prompt (<tool>: <command head>); the deny hook did not answer it. Answer it in the claude mount terminal, then resume.`
- `permission_denied`: count denials since the workflow last moved to a new turn (a handoff reply or a new handoff). At **3**, call `haltForRecovery` with `agent was denied 3 permission prompts in one turn (last: <tool>: <command head>)`.
- New run event types in `run-store.ts`: `permission_denied`, `permission_prompt_waiting`, `permission_halt`. The timeline (`timeline.ts`) shows them.

### 5. Foreground workflows (`notice-path-driver.ts`)

When a `permission` observation of kind `waiting` arrives while this mount holds a fetched notice-path handoff, the driver escalates that handoff at once through `escalateNoticeHandoff`, with the reason `blocked on a Claude Code permission prompt (<tool>: <command head>)`. With no handoff in flight it does nothing, because a person is driving. Nothing types into the terminal.

### 6. Bundled skills (version bumps, CI-checked)

- `ai-whisper-plan-execution`: a short "commands an unattended run can run" rule. Make file edits with Edit/Write and never through python/sed/perl heredocs. Put any script longer than a line in a file and run the file. Keep each Bash command single-purpose. Always set the Bash `description`. Repeat the rule in the brief given to each subagent.
- `ai-whisper-auto-run`: how to judge the two new halt reasons. For a denial halt, read the denied command heads, then resume with guidance. For a waiting-prompt halt, don't resume: tell the operator to answer the prompt in the mount terminal first, because resume text would land in the prompt.

### Documentation

- `README.md`: one paragraph on permission prompts in auto-runs and foreground workflows.
- Update the auto-run spec's halt-reason list.

## Delivery tasks

This touches more than 3 files, so it ships as these tasks, in order. Each is test-first and committed separately:

1. **Settings + shim + receiver filter** (§1–§3 without the run-events write). Tests: settings JSON per mode; shim prints the deny decision on every exit path; Claude non-`Stop` payloads are never turn events.
2. **Auto-run events + permission controller** (§3 run-events write, §4). Tests: halt on `permission_prompt_waiting`; halt on the 3rd denial in one turn and not across turns; timeline rendering.
3. **Foreground escalation** (§5). Tests: escalates only with a handoff in flight; never writes to the PTY.
4. **Skills + docs** (§6, Documentation), with version bumps.

## Verification

- Unit tests per task, as listed above.
- A live check, rerunning the spike harness against a real `whisper` mount: an auto-run mount answers the incident command with a deny and the agent finishes the edit; a foreground mount escalates within about 10 s when a prompt waits during a handoff.
- `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build` clean.

## Left to the builder

- Exact names and shapes of the observation type and the controller's internals.
- How the controller detects a "new turn" from the workflow snapshot, within the rule above.
