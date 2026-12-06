# Auto-Run: Supervised Background Workflows — Design

**Date:** 2026-11-29
**Status:** Approved for planning (2026-11-29). §8 revised 2026-11-30 with the operator's approval: providers resume by themselves after a limit reset, so the host no longer types a continue line.
**Canonical copy:** `~/.ai-pref-nsync/local-docs/ai-whisper/specs/2026-11-29-auto-run-design.md`
**Repo mirror:** `docs/superpowers/specs/2026-11-29-auto-run-design.md`

---

## Problem

Running an SDD workflow today takes the operator's attention from start to finish. The operator creates a worktree, opens two terminals, mounts an agent in each, brainstorms the spec with one of them, and kicks off SDD. From kickoff on, both terminals belong to the workflow, so the operator cannot keep working in them.

That was fine when specs were written one at a time. The operator now brainstorms several specs in one sitting. Starting SDD on the first spec blocks the session that the second and third specs need.

## Intent

The operator stays in one conversation with one agent and writes specs. Each approved spec is built in the background by its own claude+codex pair in its own worktree. The agent the operator is talking to supervises those runs the way it supervises subagents: it starts them, is told when one ends or halts, resumes a halted run when it can see the fix, and tells the operator briefly. The operator takes over again when the runs have finished and decides what to do with each worktree.

The name **auto-run** separates these delegated runs from workflows the operator runs by hand in an active session.

## Goals

- Start an SDD workflow on an approved spec with one command, with no visible terminals and no operator involvement.
- Run several auto-runs at once, each in its own worktree with its own pair.
- An auto-run keeps going when the supervising session closes. Any later session can pick up supervising.
- The supervisor is woken when a run finishes, halts, or loses its host, and not otherwise.
- A usage-limit stop never needs the operator: the run waits for the reset and continues.
- The supervisor may resume a halted run with its own instructions, up to a cap that whisper enforces.
- Every run leaves a readable timeline that lets the operator understand what happened without having watched it.
- The normal two-terminal way of working is unchanged.

## Non-goals

- Attaching to a background pair's terminals. The operator steers a run through the supervisor.
- ~~Workflow types other than SDD in the first version.~~ Lifted by 2026-12-03-auto-run-workflow-types-design.md.
- Merging, pushing, or deleting anything when a run finishes.
- Automatic cleanup of worktrees or run folders.
- A supervisor on a harness other than Claude Code. The commands are plain whisper commands, so another harness can follow later.
- Dashboard changes. An auto-run is an ordinary collab and already appears in `whisper collab dashboard`.

## Anti-goals

- A supervisor that resolves a halt by going against the approved spec, or by changing product behaviour nobody approved. Those halts go to the operator.
- A run that loops: resumed again and again by a supervisor that keeps misjudging the same halt.
- Anything that happens to a run silently. Every resume, wait and decision is in the timeline.
- A background run that can only be understood by opening provider transcript files by hand.
- Breaking or slowing the existing mount, notice-path, or workflow behaviour for operators who never use auto-run.

## Constraints

- **One collab per workspace.** Each worktree is its own workspace, so one auto-run per worktree.
- **A mounted agent needs a terminal.** `whisper collab mount` runs the provider CLI through a pseudo-terminal. A background run still needs a process that owns two of them.
- **A new folder triggers the providers' "trust this folder?" dialog.** A mounted session that receives a handoff while that dialog is up exits (claude) or stalls (codex). The eval kit already handles this in `eval/runner/arms/agent-trust.ts`.
- **Halt reasons are free text** (`workflows.halt_reason`). There are no halt categories to switch on.
  - The host adds two Claude permission-prompt halts (see the permission prompt design, 2026-12-06): `agent was denied 3 permission prompts in one turn (last: <who>: <tool>: <subject>)`, and `blocked on a Claude Code permission prompt (<who>: <tool>: <subject>); the deny hook did not answer it. Answer it in the claude mount terminal, then resume.` (or `(details unavailable)` in place of the details). `<who>` is `main` or `subagent <agent_id>`.
- **The supervisor exists only while its session is open and is not rate-limited.** It shares a subscription with the pairs it supervises.
- **Provider transcript files are owned by the providers.** Their format can change and the providers may delete them.
- **Schema changes are costly.** An installed 0.16.0 `whisper collab purge` refuses when it meets a `collab_id` table it does not know (see the notice-path spec, §6).
- **Repo rules:** worktrees live in `.worktrees/`; nothing is merged to `master` without asking; a bundled skill's content change needs a version bump.

## Approaches

Three ways to hold the hidden pair were considered.

1. **A run host process per run (chosen).** A detached process owns the two agent terminals for one run. It is based on what the eval kit does in `eval/runner/arms/pair.ts`, with one difference that matters: the eval kit runs one pair at a time on a private state root, and auto-run runs several pairs at once on the operator's shared state. Runs survive the supervisor's session, there is no new dependency, and the host is a natural home for the usage-limit timer and the timeline writer. The cost is a new long-lived process that must be made robust.
2. **A detached tmux session per run.** `whisper collab start` can already put a pair in tmux. This gives attaching for free, which the operator does not want, makes tmux a hard requirement for this mode, and still needs a process for the timer and the log.
3. **The supervisor's own background tasks hold the pair.** The least code, but the runs die with the supervisor's session and the limit resume depends on the supervisor being alive.

Hosting the pairs inside the existing broker daemon was also considered and dropped: one crash would take down every run.

The operator chose approach 1 on 2026-11-29.

For the timeline, there is one sensible way: merge the workflow events whisper already stores with each agent's own session transcript file, by timestamp. Recording the raw terminal gives screen noise, not clean one-line tool entries.

## Decisions

Decided by the operator on 2026-11-29:

- **D1.** The hidden pair is held by a run host process, one per run.
- **D2.** The feature and its commands are named `auto-run`.
- **D3.** The supervisor resumes halted runs on its own judgement, up to a cap.
- **D4.** A usage-limit stop is not a reason to involve the operator. The run and the supervisor both continue after the reset.
- **D5.** The operator is needed when resolving a halt could go against the approved spec, or would change product behaviour without prior approval.
- **D6.** Runs are watched the way subagent tasks are. Notifications are brief and do not interrupt the spec discussion.
- **D7.** The operator deals with a parked run through the supervisor, not by opening the pair.
- **D8.** Each run has one timeline with both agents' transcripts merged in. Tool calls appear as one line each, with the command and without the result.
- **D9.** Defaults: claude implements, codex reviews, overridable per run. On finish the pair is shut down, the worktree and branch are left alone, and nothing is merged.

## Design

### 1. Overview

```
 Operator ⇄ Supervisor (Claude Code session, guided by the auto-run skill)
              │  whisper auto-run start     one per approved spec
              │  whisper auto-run wait      backgrounded; returns on finish, halt, stall or a lost pair
              │  whisper auto-run log       the timeline
              │  whisper auto-run resume    judgement resume, capped
              ▼
 ┌─ Auto-run A ─────────────────┐  ┌─ Auto-run B ─┐  ┌─ Auto-run C ─┐
 │ Run host (detached process)  │  │     same     │  │     same     │
 │  ├ hidden terminal: claude   │  │              │  │              │
 │  ├ hidden terminal: codex    │  │              │  │              │
 │  ├ usage-limit watch + timer │  │              │  │              │
 │  └ timeline writer           │  │              │  │              │
 │ worktree .worktrees/A        │  │ .worktrees/B │  │ .worktrees/C │
 │ collab A → SDD workflow      │  │              │  │              │
 └──────────────┬───────────────┘  └──────┬───────┘  └──────┬───────┘
                └─────────────┬───────────┴─────────────────┘
                              ▼
          Broker + shared database (existing, no schema change)
          <state root>/auto-runs/<run id>/   run record, events, timeline, transcripts, logs
```

An auto-run is an ordinary collab in an ordinary worktree, running an ordinary workflow. The only new thing is who holds the terminals and who watches.

### 2. Commands

All under `whisper auto-run`. Every command accepts a run id or the run's name.

| Command | What it does |
|---|---|
| `start --spec <path> --name <topic>` | Creates the worktree and branch, launches the run host, prints the run id. Returns once the host is launched; it does not wait for the workflow. |
| `wait <run>` | Blocks while the run is healthy. Returns when the run finishes, halts for a reason the host does not handle, is canceled, stalls, or loses its pair. |
| `list` | One line per run: name, state, phase and round, worktree, age. |
| `log <run>` | Rebuilds and prints the timeline. `--path` prints the file path only. |
| `resume <run> --message <text> --reason <text>` | A judgement resume. Refused once the cap is reached. |
| `park <run> --reason <text>` | Records that this run is waiting for the operator in its current condition. |
| `restart <run>` | Brings up a new host and pair for a run that lost its pair or stalled, and continues the workflow. |
| `stop <run>` | Cancels the workflow and shuts the pair down. Keeps the worktree, branch and run folder. |

`start` options: `--branch <name>` (default `feat/<topic>`), `--base <ref>` (default the current `HEAD`), `--implementer <agent>` (default `claude`), `--reviewer <agent>` (default `codex`), `--setup <command>`, `--max-judgement-resumes <n>` (default 2).

`wait` prints a short result and uses a distinct exit code per outcome:

| Outcome | Meaning |
|---|---|
| `done` | The workflow completed. |
| `halted` | The workflow halted and the host does not handle it. The halt reason is printed. |
| `canceled` | The workflow was canceled or the run was stopped. |
| `pair_lost` | The host process is gone, or one of the agents exited, while the workflow is unfinished. |
| `stalled` | The workflow reads as running, but neither agent has produced output and nothing in the workflow has changed for 45 minutes, outside a limit wait. |
| `setup_failed` | The worktree, setup command, or pair start failed before the workflow began. |

`wait` holds no state. It can be killed and run again at any time, and several can watch the same run.

`wait` on a parked run does not return for the condition the run was parked on. It keeps blocking until the run leaves that condition (§5).

### 3. Starting a run

`start` does the following, in order, and stops with a clear message at the first failure:

1. Refuses if `.worktrees/<topic>` or the branch already exists, or if a run with that name is unfinished.
2. Creates the worktree at `.worktrees/<topic>` on the new branch from the base ref.
3. Puts the approved spec into the worktree. The approved spec is the file's content as it stands in the calling checkout when `start` runs, whether or not that content is committed there. `start` reads those bytes once and compares them with the file at the same repo-relative path in the new worktree. If the worktree's file is missing or differs by a single byte (for example because `--base` holds an older revision), `start` writes the snapshot over it and commits it on the new branch. If the bytes already match, it commits nothing. The spec must be a file inside the repo; `start` refuses a path outside it, so a spec that exists only in the operator's central docs folder is mirrored into `docs/superpowers/specs/` first. `start` never changes the checkout it was called from, and it records the snapshot's content hash in the run record.
4. Creates the run folder and writes the run record.
5. Launches the run host detached and returns.

The host then:

1. Runs the `--setup` command in the worktree, if given (for this repo, `pnpm install`).
2. Grants folder trust for the worktree, and for the broker temp folder every mount is handed with `--add-dir`, to both providers (see §9).
3. Starts the two mounts in hidden terminals, with a scrubbed environment (see §9).
4. Waits for both agents to bind, then runs `whisper workflow start` for SDD on the spec.
5. Stays alive until the workflow is done or canceled, then stops the collab, writes the final timeline and exits.

If either agent's process exits while the workflow is unfinished, the host records it, shuts the other agent down and exits. Nothing in the broker halts a workflow whose agent has gone, so the host must not sit beside a dead pair. `wait` reports this as `pair_lost`.

### 4. The run folder and the run record

Each run has a folder at `<state root>/auto-runs/<run id>/`. The state root is `~/.ai-whisper` unless `AI_WHISPER_STATE_ROOT` is set. The folder is outside the worktree, so deleting the worktree does not lose the history.

| File | Contents |
|---|---|
| `run.json` | The run record: id, name, spec path, the spec snapshot's content hash, repo root, worktree, branch, base commit, agents, the resume cap, the host's process id and start time, and the collab and workflow ids once known. Written only by the host, atomically. |
| `events.jsonl` | Append-only. Host events, limit waits, and every supervisor decision. |
| `timeline.md` | The merged timeline (§7). |
| `transcripts/` | Copies of each agent's session transcript files. |
| `host.log`, `mount-<agent>.log` | The host's own log and the raw terminal output, for debugging the feature itself. |

**There is no new database table.** The workflow's state stays in the shared database, which remains the one source of truth for it. A run's state is derived when asked: the workflow's status from the database, the host's liveness from its process id and start time, and the resume count from `events.jsonl`.

### 5. Watching and supervising

The supervisor backgrounds one `auto-run wait` per run and goes back to the operator. When a `wait` returns, the harness re-invokes the supervisor, as it does when a subagent finishes. The supervisor then:

- **`done`:** notes it in one line and adds the run to the final report.
- **`halted`:** reads `auto-run log` and decides (§6). It either resumes and backgrounds a new `wait`, or parks the run with `auto-run park`.
- **`pair_lost` or `stalled`:** runs `auto-run restart` and backgrounds a new `wait`. After two restarts of the same run it parks the run instead. The restart count is read from `events.jsonl`, so it survives a change of supervisor session.
- **`setup_failed`, `canceled`:** parks the run with `auto-run park` and says why.

**Notifications.** One or two lines, added to the supervisor's next reply to the operator. A resume the supervisor handled itself gets one line too. A parked run is raised once more when the spec discussion reaches a natural stop, and again in the final report.

**Parking.** Parking is a recorded fact, not something the supervisor remembers. `auto-run park` appends a `parked` event to `events.jsonl` with the reason and the condition being parked on: the outcome `wait` reported, the workflow's status, and the time of the halt or loss. From then on:

- `list` shows the run as `parked`, with the reason.
- `wait` treats that condition as already reported. It blocks instead of returning it again.
- A run stops being parked when its condition changes: `auto-run resume`, `restart` or `stop` is applied to it, or the workflow's status changes for any other reason. Each of those appends its own event, and the earlier `parked` event no longer applies. `wait` then behaves normally.

The supervisor parks a run in every case where it hands the decision to the operator: a halt it will not resume, a reached resume cap, a third lost pair or stall, `setup_failed`, and `canceled`.

**Reconciling.** Whenever the supervisor wakes for any reason, and at the start of any session in a repo with unfinished auto-runs, it runs `auto-run list`. For every unfinished run that is **not parked**, it makes sure a `wait` is in the background. It starts no `wait` for a parked run and takes no action on it. This is how supervision recovers after the supervisor's session was closed or was itself rate-limited, without waking again for decisions that are already with the operator.

A supervisor session that finds parked runs it did not park itself mentions them once, in one line each, the first time it reports to the operator. After that they follow the normal rule: raised once more at a natural stop, and listed in the final report.

**Final report.** When no run is still going, the supervisor gives, per run: the outcome, the worktree and branch, the commit range, what verification the workflow recorded, its own resumes with reasons, and the path to the timeline. It merges nothing.

### 6. Halts and resumes

There are three kinds of resume, and only the second counts against the cap.

**Limit resumes, done by the host.** See §8.

**Judgement resumes, done by the supervisor.** `auto-run resume` wraps the existing `whisper workflow resume --message`, which restarts the halted phase with the halt reason and the message, plus the last handback and a digest of the rounds when the phase had escalated. Both `--message` (the instruction to the pair) and `--reason` (why the supervisor judged this within the spec) are required and are written to `events.jsonl`. The command refuses when the workflow is not halted, when the host is in a limit wait, or when the run has already had its allowed judgement resumes.

The supervisor resumes only when it is confident the instruction stays inside the approved spec. It parks the run for the operator when:

- resolving the halt could go against the approved spec;
- resolving it would change product behaviour that has no prior approval;
- the spec does not answer the question the pair is stuck on;
- the cap is reached; or
- it is unsure which of these applies.

**Operator resumes.** When the operator gives a decision on a parked run, the supervisor passes it on with `auto-run resume --by operator --message <text>`. These do not count against the cap and need no `--reason`. The resume ends the parking, and the supervisor backgrounds a new `wait`.

### 7. The timeline

One file per run, in time order, in this shape:

```
10:02:11 [ai-whisper] kickoff sdd · spec docs/superpowers/specs/…-design.md · claude implements, codex reviews
10:02:14 [ai-whisper → claude] <kickoff instruction>
10:02:20 [claude] I'll start by reading the spec and writing the plan.
10:02:31 [claude] Run Read(docs/superpowers/specs/…-design.md)
10:09:48 [claude] Run Bash(pnpm test --filter broker)
10:14:02 [ai-whisper] handoff claude → codex · plan review, round 1
10:14:05 [ai-whisper → codex] <review instruction>
10:19:40 [codex] Not approved: task 3 has no test for the stale case.
10:19:41 [ai-whisper] verdict: findings · handoff codex → claude, round 2
10:41:07 [ai-whisper] limit wait: claude hit its usage limit, resets 11:00
11:00:30 [ai-whisper] resumed after limit reset
11:52:16 [supervisor] halted: "…". Judged within spec §4. Resumed with: "…"
```

**Sources**, merged by timestamp:

- The shared database: workflow start and end, phases, rounds, handoffs, handbacks, verdicts, halts, resumes.
- `events.jsonl`: host events, limit waits, supervisor decisions.
- Each agent's session transcript: claude's files under `~/.claude/projects/`, codex's rollout files under `~/.codex/sessions/`, matched to the run by working directory and time window as `eval/runner/arms/session-usage.ts` already does.

**What goes in:**

- Each agent message, in full.
- Each tool call as one line, `Run <Tool>(<arguments, shortened>)`, with no result.
- Each handoff request and handback as an indented block, cut at 4,000 characters with a pointer to `whisper handoff show <id>` for the rest.
- A subagent an agent starts appears as one tool-call line. Its inner transcript is not merged.

**What stays out:** tool results, the agents' hidden reasoning, and terminal redraws. Tool results can be searched in `transcripts/`.

**When it is written:** at every halt, at the finish, and whenever `auto-run log` is called, including mid-run. Transcripts are copied into `transcripts/` at the same moments.

**When a transcript cannot be read** (missing, or a format the parser does not know), the timeline is still written from the other sources and carries a line saying which agent's transcript is unavailable. Unknown line types are skipped. A provider format change must never fail a run.

### 8. Usage limits

The host watches both hidden terminals for the providers' limit messages. The starting point is the detection in `eval/runner/quota.ts`, which is anchored to the CLIs' own wording so that agents writing about rate limits in code do not trigger it. Two things it lacks are new work: it reports a limit once and never again, and it returns the message text without working out the reset time.

Both providers continue by themselves when their limit resets: the CLI gives the session its own "the limit has reset, continue" prompt, with no menu to dismiss and nothing to type (stated by the operator on 2026-11-30; seen for claude in the session that built this). The agents therefore need no help. What needs help is the workflow around them, which would count the limited agent as idle, send reminders and then halt, and a halted resume restarts the phase. So the host only holds the workflow's clock. When a limit message appears:

1. It records a `limit wait` event with the agent and the reset time worked out from the message.
2. It pauses the workflow if it is running. A paused workflow sends no reminders and does not escalate for idleness.
3. It waits until the reset time, judged by the wall clock so that a sleeping laptop does not stretch the wait. With no readable reset time it retries every 15 minutes. A reset time that passed at most 15 minutes ago is kept rather than rolled to the next day, and the host then retries 2 minutes after the limit was seen: providers name the reset only to the minute and can show the limit again, or repaint the old message, just after it (added 2026-12-03 after two smoke runs waited a day for a reset that had already happened).
4. It resumes the workflow and records `resumed after limit reset`. It types nothing: the agent picks its interrupted handoff up again by itself, and a reply that arrives while the workflow is still paused is held and evaluated after the resume.
5. **Fallback.** If the limited agent's terminal shows no new output for 10 minutes after the resume, the host types one fixed line into it, once, saying the limit has reset and the agent should continue what it was doing and hand back as instructed, and records a `limit nudge` event. This covers a provider version that does not continue by itself. If the limit in fact still holds, the agent answers the line with the limit message and a new wait starts.

An agent that continues a little before the host resumes the workflow may change files while the workflow is paused. The existing paused-resume notice would then describe those files as changed by the operator. The host resumes at the reset time with no added margin to keep that window small; the notice is otherwise left as it is.

**When the limit already caused a halt.** The halt reason is the same text as for any silent agent, so the host does not read the reason. It goes by what it saw: a limit message from that agent, with no later output from it, before the halt. In that case the host resumes the halted workflow after the reset with a fixed message saying the stop was a usage limit, and types nothing. A halted resume restarts the phase from the beginning; the work already committed in the worktree stays.

If the agent hits the limit again straight away, the cycle repeats.

**Giving up after 24 hours.** Consecutive limit waits are counted from the `limit wait` events in `events.jsonl`, so a restarted host continues the count. When they add up to 24 hours with no progress in between, the host stops waiting. Progress is a workflow, judgement or operator resume, the agent's own output after a resume (`limit agent continued`), or a handback of the run's workflow recorded in the broker database. Progress is placed by its own time, not by when the host learnt of it: the last progress is the later of the latest progress event in `events.jsonl` and the latest handback's `resolved_at`, and the count is the limit-wait time after it (a handback inside a wait splits that wait; one during an in-flight resume call still counts). Before every new wait the host records `limit agent continued` for a watched agent that has shown output of its own since the resume. The database is read only when the count from the events (and the last handback already read) reaches 24 hours; if the read fails, the wait does not expire on that tick and the read is retried on the next (logged once per failure streak). This covers work done after a restart or after a wait abandoned for failed pauses, which no host watched. Neither elapsed time, a restart, nor a fresh mount's terminal output is progress. At that moment the workflow is paused, and a paused workflow is neither reported by `wait` nor accepted by `auto-run resume`. The host therefore applies the broker's halt operation (§10) to the paused workflow, with the reason "usage limit did not clear within 24 hours". That operation closes the open phase run as escalated, ends the interrupted handoff as failed so that a late reply or capture for it is refused, and sets the workflow to halted. The host records a `limit wait expired` event and stays alive with its pair.

`wait` then returns `halted` with that reason. The run can be resumed like any other halted run, by the supervisor's judgement or by the operator, and the resume restarts the phase from the beginning with a fresh handoff.

The whole run waits even when only one agent is limited, because the workflow is serial.

**Capture during a limit wait.** Pausing stops the reminders but not handback capture on the older paste path. The host removes `AI_WHISPER_NOTICE_PATH` from the mounts' environment so auto-runs start on the notice path, but a handoff that falls back from a notice to a paste is still captured by the idle `/copy` capture, which does not look at the workflow's status. Tested (`test/auto-run-limit-paste-fallback.test.ts`): without a guard, the limit screen was captured as that handoff's handback, both after the pause and from inside the pause call. A short screen became an empty handback, a longer one was recorded word for word. Either way the handoff was used up and the real reply was lost.

So the mounts carry a guard, scoped by context and not by text. An ordinary handback can quote the limit wording, so matching it is ruled out. The guard holds from the limit wait until the agent shows new output of its own after the resume. The resume alone does not end it: the mount has been idle since the limit screen appeared, so the first idle tick after `resumed after limit reset` would otherwise capture that screen before the agent has started again (the provider's own continue can lag the printed reset time, and with no readable reset time the 15-minute retry can resume while the limit still holds). After every resume, halted resumes and waits on a workflow someone else paused included, the host watches the limited agent's terminal and records a `limit agent continued` event (`limit_agent_continued`, bookkeeping only, not shown in the timeline) the first time the agent prints something besides the limit message, blank redraws and the mount's own `[ai-whisper]` lines. After a nudge it keeps watching, without nudging again, so the event is still recorded when the agent answers. When a mount has `AI_WHISPER_AUTO_RUN_ID` and the last of `limit wait`, `resumed after limit reset`, `limit agent continued`, `limit wait abandoned` and `limit wait expired` for this mount's agent in that run's `events.jsonl` is a `limit wait`, or is a `resumed after limit reset` less than 30 minutes old with no `restart` after it, an automatically captured handback (idle `/copy` or turn event) is not submitted. The handoff stays accepted and a capture diagnostic with status `auto_run_limit_wait` is recorded. After `limit agent continued` the agent's real reply is captured as usual. The 30-minute limit is a safety release, so that a mount is never left unable to capture if the host dies or misses the agent's output. `limit nudge` is ignored. The host records `limit wait` before it pauses the workflow, so a capture fired during the pause is covered too. If pausing fails, the host keeps the wait and retries the pause on its next ticks, and abandons the wait only after five consecutive failures. An explicit `whisper handoff reply` is never held. An unreadable events file means no wait. A mount without `AI_WHISPER_AUTO_RUN_ID` never checks, so manual mounts behave as before.

**The supervisor's own limit** is outside whisper's control. The runs do not depend on it: the host carries them through the reset. The supervisor's own session continues by itself after its reset, the same way the agents do, and reconciles (§5) when it does.

### 9. Environment, trust and isolation

**Environment.** The host starts the mounts with the operator's environment, minus:

- `AI_WHISPER_AGENT` and `AI_WHISPER_COLLAB`. The supervisor may itself be a mounted agent, and an inherited seat would point the pair's commands at the wrong collab. Each mount stamps its own values as it does today.
- variables that mark a nested provider session.
- `AI_WHISPER_NOTICE_PATH` (see §8).

Credentials and `PATH` are kept. The eval kit's `agent-env.ts` strips those for its own reasons and is not the model here: the broker daemon inherits the first mount's environment, and the evaluator may need a key from it.

The host sets `AI_WHISPER_DUO=0`, since nobody sees the banner. The idle threshold keeps its product default.

**Folder trust.** A new worktree would stop both providers at their "trust this folder?" dialog. The host grants trust before starting the agents and leaves it granted. Trust covers the worktree and the broker temp folder (`$TMPDIR/ai-whisper/<user>/live-session-broker`) that every mount passes with `--add-dir`: Claude Code asks about that folder too, under its resolved path (`/private/var/...` on macOS), so both spellings are granted. (Added 2026-11-30 after the first real smoke run stalled at this dialog.) The eval kit's `agent-trust.ts` shows which files to write (`~/.claude.json`, `~/.codex/config.toml`), but it assumes one run at a time: it uses a fixed temporary file name and no lock, and it deletes the whole project entry on release. Several hosts, and the supervisor's own provider session, write these files at the same time. The product version takes a lock, uses a unique temporary name, checks after writing that the grant is present, and never removes an entry.

**Shared state.** All runs share the operator's state root and database. Each collab still gets its own broker daemon, started by its first mount, exactly as today. Database writes are already serialized.

**Permissions.** Mounts run in the same permission mode as today's mount. Nothing about sandboxing changes.

**Working directory.** The mounts' working directory is the worktree. A worktree under `.worktrees/` resolves as its own workspace, separate from the main checkout.

### 10. Lost pairs, stalls and restart

A run can stop moving without halting:

- **The host dies** (crash, reboot, kill). Its terminals and agents die with it. `wait` detects this from the process id and start time in `run.json`.
- **An agent exits** while the host lives. The host shuts down (§3).
- **The pair is alive but nothing happens.** `wait` reports `stalled` after 45 minutes with no agent output and no workflow change, outside a limit wait.

In the first two the workflow may be running, or it may be paused because the host was in a limit wait (§8) when the pair was lost. A stall is reported only for a running workflow. Today nothing can move a workflow in either state to a fresh start: there is no command to halt a running one, and resuming a paused one continues the old phase run, whose handoff belonged to an agent session that no longer exists. While that phase run stays open, the workflow driver starts no new kickoff.

Auto-run therefore needs one addition to the broker: a control operation that takes a workflow that is **running or paused** and, in one transaction:

- closes its open phase run as escalated;
- ends that phase's unresolved handoff as failed, so a late reply or capture for it is refused;
- sets the workflow to halted with a given reason.

It changes no schema and does nothing to a workflow that is already halted, done or canceled. After it, the existing halted resume applies, and that resume starts a new phase run with a fresh handoff. The operation has two callers: `restart` (reason "pair lost" or "stalled") and the host's 24-hour limit expiry (§8).

`restart` then, in order:

1. Shuts down whatever is left of the old host and pair.
2. If the old host was in a limit wait, records a `limit wait abandoned` event. The wait belonged to the old host and is not carried over as a timer.
3. Applies the halt operation if the workflow is running or paused. A workflow that is already halted is left as it is.
4. Launches a new host for the same run folder and worktree.
5. Resumes the halted workflow once the new pair is bound.

The agents start with new sessions and the phase starts over with a fresh handoff. Their context is the resume seed and the work already in the worktree.

**Restart during a limit that has not cleared.** The new host has no timer for the old limit. If the limit still holds, the new agent prints the limit message when it receives the fresh handoff, and the new host starts a limit wait of its own under §8. The 24-hour count continues from the earlier waits.

Restart is a mechanical action and does not count against the judgement cap, but the supervisor restarts a given run at most twice.

### 11. The supervisor skill and docs

- A new bundled skill, `ai-whisper-auto-run`, in `packages/cli/skills/`. It covers: when to offer auto-run, starting runs, backgrounding `wait`, reconciling, judging a halt against §6, writing the reason, the notification style, and the final report.
- A pointer in the existing `ai-whisper-workflow` skill, with its version bumped.
- `README.md` and `docs/workflows.md` gain an auto-run section. `CHANGELOG.md` gets an entry.
- The usage-limit detection moves from `eval/` into `packages/cli` and the eval kit imports it, so there is one copy. The trust grant gets a product version (§9); whether the eval kit switches to it is left to the builder.

## What the operator sees

1. The operator and the supervisor finish specs A, B and C. The operator says to start them.
2. The supervisor reports three runs started, with their worktrees, and returns to the conversation.
3. During the discussion of spec D, short notes appear at the end of the supervisor's replies: "Auto-run A finished." "Auto-run B halted on a missing test fixture; I resumed it (1 of 2)." "Auto-run C needs you: the reviewer wants an API change the spec doesn't cover. Parked."
4. The operator answers the question about C when ready. The supervisor passes the decision on.
5. When all three are finished, the supervisor gives the final report. The operator reads a timeline where needed, reviews each worktree, and decides what to merge.

## Testing

- **Timeline:** unit tests that merge fixture database rows, fixture `events.jsonl` and fixture transcripts from both providers; ordering across sources; a missing transcript; unknown line types; the 4,000-character cut.
- **Limit detection:** the existing eval tests move with the code.
- **Resume cap:** the third judgement resume is refused; limit, operator and restart actions do not count; refusal when the workflow is not halted.
- **`wait`:** each outcome and exit code; a dead host; an exited agent; a stall; being killed and re-run; two watchers on one run.
- **`start`:** existing worktree or branch; spec already at the base with the same content (nothing committed); spec missing at the base (copied and committed); spec present at the base with older content (the worktree ends with the calling checkout's bytes, checked by hash, and the workflow starts on them); the calling checkout is unchanged in every case; setup failure.
- **Host end to end:** with scripted fake agents: a run that completes, one that halts and is resumed, one that prints a limit message, and one whose agent exits. The eval kit's `fake-pair-agent.mjs` is passive (its dry runs inject verdicts into the database), so these tests need a fake that fetches and replies to handoffs.
- **Parallel runs on shared state:** three hosts at once on one state root, including three trust grants at the same moment. The eval kit never runs pairs in parallel, so this has no existing coverage.
- **Broker halt operation:** from running and from paused, it closes the open phase run, fails the open handoff, and halts; a reply to the failed handoff is refused; it is a no-op on halted, done and canceled workflows.
- **Restart:** a run whose pair was lost while running reaches a live pair and continues. A run whose host was lost during a limit wait (workflow paused) is restarted, reaches a fresh handoff in a new phase run, and progresses past it.
- **Limit expiry:** starting from a real paused limit wait, advance the clock 24 hours; the workflow becomes halted with the expiry reason, `wait` returns `halted`, and a following `auto-run resume` is accepted and produces a fresh handoff. The 24-hour count carries across a restart.
- **Parking and reconciling:** a parked halted run is shown as parked by `list`; a `wait` started on it blocks; a fresh supervisor session's reconcile starts no `wait` for it and produces no wakeup; after an operator resume the parking no longer applies and `wait` reports the next outcome. The same for a run parked after two restarts.
- **No regression:** the existing mount, notice-path and workflow suites pass unchanged.
- **Manual smoke checklist** in `docs/smoke-tests/`: three real runs in parallel, a real judgement resume, closing and reopening the supervisor session mid-run, and whether the worktrees appear in ai-14all.

## Phasing

Each phase is shippable and leaves existing behaviour untouched.

1. **Host and commands.** `start`, `wait` with all its outcomes, `list`, `park`, `stop`; the run folder and record; trust and environment handling; raw logs; the parallel-runs test. A supervisor can run three specs in parallel and is told when each ends, halts, stalls or loses its pair.
2. **Timeline and judgement.** `log`, transcript copying, `events.jsonl` supervisor entries, `resume` with the cap, and the supervisor skill.
3. **Limits and recovery.** Usage-limit detection, wait, resume and 24-hour expiry in the host; the broker halt operation and `restart`; README, docs and changelog. Until this phase, a lost or stalled run is parked for the operator.

## Calls made (for the operator to check)

These were not decided in the conversation. Each is a proposal.

- **The run record is files, not a database table.** The layout shown in the conversation put a small record in the broker. Files avoid a schema change and the purge guard problem, and the run folder is needed anyway.
- **`auto-run resume` is its own command** wrapping `workflow resume`, so the cap and the written reason are enforced by whisper and not only by the skill.
- **The cap is 2 judgement resumes per run**, settable at `start`.
- **`start` creates the worktree and commits the spec onto the new branch** when the base does not already contain it.
- **The default branch name is `feat/<topic>`.**
- **`--setup` exists**, because a fresh worktree has no installed dependencies.
- **`restart` exists**, capped by the skill at two per run, counted from the run's events.
- **`stop` cancels the workflow.** There is no separate "pause a run" command.
- **Handoff text in the timeline is cut at 4,000 characters.**
- **Limit waiting gives up after 24 hours.**
- **SDD only in the first version** (superseded: see 2026-12-03-auto-run-workflow-types-design.md).
- **Folder trust is granted and left in place.** Removing it risks clobbering the providers' config files while other runs and sessions write them.
- **The broker gains one control operation** (halt a running or paused workflow, closing its open phase run and failing its open handoff), used by `restart` and by the 24-hour limit expiry. Without it a lost pair cannot be recovered and an expired limit wait cannot be resumed.
- **Parking is a command, `auto-run park`,** so that the decision survives a change of supervisor session and `wait` stops reporting it.
- **The approved spec is the calling checkout's content at `start`**, and it replaces an older revision that the base may hold. The conversation's layout said the broker's role was unchanged.
- **A `stalled` outcome after 45 minutes of silence**, and an agent exit ends the host.
- **After a limit reset the host resumes the workflow and types nothing.** It types a continue line only as a fallback, once, when the agent has shown no output for 10 minutes after the resume (revised 2026-11-30).
- **A limit that had already halted the run restarts that phase from the beginning** after the reset.
- **The spec must be inside the repo.**
- **Auto-run mounts turn the duo banner off and always start on the notice path.**
- **A new standalone skill.** Earlier guidance says mid-workflow agent guidance belongs in prompt fragments, not new skills. The supervisor is a kickoff-side role outside any workflow, like `ai-whisper-workflow`, so a skill fits.

## Left to the builder

- The run id format and how names resolve to ids.
- The exact exit codes and output wording of `wait`.
- How the host is detached and how its liveness is checked across a reboot.
- The wording of the fallback continue line, and the proof that a limit wait ends with exactly one handback for the interrupted handoff.
- Working out the reset time from each provider's limit message, including time zones.
- The name and shape of the broker halt operation, and whether it is exposed as a CLI command.
- How `stalled` measures silence.
- The parser for each provider's transcript format, and how to pick the right files when a provider starts more than one session in a worktree.
- Whether to show the auto-run name on the dashboard card.

## Verified during design

- The eval kit runs a full pair with no visible terminal: two `whisper collab mount` processes under a pseudo-terminal, `whisper workflow start`, status polling, `whisper collab stop` (`eval/runner/arms/pair.ts`).
- Codex's rollout file carries timestamped entries for messages and tool calls with the tool name and its input (checked against a rollout written on 2026-11-28).
- `whisper workflow resume --message` restarts a halted phase with the halt reason and the message; the last handback and round digest are added only when the phase had escalated (`workflow-control.ts`).
- `whisper collab mount` creates the collab and starts its broker daemon by itself in a fresh workspace, and a worktree resolves as a separate workspace (`commands/collab/mount.ts`, `runtime/workspace-id.ts`).
- Resuming a paused workflow does not re-send an accepted handoff, and a workflow whose agent exited stays `running` with nothing to halt it (`workflow-control.ts`, `workflow-driver.ts`).
- The product does not detect usage limits today; only `eval/runner/quota.ts` does.

## Stated by the operator (2026-11-30)

- claude and codex both continue their work by themselves after a usage limit resets, with no menu to dismiss and no restart. This holds for the hidden agents and for the supervisor's session alike. The procedure in `docs/smoke-tests/auto-run-limit-spike.md` was not run; this statement replaces it.

## Not verified

- The reset-time wording each provider prints, beyond the examples already in the eval tests. An unreadable time falls back to the 15-minute retry.
- The fallback continue line against a real limited provider. Nothing has needed it yet.
- Whether worktrees created by `auto-run start` appear in ai-14all.
- How long a harness lets a background `wait` live. `wait` is safe to re-run, so a harness time limit costs only a re-launch.

## References

- `docs/superpowers/specs/2026-10-23-notice-path-handoff-design.md` — handoff delivery, idle and escalation, the schema constraint.
- `docs/superpowers/specs/2026-07-23-halted-resume-continuation-design.md` — what a halted resume carries.
- `docs/superpowers/specs/2026-08-10-pair-vs-solo-eval-kit-design.md` — the headless pair this design productises.
- `docs/superpowers/specs/2026-07-12-bundled-skills-ownership-design.md` — skill ownership and version bumps.
