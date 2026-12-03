# Auto-run Smoke Test

Manual checklist for `whisper auto-run`. Run it after merge and before any
release. It burns real tokens and is operator-run, not CI. Tick each box only
for something you saw; write down what you did not get to.

## Ground rules

- Use a scratch repo with a few small approved specs, and a scratch state root:

  ```bash
  export AI_WHISPER_STATE_ROOT="$(mktemp -d)/state"
  ```

- Real `claude` and `codex` CLIs, logged in. Install the bundled skills once
  (`whisper skill install`) so the supervisor session has `ai-whisper-auto-run`.
- Each spec is a file inside the repo.
- Inspect a run with `whisper auto-run list`, `whisper auto-run log <run>` and
  the run folder `$AI_WHISPER_STATE_ROOT/auto-runs/<run id>/`.

## Checklist

- [ ] **Three runs in parallel from one supervisor session.**
  Ask a Claude Code session to run specs A, B and C in the background.
  Commands behind it: `whisper auto-run start --spec <path> --name a` (and
  `b`, `c`), one backgrounded `whisper auto-run wait <run>` each.
  Expect: three worktrees under `.worktrees/`, three branches, `list` shows
  three runs, the supervisor returns to the conversation, and each finish shows
  up as a short note. No run's mounts, collab or database rows interfere with
  another.

- [ ] **A real judgement resume.**
  Use a spec that makes the pair halt on something the spec answers.
  Expect: `wait` exits 10; the supervisor reads `whisper auto-run log <run>` and
  runs `whisper auto-run resume <run> --message ... --reason ...` citing a spec
  section; the timeline has a `[supervisor]` line; the pair continues; `resume`
  refuses past the cap (`--max-judgement-resumes`).

- [ ] **Closing and reopening the supervisor session mid-run.**
  Start a run, close the supervisor session, reopen a fresh one.
  Expect: the run keeps going with no supervisor. In the new session
  `whisper auto-run list` reconciles it, a new backgrounded `wait` is started
  for each unfinished run that is not parked, and the outcome is still reported.

- [ ] **A parked run across a fresh session, with no repeated wakeup.**
  Park a halted run: `whisper auto-run park <run> --reason "<question>"`.
  Open a fresh supervisor session.
  Expect: `list` shows `parked` with the reason; no `wait` is started for it;
  the supervisor mentions it once. Then pass on a decision with
  `whisper auto-run resume <run> --by operator --message "<decision>"` and
  confirm it needs no `--reason`, does not count against the cap, and a new
  `wait` is started.
  Repeat with a run parked after two restarts (restart a lost or stalled
  run twice, let it fail a third time so it is parked): a fresh session shows
  it `parked`, starts no `wait`, mentions it once, and does not restart it a
  third time. Then, as the operator, run `whisper auto-run restart <run>`
  yourself: the run is no longer parked, shows as unfinished, and the
  supervisor backgrounds a new `wait` on its next reconcile. Alternatively
  `whisper auto-run stop <run>` ends the parking by making the run `canceled`
  (not resumable, no new `wait`). A fresh `whisper auto-run start` under the
  same name is refused while the run is unfinished, parked included.

- [ ] **A real limit wait, end to end.**
  Needs a seat that is, or gets, limited. Do not use a seat you cannot afford
  to exhaust.
  Expect, in order: `list` shows `limit_wait`; the workflow is paused; the
  timeline shows `[ai-whisper] limit wait: ...` with the reset time; `wait`
  keeps blocking (no halt, stall or lost pair); at the reset time the timeline
  shows `resumed after limit reset`; the agent carries on by itself and
  **nothing was typed into its terminal**. Check `mount-<agent>.log` for the
  continue line's text ("Your usage limit has reset. Continue the task you
  were working on") after the resume, and `events.jsonl` for a `limit_nudge`
  event; neither should be there.
  Also check: `events.jsonl` has `limit_agent_continued` after
  `limit_resumed` once the agent printed something; the limit screen was not
  recorded as a handback (capture diagnostic `auto_run_limit_wait` rather than
  a handback holding limit text), and the real reply was captured once after
  the agent continued,
  and how the provider worded the reset time and whether the host parsed it (if
  not, it should retry every 15 minutes).

- [ ] **Is the 10-minute fallback line ever needed?**
  After each real limit wait, note whether the agent produced output on its own
  after the resume, or whether a `limit nudge` event appears in
  `events.jsonl`. Record provider, CLI version and the answer. If the line is
  needed, confirm it is typed once only and the agent then continues.

- [ ] **Reminders echoed into an input box.**
  Watch a limited agent through a wait. Some providers echo typed or queued
  text into their input box.
  Expect: the host does not mistake that echo (or an `[ai-whisper]` line) for
  the agent producing output, so the 10-minute fallback timing is not reset
  by it. Record what you saw per provider.

- [ ] **24-hour expiry (optional, hours long).**
  If a limit really persists, after 24 hours of consecutive waits `wait` returns
  `halted` with the reason `usage limit did not clear within 24 hours`, and a
  resume restarts the phase with a fresh handoff. If the workflow was already
  halted when the 24 hours ran out, the earlier halt reason stays, and the
  timeline's `limit wait expired after 24 hours` line identifies it.

- [ ] **Worktrees in ai-14all.**
  Open ai-14all after starting runs.
  Expect: each `.worktrees/<name>` appears as a worktree. Note whether its
  state looks right while the run is running and after it finishes.

- [ ] **Supervisor re-invoked after being rate-limited itself.**
  Let the supervisor session hit its own usage limit while runs are going.
  Expect: the runs are unaffected (the host carries them); after the
  supervisor's reset it continues, runs `whisper auto-run list`, restarts any
  missing background `wait`, and reports outcomes that arrived meanwhile.

- [ ] **Restart of a lost pair.**
  Kill one agent process of a running run.
  Expect: `wait` exits 12; `whisper auto-run restart <run>` brings up a new host
  and pair and continues the workflow; a new `wait` reports the run through to
  the end. A third restart is parked, not run.

- [ ] **Stop keeps the work.**
  `whisper auto-run stop <run>`.
  Expect: workflow canceled, pair shut down, worktree, branch and run folder
  still present, `wait` exits 11.

## Workflow types (happy paths)

One real run per workflow type, run one at a time from a scratch repo with a
scratch `AI_WHISPER_STATE_ROOT`. Each must end `done` (`wait` exits 0), and
`whisper auto-run list` must show the run's type. Refusals, the quick-task
brief preflight, halt paths and old-record compatibility are unit-tested and
not part of this smoke.

- [ ] **SDD regression.** `whisper auto-run start --spec <spec> --name <n>` with
  no `--type`. Expect: `done`, branch `feat/<n>`, type shown as `sdd`.
- [ ] **quick-task.** `--type quick-task --spec <four-section brief>`.
  Expect: `start` accepts the brief, `done`, branch `feat/<n>`.
- [ ] **complex-bug-fixing.** `--type complex-bug-fixing --spec <bug report>`
  for a seeded bug. Expect: `done`, branch `fix/<n>`, phases diagnosis →
  fix-and-verify → post-mortem, a reproduction test committed before the fix,
  and the diagnosis and post-mortem under `.ai-whisper/bugfix/<workflow id>/`.
- [ ] **ralph-loop.** `--type ralph-loop --spec <goal with completion criteria>`.
  Expect: `done` after one or more iterations, branch `feat/<n>`.

### Result, 2026-12-03

Fixtures: `~/Dev/aiw-smoke`, branch `smoke/workflow-types` (`specs/a-slugify.md`,
`tasks/q-clamp.md`, `bugs/median.md` with a seeded `src/median.js`,
`goals/strings.md`), run against the `feat/auto-run-workflow-types` build.

| Run | Type shown | Outcome | Branch | Evidence |
|---|---|---|---|---|
| `s-sdd` | `sdd` | done | `feat/s-sdd` | plan + slugify commits; `npm test` 6 pass |
| `s-quick` | `quick-task` | done in 6 min | `feat/s-quick` | 1 commit, approved in round 2; `npm test` 6 pass |
| `s-bug` | `complex-bug-fixing` | done in 10 min | `fix/s-bug` | repro test commit, then fix; `npm test` 8 pass; caller array not mutated |
| `s-ralph` | `ralph-loop` | done in 11 min | `feat/s-ralph` | 4 iterations, one findings round; `npm test` 9 pass |

Not related to workflow types: `s-sdd` stalled twice in a usage-limit wait
(codex) because the next reset time rolled forward a day; the supervisor
unpaused it with `whisper workflow resume`. Tracked as a separate
limit-reset bug fix.

## After the run

- Nothing was merged or pushed; the branches and worktrees are for you to review.
- Remove scratch worktrees with `git worktree remove` and delete the scratch
  state root.
