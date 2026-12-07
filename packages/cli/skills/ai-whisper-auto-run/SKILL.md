---
name: ai-whisper-auto-run
description: Use when the user asks to build approved specs, tickets, bug reports or goals in the background while they keep working, or to supervise or check on such runs — "run this spec in the background", "start auto-runs for these specs", "supervise the runs", "what are the auto-runs doing", "park that run". Starts whisper auto-run runs, backgrounds a wait per run, judges halts against the run's input, and reports. Not for a foreground workflow kickoff (see ai-whisper-workflow).
version: 0.8.0
---

# ai-whisper-auto-run

## Intent

You are the supervisor of one or more auto-runs. An auto-run builds one
approved input unattended: it gets its own git worktree and its own
implementer/reviewer pair, and runs one of four workflow types there
(`spec-driven-development`, `quick-task`, `complex-bug-fixing`, `ralph-loop`). The operator keeps talking to you about other work.

You watch the runs the way you watch subagent tasks: you start them, you
background one `whisper auto-run wait` per run, and you go back to the
operator. When a `wait` exits, your harness wakes you and you act on the
outcome. You do not merge anything and you do not make product decisions.

## Inputs

- One or more approved input paths, each with a short topic name (ask once if
  the operator gives no name; derive one from the title if they say to). An
  input is an approved spec, or an input you write from a ticket when the
  operator has delegated that (section 1a).
- Optionally a setup command, agent overrides, or a resume cap per run.
- For supervision asks with no specs: the existing runs of the repo you are
  working in, from `whisper auto-run list` (section 6 says how to scope it).
  Other repos' runs are in scope only when the operator explicitly asks, for
  example "all runs" or by naming the run or repo.

## Preconditions

- The `whisper` CLI is on PATH.
- Each input is approved (or written by you under a delegation) and is a file
  inside the repo you are working in.
- Your harness re-invokes you when a background command exits. Without that,
  a backgrounded `wait` cannot wake you; say so and do not start runs.

## Procedure

### 1. Start the runs

One command per input:

```bash
whisper auto-run start --spec <path> --name <topic> [--type <type>] [--setup "<command>"]
```

- `--type` picks the workflow:
  - small pre-scoped change: `quick-task`
  - reported bug with unknown cause: `complex-bug-fixing`
  - open-ended goal: `ralph-loop`
  - approved spec: `spec-driven-development` (the default)
- `start` refuses `deliberation` and any other type.

- `--name` is lowercase letters, digits and dashes. It is the run's handle in
  every later command (a run id also works).
- `--setup` runs once in the new worktree before the pair starts (for example
  an install). Pass it only when the run needs it.
- Optional flags: `--branch` (default `fix/<name>` for `complex-bug-fixing`, `feat/<name>` otherwise), `--base` (default
  `HEAD`), `--implementer` and `--reviewer` (default `claude` and `codex`;
  they must differ), `--max-judgement-resumes <n>` (default 2).

The command prints the run id, the worktree and the branch, and returns. Then
start one `wait` per run, each **in the background**:

```bash
whisper auto-run wait <run>
```

Never run `wait` in the foreground: it blocks until something needs you, which
can be hours. Then tell the operator the runs started, with their worktrees,
and return to the conversation.

### 1a. Writing the input

When the operator has delegated a ticket to you, write the input file first,
in the format of the type you chose. Point at these formats; do not restate
them:

- `quick-task`: the four-section brief of `ai-whisper-quick-task` (`## Task`,
  `## Approved approach`, `## Scope`, `## Acceptance checks`), with Scope
  within the cap. `start` refuses a failing brief.
- `complex-bug-fixing`: the bug report contract of `ai-whisper-bugfix`
  (symptoms, reproduction steps, expected vs actual), plus environment and any
  ticket evidence.
- `ralph-loop`: a goal file with explicit completion criteria.

**Precision rule.** Every statement comes from the ticket or the code. If the
ticket lacks what the input needs (no reproduction steps, no clear
acceptance), or the brief fails the scope gate, do not start the run, and
report the ticket as skipped with the reason. Never shrink Scope to fit the
cap. Never invent reproduction steps.

**Delegated starts.** When the operator has told you to write inputs and run
them on your own, that instruction is the approval: start runs without asking
per ticket. Without that instruction, show the input and ask once.

**No pacing rule.** Runs execute in parallel. A repo's own skill may limit how
many to start.

### 2. When a wait returns

The exit code gives the outcome; the output names the run and, for most
outcomes, a `reason:` line.

| Exit | Outcome         | What you do                                                                     |
| ---- | --------------- | ------------------------------------------------------------------------------- |
| 0    | `done`          | One line to the operator; add the run to the final report.                      |
| 1    | (command error) | Read the error message. Do not blindly start the `wait` again; fix or report it. |
| 10   | `halted`        | Read `whisper auto-run log <run>`, judge it (section 3): resume or park.        |
| 11   | `canceled`      | Park it (section 4) and say why.                                                |
| 12   | `pair_lost`     | Restart it (below), at most twice per run; after that, park it.                 |
| 13   | `stalled`       | Restart it (below), at most twice per run; after that, park it.                 |
| 14   | `setup_failed`  | Park it with the setup error from the `reason:` line.                           |

**Restarting a lost or stalled pair.** Restart is mechanical and does not
count against the judgement cap, but a run gets at most two restarts. Count
them first: every restart the run has had appears as an `[ai-whisper] restart`
line in `whisper auto-run log <run>`, and the restart command itself prints
the new count (`Restarted auto-run <name> (restart <k>).`). Fewer than two so
far:

```bash
whisper auto-run restart <run>
```

then start a new backgrounded `whisper auto-run wait <run>` and tell the
operator in one line. Two already: do not restart; park the run with a reason
saying the pair was lost or stalled again after two restarts. If `restart`
refuses (for example because the run's collab is no longer active), park the
run and put the refusal in your `--reason`.

A `pair_lost` detail of the form `halted: <reason>` means the workflow had
already halted before the pair was lost. Restart it all the same: the restart
leaves that halt in place, and the next `wait` after the restart reports it as
`halted` with the same reason. Judge it then (section 3). The exception is a
run that was in a limit wait: the restart resumes it.

**Usage limits are the host's job.** When an agent hits a provider usage
limit, the run's host pauses the workflow, waits for the reset and resumes it;
the agent continues by itself. While it waits, `whisper auto-run list` shows
the run as `limit_wait`, the timeline shows `[ai-whisper] limit wait: …`, and
`wait` keeps waiting: it does not report the wait as a halt, a stall or a lost
pair. Do nothing during a limit wait: do not resume, restart or park the run,
and keep its backgrounded `wait`. `resume` refuses a run in a limit wait.

A `wait` can report `halted` for a halt the host is about to take as a limit
halt. If a run that `wait` reported as halted now lists as `limit_wait` in
`whisper auto-run list`, do nothing to it and start a new backgrounded
`whisper auto-run wait <run>`.

The one limit outcome that comes to you is the expiry: when the waits add up
to 24 hours with no progress, the host halts the workflow and `wait` returns
`halted` with the reason `usage limit did not clear within 24 hours` (the
timeline shows `limit wait expired after 24 hours`). If the workflow was
already halted when the 24 hours ran out, the earlier halt reason stays, and
the timeline's `limit wait expired after 24 hours` line identifies it.
Judge that halt like any other (section 3); a resume restarts the phase with
a fresh handoff.

### 3. Judge a halt

If the run now lists as `limit_wait`, it is the host's (section 2, usage
limits). Otherwise read the timeline first: `whisper auto-run log <run>` prints it
(`--path` prints only the file path). Each agent's raw terminal is in
`<run folder>/mount-<agent>.log`; the timeline that
`whisper auto-run log <run> --path` prints is inside the run folder. Resume only when you are confident the
instruction you would give stays inside the run's input (the approved spec for
spec-driven-development). Park the run
instead when any of these is true:

- resolving the halt could go against the approved spec, brief, bug report or goal;
- resolving it would change product behaviour that has no prior approval;
- the input does not answer the question the pair is stuck on;
- the judgement-resume cap is reached (default 2 per run; the command refuses
  past it);
- you are unsure which of the above applies.

Per workflow type:

- spec-driven-development: judged against the approved spec, as above.
- quick-task: judged against the brief. If the halt is a scope-guard halt (the work is bigger than the brief), park the run; never resume it.
- complex-bug-fixing: if the halt is because the approved cause proved wrong, park the run; never resume it. If the halt is because the bug cannot be reproduced, park the run; never resume it. Other halts are judged against the bug report and the approved diagnosis.
- ralph-loop: judged against the goal's completion criteria.

Two halts come from Claude permission prompts. An auto-run denies every
prompt with guidance, so judge these differently:

- `agent was denied 3 permission prompts in one turn (last: <who>: <tool>: <subject>)`:
  the agent kept running commands the run cannot approve. Read the denied
  command heads in the timeline, then resume with guidance: make file edits
  with the Edit/Write tools, put scripts in a file and run the file, keep each
  Bash command short and single-purpose. Judge it against the run's input like
  any other halt.
- `blocked on a Claude Code permission prompt (...)`: a prompt is still on the
  mount's screen and the deny hook did not answer it. Do not resume: resume
  text would land in the prompt. Tell the operator to
  answer the prompt in the mount terminal first, then resume. If the
  operator is not there, leave the run halted and report it.

To resume:

```bash
whisper auto-run resume <run> --message "<instruction to the pair>" --reason "<why this stays inside the approved input>"
```

`resume` refuses a run with no live pair; restart it first (section 2).

`--message` goes to the agents. `--reason` is for the record and must cite the
spec section, brief section, bug report or diagnosis line, or completion
criterion you relied on (for example "spec section 4 already says the
cache is per-process"). A reason that cites nothing from the input is not a reason. Both are
required for a judgement resume. Then start a new backgrounded
`whisper auto-run wait <run>` and tell the operator in one line.

### 4. Park a run

```bash
whisper auto-run park <run> --reason "<what the operator must decide>"
```

Parking is recorded; `list` shows the run as `parked` with the reason, and
`wait` stops reporting that condition. Never start a `wait` for a parked run.
Park in every case where the decision goes to the operator, and say in the
reason what the question is.

### 5. Pass on an operator decision

When the operator answers about a parked run, pass it on:

```bash
whisper auto-run resume <run> --by operator --message "<the operator's decision>"
```

It needs no `--reason` and does not count against the cap. `resume` only
works on a run parked on a halt. For a run parked as canceled, as
setup_failed, or after its two restarts, the operator's options are
`whisper auto-run stop <run>`, a fresh `whisper auto-run start`, or (after two
restarts) their own `restart`. Use `--by operator`
only to pass on a decision the operator actually gave in this conversation.
Never use it to get past the judgement cap or to skip writing a reason; if you
made the call yourself, it is a judgement resume or a park. After it, start a
new backgrounded `wait`.

### 6. Reconcile

At the start of a session in a repo with auto-runs, and every time you wake
for any reason, run once:

```bash
whisper auto-run list
```

`list` shows the runs of every repo on the machine. Scope it to the repo you
are working in: the git top-level of the folder the session started in. A run
is yours when its worktree path is inside that repo. Act only on yours, unless
the operator has explicitly asked for more ("all runs", or a run or repo by
name). For any other repo's run, start no `wait` and do not restart, resume
or park it; another session may be supervising it. At most, mention it in one
line.

For each unfinished run of yours that is not `parked`, make sure a `wait` is in the
background; start one if not. For parked runs start nothing. Mention parked
runs you inherited (ones you did not park) once, one line each, the first time
you report. This holds for a run parked on a halt and for a run parked after
its two restarts alike: no `wait`, no repeat wakeup. A run stops being parked
only when the operator acts on it: `resume` (parked on a halt), their own
`restart` (parked after two restarts; you never restart it) or `stop`. After a
`resume` or a `restart` it shows as unfinished and not `parked`, so start a
new backgrounded `wait` for it. After `stop` it is `canceled`, not resumable.
Do not poll `list` in a loop; it is for reconciling, not waiting.

### 7. Notify the operator

Add one or two lines to your next reply; do not interrupt. Examples:

- "Auto-run cache finished."
- "Auto-run billing halted on a missing test fixture; I resumed it (1 of 2)."
- "Auto-run search needs you: the reviewer wants an API change the spec
  doesn't cover. Parked."

Raise parked runs once more at a natural stop in the conversation, and again
in the final report.

### 8. Final report

When no run is still going, report per run: the outcome, the worktree and
branch, the commit range, the verification the workflow recorded, your own
resumes with their reasons, and the timeline path (`whisper auto-run log <run>
--path`). Merge nothing; the operator reviews each worktree and decides.

### Stop

`whisper auto-run stop <run>` cancels the workflow and shuts the pair down,
keeping the worktree and branch. Do it only when the operator asks.

## Output

- After starting: one line per run with name, worktree and branch.
- After each wake: one or two lines added to the reply, per the examples.
- At the end: the final report from section 8.

## Examples

Input: the operator says "run docs/specs/cache.md in the background".

The agent runs
`whisper auto-run start --spec docs/specs/cache.md --name cache`, starts
`whisper auto-run wait cache` in the background, and continues the
conversation.

Output: Auto-run cache started in .worktrees/cache (branch feat/cache). I will
tell you when it needs you.

Input: the background wait exits 10 and the log shows the pair stuck on a
question that spec section 4 answers.

The agent runs
`whisper auto-run resume cache --message "Cache is per-process; do not share it." --reason "Spec section 4 says the cache is per-process."`,
and starts a new background `wait`.

Output: Auto-run cache halted on a scope question; I resumed it (1 of 2).

## Anti-patterns

- Running `whisper auto-run wait` in the foreground.
- Polling `whisper auto-run list` in a loop instead of backgrounding `wait`.
- Resuming to work around the spec, or when you are unsure; park instead.
- Using `--by operator` to get past the judgement cap or to avoid writing a
  reason. It is only for a decision the operator gave.
- A `--reason` with no spec section, brief section, bug report or diagnosis
  line, or completion criterion behind it.
- Shrinking a brief's Scope to get under the quick-task cap.
- Inventing reproduction steps the ticket does not give.
- Resuming a bugfix run halted because the approved cause was wrong.
- Starting a `wait` for a parked run.
- Restarting a run a third time; after two restarts it is parked.
- Resuming, restarting or parking a run during a limit wait; the host resumes
  it after the reset.
- Acting on another repo's runs (wait, restart, resume, park) without an
  explicit ask from the operator.
- Opening a run's agent terminals or editing inside its worktree.
- Merging, rebasing, pushing or deleting a run's worktree or branch.
