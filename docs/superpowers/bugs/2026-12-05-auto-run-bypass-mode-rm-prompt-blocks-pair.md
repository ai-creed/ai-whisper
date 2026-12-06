# Auto-run pair blocked by Claude Code's "dangerous rm not ruled out" prompt despite bypass mode

Date: 2026-12-05 · Status: open, fix direction chosen and spike passed (see "Spike results") · Found during auto-run `phingoo-agent-surface-2` (ai-14all, run `ar_20261205123847_ea639849`)

## What happened

- The auto-run's Claude implementer ran with `bypass permissions on` (visible throughout `mount-claude.log`).
- During plan-execution Task 3, one subagent (`agent-a45d38c3c1469a3b0`) hit the prompt **twice**. Both commands were harmless find-and-replace edits on `services/mcp/ai14all-mcp-server.ts`. Neither contained `rm`.
  - 12:59:54 → ran 13:14:55 (15 min): inline `python3 - <<'E' … E` doing `s.replace(...)`, which renames "ai-14all" to "Phingoo" in user-facing text, swaps `$AI14ALL_TERMINAL_SESSION_ID` / `"ai-14all"` for `${TERMINAL_SESSION_ENV_VAR}` / `MCP_SERVER_NAME` and adds two imports, then a `grep` to check the result.
  - 13:15:00 → ran 13:32:53 (18 min): a second heredoc fixing the first edit (one tool description rewritten as string concatenation, with nested `"""`/`'` quotes), chained with `sed -n`, `npx prettier`, `pnpm vitest`, `pnpm typecheck` and `npx eslint`.
- Both tool calls had an empty `description`, so the prompt showed only raw Python, with nothing to say what it would do.
- Claude Code showed: "Claude Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal … Do you want to proceed? 1. Yes 2. No".
- Nobody was at the terminal. Whisper escalated after 15 min idle (`no reply and no turn done after 15 min idle`) and halted the run. The supervisor could not answer the prompt, because resume text would be typed into the Yes/No prompt. The run stayed parked until the operator answered by hand.

## Root cause

- Claude Code still prompts in `bypassPermissions` mode for "Dangerous rm operation not ruled out", which covers commands its parser can't trace the way the shell will. This happens even when no `rm` is present (https://code.claude.com/docs/en/permission-modes.md, "Actions no mode auto-approves" and "The `Dangerous rm operation not ruled out` prompt").
- The trigger here was the heredoc body full of `$`, `\\$`, `${…}` and nested quotes. Chaining was not the cause: the first command had only a trailing `grep`.
- Subagents inherit the parent's mode (https://code.claude.com/docs/en/sub-agents.md), so inheritance was not the gap.
- No allow rule, `PreToolUse` `"allow"`, or (per the docs) hook approval can pass this check. Only a person can.

## Options considered

1. **Escape-hatch env `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1`: rejected.** It lets e.g. `rm -rf ~` run unasked. The docs recommend it only in a disposable container or VM, and auto-runs run on the operator's machine.
2. **`PermissionRequest` hook that auto-approves commands confined to the worktree: rejected.** Proving confinement means parsing the command correctly, which is exactly what Claude Code just reported it couldn't do. It also can't approve this check.
3. **`PermissionRequest` hook that always denies, with an instructive message (`interrupt: false`): chosen.** A deny is always safe. The agent gets the message as a normal tool result and redoes the work in a form the checker can read (Edit/Write, short commands). A human approval wouldn't add much safety either: the operator can't judge a wall of Python with no description.
4. **Fast, specific halt as a fallback: chosen.** If the deny ever doesn't land, or the agent keeps getting denied, halt within seconds with "blocked on a Claude Code permission prompt" instead of a generic 15-min idle escalation.
5. **Implementer guidance: chosen, as cheap prevention.** In the `ai-whisper-plan-execution` skill (with a version bump): never make file edits through python/sed heredocs, use Edit/Write; put scripts in files; keep Bash commands short and single-purpose; always set a Bash `description`. On its own this is not enough, because subagents may not read the skill.

## Spike results (2026-12-05, Claude Code 2.1.336, interactive PTY, `--dangerously-skip-permissions` + `--settings`)

Harness: node-pty drives a real interactive `claude`, which is fed the first incident command byte-for-byte against a copy of the file. Hooks log every event. Files are in the session scratchpad: `run.mjs`, `hook.mjs`, `settings.json`, `cmd.txt`.

| Run | Setup | Result |
| :- | :- | :- |
| 1. Baseline | Hooks log only | Prompt reproduced. `PreToolUse` → `PermissionRequest` +0.1 s → `Notification(permission_prompt)` +6 s. Session then sits waiting. |
| 2. Deny, main agent | `PermissionRequest` returns `{behavior:"deny", interrupt:false, message}` | No wait. The agent continued: grep → Read → Edit, same edit made, replied DONE, `Stop` in ~10 s. No `Notification` fired. The dialog may render for a moment while the hook runs, then closes. |
| 3. Deny, subagent | Main agent delegates the command to a subagent via the Agent tool | Hook fired with the subagent's `agent_id`. The deny went to the subagent, which continued Read → Edit → grep and made the edit. The main agent's first `Stop` fired early while the subagent ran in the background (known Stop-is-not-idle behaviour). |

Side observation: while setting up the spike, this agent's own setup command (nested heredocs) tripped the same check, and Claude Code denied it with a message instead of hanging. The deny-and-continue path is the one Claude Code already uses when no prompt can be shown.

Conclusions:
- `PermissionRequest` **does** fire for this check in bypass mode, for main agents and subagents.
- `deny` + `interrupt:false` keeps the agent working, and the message steers it to a safe rewrite.
- `Notification` with matcher `permission_prompt` is a reliable signal ~6 s after any prompt the hook didn't resolve. Use it for the fast-halt fallback.

## Proposed fix (to be specced)

- In the mounted Claude settings file (`packages/cli/src/runtime/turn-events-config.ts`), for **auto-runs only**, add:
  - a `PermissionRequest` hook (shim) that denies with the instructive message, `interrupt: false`, a short `timeout`, and a failure mode that denies;
  - a `Notification` hook matching `permission_prompt` that reports to the mount so the run halts at once with a specific reason.
- Count denials per run. After N (e.g. 3), halt with a specific reason instead of letting the agent loop.
- Decide whether foreground workflows also get the fast halt (without the deny), since a person may be at the terminal there.
- In bypass mode, `PermissionRequest` also fires for `AskUserQuestion`. Denying that in an unattended run is likely right, but confirm.
- Skill guidance + version bump in `ai-whisper-plan-execution`.

## Related observation (same day, separate bug)

Run `phingoo-agent-surface` (stopped): the Codex reviewer's configured model was rejected (`model_not_found` / `model_not_in_accessible_catalog`). Whisper surfaced it only as an "empty handbackText" escalation, twice, and the provider error was visible only in `mount-codex.log`. A mounted session also keeps its startup model, so fixing `~/.codex/config.toml` required a fresh run (`resume` reuses the live pair; `restart` refuses runs that aren't lost or stalled). Worth doing: show provider API errors in the halt reason, and add a way to start a fresh pair for a halted or parked run. File separately.
