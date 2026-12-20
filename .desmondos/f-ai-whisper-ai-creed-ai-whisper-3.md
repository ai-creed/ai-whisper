Issue: https://github.com/ai-creed/ai-whisper/issues/3

# Bug report

## Symptoms

Workflow handoff prompts sometimes arrive in the mounted claude implementer pane truncated. Only the end of the prompt survives, most often the tail of the operator-control block. The implementer has nothing it can act on, hands back "the message looks cut off", and the evaluator escalates the workflow. In eval campaign 2026-10-sub this caused all 5 of the 30 Arm C (pair) failures. It happened at the plan-writing and plan-execution phase transitions and on the very first implement prompt of a quick-task. The codex reviewer seat was never affected.

## Reproduction

1. Mount claude as the implementer with `whisper collab mount claude` and codex as the reviewer, then run a workflow (SDD plan-writing/plan-execution, or quick-task) whose handoff prompt includes the operator-control block from packages/broker/src/runtime/workflow-registry.ts.
2. The broker relays the handoff, and mount-session-main.ts calls submitInjectedProviderInput with target 'claude'.
3. For claude and agy, provider-submit-strategy.ts writes the whole multi-line prompt to the pty in one raw write, with no bracketed-paste markers. It waits a fixed 75ms and then writes '\r'.
4. This fails intermittently, 5 of 30 eval runs per the issue. When it does, the implementer sees only the tail of the prompt, e.g. starting mid-sentence with `kflow resume <id> [--message "..."]` or ending with `...e issuing this instruction; do not assume Ctrl+C is a safe no-op. --- end operator control ---`.
5. To diagnose an affected run, compare relay_handoff.request_text in the run's state DB with what mount-claude.log shows being written into the pane. This shows whether the truncation happens before or during injection.

## Expected

The claude implementer pane receives the whole handoff prompt the broker composed (relay_handoff.request_text), and it is submitted only once it has been fully ingested. The implementer then acts on the instruction instead of reporting a cut-off message.

## Actual

In some runs the start of a long multi-line prompt is lost when it is injected into the claude pty. The implementer gets only the trailing fragment, usually the end of the operator-control block, and escalates.

## Environment

ai-whisper 0.16.0 at 3014f22 / 660243c; claude 2.1.293 as implementer, mounted via `whisper collab mount claude`, subscription (claude.ai) billing; codex 0.161.0 / 0.162.0 as reviewer; macOS (darwin 25.5), node 26; evaluator: anthropic.

## Evidence

- packages/cli/src/runtime/provider-submit-strategy.ts:22-26: for target 'claude' or 'agy', `writeUserInput(input.text); await sleep(75); writeUserInput("\r")`. The text is one raw write with no PASTE_START/PASTE_END wrapping and a fixed 75ms wait before submit.
- packages/cli/src/runtime/provider-submit-strategy.ts:33-47: codex uses an atomic bracketed paste (ESC[200~ … ESC[201~, with the end marker stripped from the payload) when paste mode is advertised, then waits 100ms before '\r'. Otherwise it types a keystream with 5ms per char (lines 59-64). Codex was never affected in 30 runs.
- packages/cli/src/runtime/mount-session-main.ts:594-629: a bracketed-paste detector is created and fed provider output, and `bracketedPaste.enabled` is passed to submitInjectedProviderInput. The claude/agy branch ignores it.
- packages/broker/src/runtime/workflow-registry.ts:119-121: the operator-control block ends with `whisper workflow resume <id> [--message "..."]`, `...do not assume Ctrl+C is a safe no-op.` and `--- end operator control ---`. These match the fragments the implementer quoted, so the surviving text is the end of the composed prompt.
- Issue quotes: "It starts mid-sentence with `kflow resume <id> [--message "..."]` and has no instruction I can act on." and "it ends with a stray fragment ('…e issuing this instruction; do not assume Ctrl+C is a safe no-op. --- end operator control ---')".
- Issue evidence: eval/results/2026-10-sub/ledger.jsonl (commit e2c4afb). Affected rows have stop_reason "escalated" and task_success false. Per-run state DBs (relay_handoff.request_text / handback_text) and the pty capture mount-claude.log are under runs/<task>/C/<trial>/attempt-*/.
- packages/cli/src/runtime/mount-session-main.ts:596-616: when AI_WHISPER_DEBUG_INPUT_LOG is set, a debug logger records 'programmatic-submit' and 'programmatic-write' events. It can capture exactly what gets written to the pane.
