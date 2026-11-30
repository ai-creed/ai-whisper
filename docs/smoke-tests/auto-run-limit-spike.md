# Auto-run usage-limit spike

Date: 2026-11-29
Task: 14 (provider limit spike) of the `whisper auto-run` plan.

## Update, 2026-11-30: gate lifted by the operator

The operator stated that claude and codex both continue their work by themselves after a usage limit resets: no menu to dismiss, no typed line, no restart. This was also seen for claude in the session that built auto-run, which received the CLI's own "Your claude.ai usage limit has reset. Continue the task…" prompt after its reset and carried on.

On that basis the operator approved a revision of spec section 8: the host pauses the workflow at a limit and resumes it at the reset, and types a continue line only as a fallback when the agent shows no output for 10 minutes. Q3 and Q4 below are answered by the operator's statement, not by the procedure in this file, which was not run. Q2 (reset-time wording) is still open; an unreadable time falls back to the 15-minute retry.

The rest of this file is the record as written on 2026-11-29.

## Outcome and consequence

Real-provider evidence was not gathered. Driving a real claude or codex seat to its usage limit spends the operator's subscription quota on purpose, and it was not authorised for this session. No real `claude` or `codex` CLI was started and no limit was triggered or simulated.

Because Q3 and Q4 are UNRESOLVED for both providers:

- Task 17 (host limit handling) is not started.
- Task 17b (paste-fallback gap) is not started.
- Task 19 is not started.
- Phase 3 is incomplete, and so is the plan as a whole. Usage-limit handling is required by the spec (Goal 5, D4, section 8). Nothing here removes it.

Tasks 15, 16 and 18 do not depend on these answers.

No answer below was marked verified from a replay, a fixture, source reading or reasoning.

## Status

| Question | claude | codex |
|---|---|---|
| Q1. Exact limit message | VERIFIED (pinned in eval/runner/quota.ts, build 2.1.293) | UNRESOLVED |
| Q2. Reset-time format and time zone | UNRESOLVED | UNRESOLVED |
| Q3. Menu or prompt after the limit, and the key that dismisses it | UNRESOLVED | UNRESOLVED |
| Q4. A line typed after the reset is accepted without a restart | UNRESOLVED | UNRESOLVED |

## Findings

### Q1. Exact limit message

claude: VERIFIED (pinned in eval/runner/quota.ts, build 2.1.293).
`eval/runner/quota.ts:19-22` anchors the detector to the claude wording. The comment at `quota.ts:19` says "claude 2.1.x builds `You've hit your ${kind} limit` / `You've reached your ${model} limit`". The pinned build is stated as 2.1.293 in `test/eval-quota.test.ts:16` and matches `eval/results/2026-10-sub/manifest.json:18` (`"claude": "2.1.293"`). The regex (`quota.ts:22`) also accepts two older forms: `claude(?: ai)? usage limit reached` and `\b\d+-hour limit reached`.

The wording is only a source-level pin. No captured screen is recorded, so the exact on-screen text, layout and punctuation around it are not verified here.

codex: UNRESOLVED.
The comment at `quota.ts:20` says "codex prints `You've hit your usage limit`". It names no build. `eval/results/2026-10-sub/manifest.json:19` records codex `0.162.0` as the campaign's CLI version, but nothing in `quota.ts` or the test ties the wording to that build. Under the ruling for this task, a pin with no stated build is UNRESOLVED.

### Q2. Reset-time format and time zone

UNRESOLVED for both providers.
`RESET_HINT` (`quota.ts:23`) matches `try again at ...` or `reset(s) (at) ...` followed by up to 40 characters. That only says what the parser tolerates, not what the CLIs print. The brief requires a captured screen from the real CLI.

Searched for a captured limit screen with recorded provenance:

- `eval/` (runner, README, `eval/results/2026-10-sub/` manifest, ledger, report and run logs)
- `docs/` (including `docs/smoke-tests/`)
- `test/fixtures/` (including `test/fixtures/auto-run/`)

None found. The only screen-like hits were `mount-codex.log` files under `eval/results/2026-10-sub/runs/`. The ones inspected matched on handoff text, not on a limit screen. The campaign manifest records `quotaAborts` counts (for example `manifest.json:370`), but the aborted attempts' output is not kept with them. The only other matches are the strings in `eval/runner/quota.ts` and the spec and plan, which quote the same examples.

### Q3. Menu or prompt after the limit, and the dismissing key

UNRESOLVED for both providers. This needs interaction with a real CLI at a real limit. Nothing in the repo records it. `quota.ts` only detects the message and has no knowledge of any follow-up screen.

### Q4. Typed line accepted after the reset without a restart

UNRESOLVED for both providers. This needs interaction with a real CLI across a real reset. A replay through `scripted-agent.mjs` would not count: the fake accepts a typed line because it was written to.

## Unverified examples (from test fixtures)

These strings are test inputs in `test/eval-quota.test.ts`. Their provenance is not recorded. They are input for the Task 15 parser. They are not evidence for any answer above.

| Source line | String | Notes |
|---|---|---|
| `eval-quota.test.ts:6` | `■ You’ve hit your usage limit. Upgrade to Pro, or try again at 4:00 PM.` (with colour and cursor escapes) | codex style. Reset is a 12-hour clock with no zone. |
| `eval-quota.test.ts:12` | `Claude AI usage limit reached\|1760000000` | Old claude form. Reset looks like an epoch value. |
| `eval-quota.test.ts:13` | `You've hit your limit · resets 4pm (Asia/Saigon)` | Reset with an IANA zone in parentheses. |
| `eval-quota.test.ts:14` | `Claude usage limit reached. Your limit will reset at 3pm.` | Reset with no zone. |
| `eval-quota.test.ts:18` | `You've hit your session limit · resets 3pm (Asia/Saigon)` | Pinned build 2.1.293 list. |
| `eval-quota.test.ts:19` | `You've hit your weekly limit · resets Mon 9am` | Weekday plus time, no zone. |
| `eval-quota.test.ts:20-23` | `You've hit your Opus limit`, `... Sonnet limit`, `... usage credit limit`, `You've reached your Fable limit` | No reset hint. |
| `eval-quota.test.ts:24` | `5-hour limit reached ∙ resets 3pm` | Older form. |

The parser should accept at least: a bare hour with am/pm (`4pm`, `9am`), a minute form (`4:00 PM`), an optional weekday prefix, an optional parenthesised IANA zone, and the absence of a reset time altogether. The zone is not stated in the codex examples, so the parser must not assume one.

## How to resolve

Do this once for claude and once for codex, with a real seat that is at or near its limit. It uses real quota, so only an operator should do it.

1. Make a scratch folder outside any real project: `mkdir /tmp/limit-spike && cd /tmp/limit-spike && git init`.
2. Record the CLI version: `claude --version` or `codex --version`. Record the date and the local time zone.
3. Mount the provider there with `whisper collab mount <agent>`. Do not use `scripted-agent.mjs`.
4. Drive the seat to its real usage limit with ordinary prompts. Do not edit anything to fake the limit.
5. At the limit (Q1, Q2, Q3):
   - Copy the whole limit screen exactly as shown, into a fenced block. Remove any account name, email or session content before saving.
   - Write down the exact message text, and the reset time exactly as printed, including any time zone or weekday.
   - Note whether a menu or prompt appears (for example a choose-an-option or upgrade screen). If it does, record every option and which key dismisses it (Enter, Esc, a number, or other). Note whether the input line is usable while it shows.
6. Wait for the printed reset time. Do not restart the provider.
7. After the reset (Q4): in the same mounted session, type one short line and press Enter. Record whether the provider accepts it and answers, or whether it still shows the limit, a menu, or an error. If a dismissing key from step 5 was needed first, record the full key sequence that worked.
8. Write the results into this file. For each of the eight answers give the finding, the captured screen, the CLI version and the date, and mark it `VERIFIED (real CLI)`. Anything still not observed stays UNRESOLVED.

If either provider does not accept typed input after the reset, or shows a blocking menu that the supervisor cannot dismiss, spec section 8 step 4 does not hold for it. Stop and report that the spec and plan need a change before Task 17.
