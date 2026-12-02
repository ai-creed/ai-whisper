# Auto-Run: More Workflow Types — Design

**Date:** 2026-12-03
**Status:** Approved (2026-12-03).
**Extends:** `2026-11-29-auto-run-design.md` (lifts its "SDD only in the first version" non-goal).
**Canonical copy:** `~/.ai-pref-nsync/local-docs/ai-whisper/specs/2026-12-03-auto-run-workflow-types-design.md`
**Repo mirror:** `docs/superpowers/specs/2026-12-03-auto-run-workflow-types-design.md`

---

## Intent

The operator wants to hand a supervisor session a single prompt such as "triage my backlog, resolve the first 20 bugs and small tasks on your own". The supervisor reads tickets through a third-party MCP, decides which workflow fits each one, writes the input document for it, and starts an auto-run per ticket.

ai-whisper's part is only the execution: auto-run must run quick-task, complex-bug-fixing and ralph-loop as well as SDD, and the bundled supervisor skill must know how to write a precise input for each type and judge each type's halts. Reading tickets, the triage rules and pacing belong to a project skill the operator writes for each repo.

## Goals

- `whisper auto-run start` runs `spec-driven-development`, `quick-task`, `complex-bug-fixing` or `ralph-loop`.
- A quick-task brief that fails the broker's task-brief validator is refused at `start`, before a worktree or pair exists. Inputs for the other types get today's file checks (exists, readable, inside the repo); their content is not validated by `start`.
- The bundled `ai-whisper-auto-run` skill teaches the supervisor to write a precise quick-task brief, bug report or goal file, and to start the run without asking when the operator has delegated the work.
- The supervisor judges each halt with rules that fit the run's type.
- Existing SDD auto-runs, their commands and their run records keep working unchanged.

## Non-goals

- Deliberation. `start --type deliberation` is refused.
- Reading tickets, triage rules, choosing which tickets to take, writing back to the tracker.
- A cap on concurrent runs or a queue. Pacing is the project skill's job (approach B below is deferred, not rejected).
- Providers other than claude and codex.

## Anti-goals

- A supervisor that shrinks a brief's Scope to get under the quick-task cap, or invents reproduction steps the ticket does not give.
- A supervisor that resumes a bugfix run halted because the approved cause proved wrong.
- Any change in behaviour for an operator who keeps using auto-run for SDD only.

## Approaches

- **A. Supervisor paces (chosen).** `--type` on `start`; the bundled skill gains input-writing guidance and per-type halt rules; pacing lives in each repo's project skill. Smallest change; the batch only advances while a supervisor session is open.
- **B. Whisper-enforced queue.** As A, plus `start` queues runs above a limit and a finishing host starts the next one. Survives a closed supervisor session, but adds queue state, a `queued` status and host-to-host handover. Deferred: it can be added on top of A without changing it.
- **Rejected: one auto-run skill per workflow type.** Duplicates the kickoff skills and goes against the rule that guidance extends existing skills rather than adding standalone ones.

## Design

### CLI: `whisper auto-run start`

- New option `--type <type>`, default `spec-driven-development`. Accepted: `spec-driven-development`, `quick-task`, `complex-bug-fixing`, `ralph-loop`. `deliberation` and unknown types exit non-zero with a message naming the accepted types.
- `--spec <path>` keeps its name for every type: it is the workflow's input document, as in `whisper workflow start`. The "inside the repo" rule and the commit-onto-the-new-branch behaviour are unchanged.
- **Input preflight.** For `quick-task`, `start` runs the broker's `validateTaskBrief` on the file and, on failure, prints every violation and exits non-zero without creating a worktree. Other types keep today's checks (file exists, readable, inside the repo) and no content check: whether a bug report has reproduction steps or a goal file has completion criteria is the supervisor's responsibility when writing the input (see the precision rule below), not a `start` guarantee. SDD's preflight is therefore unchanged.
- **Default branch prefix** follows the type: `fix/<name>` for `complex-bug-fixing`, `feat/<name>` otherwise. `--branch` still overrides. *(Builder's call adopted in this design.)*

### Run record and host

- The run record gains `workflowType`. A record without it reads as `spec-driven-development`, so existing runs and their folders stay valid.
- The host passes `record.workflowType` to `whisper workflow start` in place of the hard-coded `spec-driven-development` (`packages/cli/src/auto-run/host.ts`). `restart` and `resume` reuse the recorded type.
- `auto-run list` and `auto-run log` show the type.
- Exit codes, limit waiting, stall detection (45 min), the 24-hour limit cap and the judgement-resume cap are unchanged for every type.

### Bundled skill: `ai-whisper-auto-run` (version bump)

- **Start syntax** with `--type`, and a one-line mapping: small pre-scoped change → `quick-task`; reported bug with unknown cause → `complex-bug-fixing`; open-ended goal → `ralph-loop`; approved spec → `spec-driven-development`.
- **Writing the input**, pointing at the existing formats instead of restating them:
  - quick-task: the four-section brief of `ai-whisper-quick-task` (Task, Approved approach, Scope, Acceptance checks), Scope within the cap.
  - complex-bug-fixing: the bug report contract of `ai-whisper-bugfix` (symptoms, reproduction steps, expected vs actual), plus environment and any ticket evidence.
  - ralph-loop: a goal file with explicit completion criteria.
  - Precision rule: every statement comes from the ticket or the code. If the ticket lacks what the input needs (no reproduction, no clear acceptance), or the brief fails the scope gate, do not start the run and report the ticket as skipped with the reason. Never shrink Scope to fit.
- **Delegated starts.** When the operator has told the supervisor to write inputs and run them on its own, that instruction is the approval; the supervisor starts runs without asking per ticket.
- **Halt judgement by type** (section 3 of the skill):
  - SDD: unchanged, judged against the spec.
  - quick-task: judged against the brief. A scope-guard halt ("work is bigger than the brief") is parked for the operator.
  - complex-bug-fixing: a halt because the approved cause was wrong, or because the bug cannot be reproduced, is parked for the operator. Other halts are judged against the bug report and the approved diagnosis.
  - ralph-loop: judged against the goal's completion criteria.
- **No pacing rule.** The skill notes that runs execute in parallel and that a repo's own skill may limit how many it starts.

### Documentation

- Amend the non-goal and the "SDD only" decision in `2026-11-29-auto-run-design.md` to point here.
- `README.md` and `CHANGELOG.md` (Unreleased) for the new `--type` option.

## Verification

- Unit tests: type parsing and refusal of `deliberation`; quick-task preflight refusal leaves no worktree or run record; a missing or out-of-repo input is still refused for every type; record without `workflowType` reads as SDD; host passes the recorded type; branch prefix by type; `list`/`log` show the type.
- Skill: `shakespii lint` and `shakespii test` clean; version bumped (`scripts/check-skill-version-bump.mjs`).
- `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`.
- **Real smoke: out of scope for the builder.** The implementation is complete when the checks above are clean. Do not create smoke fixtures, touch `~/Dev/aiw-smoke`, install skills, start auto-runs, or write the smoke-test doc; the plan must not contain a smoke task. The supervisor that started the build owns the smoke after the run finishes, as follows.
- Supervisor smoke, happy paths only, in `~/Dev/aiw-smoke` (shim pointed at the feature worktree's build, scratch state root). One run per type, each must end `done`:
  - `spec-driven-development`: `specs/a-slugify.md` with no `--type` (regression; branch `feat/`).
  - `quick-task`: a valid four-section brief.
  - `complex-bug-fixing`: a bug report for a seeded bug in a small fixture module (branch `fix/`, diagnosis and post-mortem written).
  - `ralph-loop`: a tiny goal with explicit completion criteria.
  Refusals, preflight failures, halt paths and old-record compatibility are covered by unit tests, not the smoke. The supervisor records the steps and results in a new section of `docs/smoke-tests/auto-run.md` after the run.

## Left to the builder

- Exact wording of messages and skill text.
- Whether the preflight lives in `start.ts` or `worktree.ts`.
