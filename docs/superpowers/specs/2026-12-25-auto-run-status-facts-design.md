# Auto-run status facts — Design

**Date:** 2026-12-25
**Status:** Approved by the operator (2026-12-25) after a design conversation. Calls marked **(my call)** were made by the author; the operator saw most of them in the closing summary but did not choose them.
**Extends:** `2026-11-29-auto-run-design.md`, `2026-12-10-auto-run-json-output-design.md`.
**Canonical copy:** `~/.ai-pref-nsync/local-docs/ai-whisper/specs/2026-12-25-auto-run-status-facts-design.md`
**Repo mirror:** `docs/superpowers/specs/2026-12-25-auto-run-status-facts-design.md`
**Consumer:** a runs board in the Phingoo desktop app. Its spec is separate and comes after this one. Its approved mockup is `docs/design-specs/2026-12-25-auto-runs-board-prototype.html` in the phingoo repo.

---

## Goal and why

The operator runs several auto-runs at once, each started and watched by a supervising agent session in a different project. To learn how a run is doing, the operator has to ask that session. In the ten days before this spec the operator asked "how is it going" 17 times across five sessions. In 9 of those the run had already halted, stalled, lost its agents or finished, and nothing had said so.

`whisper auto-run list` answers "which runs exist and what state are they in". It cannot answer the three things the operator actually asked:

1. **Where is it?** A run in plan execution reads `running plan-execution r1` for a day. Task 61 of 66 is known only to the agent.
2. **Is it really moving?** `running` is also what a stuck run reads until the 45-minute stall rule fires, and that rule uses the session log's modification time, which keeps changing while an agent's screen repaints.
3. **Who is looking after it?** whisper does not record which session started a run or which one is waiting on it.

This spec makes whisper report those facts, as data, so that a program can show them without parsing whisper's files and without a model summarising anything. whisper computes every fact; a consumer displays them.

## Non-goals

- Any user interface. The Phingoo views are a separate spec.
- New ways to control a run. `resume`, `restart`, `park` and `stop` keep their behavior.
- Changing how a run's `state` is derived, the `wait` exit codes, or the 45-minute stall rule. See "Known weakness" under Behavior.
- Refusing or evicting a second waiter. More than one session may wait on a run, as today.
- A supervising agent that watches all runs. This spec only records who waits.
- A streaming interface for an agent's session. whisper publishes the path of the session log; a consumer reads the file.
- A count of runs that ended and were removed. `auto-run remove` deletes a run's record, so whisper cannot count them; the consumer keeps its own archive.
- A summary of a run written by a model.
- Changes to the supervisor skill `ai-whisper-auto-run` or to any workflow skill, other than the two additions to the plan-execution ledger reference in section 4 and the `--since 7d` instruction in section 1b. How a supervisor judges, resumes or parks a run does not change.

## Anti-goals

- A fact that is guessed. When whisper cannot read something, the field is `null`. It never shows a stale or invented value.
- `list` becoming slow or fragile because of the new fields. A run whose new facts cannot be read still appears, with those fields `null`.
- whisper knowing about Phingoo. The origin of a session is an opaque string that whisper stores and returns.

## Behavior

All additions are additive under `schemaVersion` 1, as section 4 of `docs/auto-run-json-contract.md` allows. That document is updated with every field and command below.

### Terms

- **Entry:** one item of a run's timeline: a message an agent wrote, a tool call it made, or an event whisper recorded. These are the `TimelineEntry` values `timeline.ts` already builds from run events, workflow history and the agents' transcripts.
- **Activity:** an entry written by an agent in its main session, or any record written to the transcript of a subagent that session started. Subagent records are not entries and are never listed; they count only as a time. Plan execution does most of its work in subagents, so a main session can be silent for many minutes while work goes on **(my call; the operator asked for a judgement that can be trusted, and a check of past runs found 62 of 70 long silences in a main session had a subagent writing)**. Where a provider's subagent transcripts cannot be found, only entries count.
- **Turn:** the stretch in which one agent holds a handoff. It starts when the handoff is created. It is open while the handoff's status is `pending`, `deferred` or `accepted` and the workflow is neither `done` nor `canceled`. It ends when the handback arrives; for a handoff that failed without a handback (an escalation or a recovery halt), when the handoff was resolved; and for a handoff still unresolved when its phase run ended, at that phase run's end **(my call)**. A turn belongs to one phase, one agent and one round.
- **Turn holder:** the agent of the open turn, if there is one.
- **Live run:** a run whose `state` is none of `done`, `canceled`, `setup_failed`.
- **Origin:** the value of the environment variable `AI_WHISPER_ORIGIN` in the process that ran a whisper command. A terminal host sets it to identify the terminal; whisper never interprets it. It is kept only when it is 1 to 200 printable ASCII characters; otherwise it is treated as absent **(my call on the name and the limits)**.

### 1. New fields in `whisper auto-run list --json`

Each run gains these fields. For a run that is not live, every one of them is `null` except `worktreePresent`, `startedBy` and `stateSince`.

| Field | Type | Content |
|-------|------|---------|
| `lastEntryAt` | string or null | Time of the newest activity of either agent (see Terms: entries of any kind the agent wrote, handbacks included, and subagent records), as ISO 8601. `null` when there is none yet. |
| `turn` | object or null | The open turn: `{ "agent": "claude", "role": "implementer", "round": 1, "since": "<ISO time>" }`. `null` when no handoff is open. |
| `quiet` | boolean or null | `true` when `state` is `running`, the workflow's own status is `running` (not `paused`), a turn is open, and more than the notice idle cap (the value `parseNoticeCapMs` returns, 15 minutes by default) has passed since the turn's **quiet start**. The quiet start is the later of the turn holder's newest activity and `turn.since`; for a holder with no activity at all it is `turn.since`. Only the holder's activity counts, not the other agent's. So a holder that was silent for 30 minutes and received its handoff one minute ago is not quiet. Exactly the cap is not yet quiet. `false` otherwise for a live run whose workflow could be read. |
| `progress` | object or null | Task progress: `{ "done": 60, "total": 66, "current": "61" }`. Present whenever the run is live and its `phase` is `plan-execution`, including while it is halted, parked or has lost its pair there. `null` in every other phase and whenever it cannot be read. See section 4. |
| `supervisor` | object or null | The session waiting on the run: `{ "origin": "<string or null>", "since": "<ISO time>" }`. `null` when no live `wait` exists for the run. See section 5. |
| `startedBy` | object or null | `{ "origin": "<string or null>" }` recorded by `auto-run start`. `null` for a run started before this change. |
| `worktreePresent` | boolean | Whether the run's worktree directory exists now. |
| `stateSince` | string or null | The time the run entered the state that `state` reports, as ISO 8601. For an ended run (`done`, `canceled` or `setup_failed`) it is the run's end time as section 1a defines it, the same value `--since` tests. For `halted`, `parked`, `pair_lost` and `limit_wait` it is the time of the event or workflow change that put the run there. For `running` it is the time of the start, resume or restart that last made it run. For `stalled`, which whisper works out when it reads the run, it is the time the stall rule was first met. `null` when whisper cannot tell, and whenever `state` is provisional because the database is busy. It does not change between two readings that report the same unbroken state **(my call on every rule in this row)**. |

Rules:

- The fields come after the existing ones, in the order above.
- A busy database gives `turn`, `quiet`, `lastEntryAt`, `progress` and `stateSince` as `null`, as it already gives `phase` and `round`. `quiet: false` is printed only when the workflow was actually read; the reader must be able to tell "busy" from "no such row" for this **(my call)**.
- Reading these fields must not change the run: no event is appended, no transcript is copied into the run folder.
- **Size limit, accepted by the operator on 2026-12-26.** To write no file at all, `list` and `show` read the workflow database from an in-memory copy. A database or WAL of 2 GiB or more cannot be read that way: both commands then exit 1 with a message on standard error. The operator judged a database of that size unrealistic (it was 55 MB on that day) and ruled out a hand-written reader for SQLite's file format. Opening such a database natively, letting SQLite write its own `-shm` file, was also allowed but was not built.
- Facts for ended runs are not computed, and `list` never reads a transcript in full: with 100 ended runs and 5 live runs, one of which has a generated 20 MB transcript, `list --json` completes within 2 seconds in the test suite **(my call on the numbers)**. The builder also times it once on a machine with real runs and records the figure in the pull request.

The text output of `list` shows, for live runs, the task count when present, the turn holder, and the time since `lastEntryAt`, and marks a quiet run **(my call)**. The text output is not a contract.

### 1a. Filtering `list`

`list` prints every run on record today: 80 on the operator's machine, 76 of them ended, 37.7 KB as JSON. Two flags cut that down. Both apply to the text and the JSON output.

```
whisper auto-run list [--live] [--since <window>] [--json] [--pretty]
```

- Only an ended run (state `done`, `canceled` or `setup_failed`) has an **end time**. It is set by the run's state **(my call on each rule)**:
  - `done`: the time of the workflow's last update.
  - `canceled`, when the run has a `stopped` event: the time of its first `stopped` event. `auto-run stop` records that event before it tries to cancel the workflow and carries on when the cancellation fails, and a run stopped after a setup failure has no workflow at all. So the workflow's update time may be missing or may have nothing to do with the cancellation, and it is not used for a stopped run.
  - `canceled`, with no `stopped` event (the workflow was canceled some other way): the time of the workflow's last update.
  - `setup_failed`: the time of the run's latest `setup_failed` event.
- The end time does not move when later events are appended to the run. `stateSince` of an ended run is this same value.
- `--since <window>` keeps a live run always, and an ended run only when its end time is inside the window. `<window>` is a whole number followed by `d` or `h` (`7d`, `36h`), or the word `all`. Anything else is an error: exit 1, a message on standard error, empty standard output.
- `--live` keeps a live run always, and an ended run only while its worktree still exists (`worktreePresent` is `true`), however old it is. This is the set a board shows: runs in flight, and finished runs nobody has cleared.
- With both flags an ended run must pass both tests.
- **Defaults.** Text output with neither flag behaves as `--since 7d` (operator's choice: nothing runs for 25 days, so older rows are noise). When that default hides runs, the text ends with one line saying how many and naming `--since all`. The default applies only when neither `--live` nor `--since` is given: `--live` alone has no window in either output form, so text `list --live` still prints an ended run that kept its worktree for eight days, and only an explicit `--live --since 7d` drops it **(my call; the rule above says `--live` keeps such a run "however old it is")**. JSON output defaults to `all`, so it still prints every run when no flag is given (operator's choice, on the author's recommendation): desmondos calls `list --json` with no flags and looks up runs that may have ended more than a week before it cleans them up, and the contract says the command "prints every run".
- The JSON top-level object gains `"filter": { "live": <boolean>, "since": "<window as given, or all>" }` after `schemaVersion`, so a consumer can see what was applied **(my call)**. `list --live --json` prints `"since": "all"`.
- Order stays newest first.

### 1b. The supervisor skill asks for the last 7 days

The supervisor skill `ai-whisper-auto-run` (in `packages/cli/skills/`) tells a supervising session to run `whisper auto-run list` in three places today: `SKILL.md`, `references/reconcile.md` and `references/restarts-and-limits.md`. A session that reads the full list spends most of what it reads on runs that ended weeks ago.

- Every instruction in that skill to list runs becomes `whisper auto-run list --since 7d`, written out with the flag, in whichever output form the instruction uses (operator's choice). The flag is explicit so the instruction holds even where a default differs.
- The skill says in one sentence why: older ended runs are not the session's concern, and a live run always shows however old it is, so a run parked ten days ago is still listed.
- The skill's `version` is bumped, and its evals are updated where they quote the command or its output. Nothing else in the skill changes.
- desmondos is not a supervisor session and keeps calling `list --json` with no flags.

### 2. New command `whisper auto-run show <run> --json`

`<run>` is a run id or name. Prints one object and exits 0. `--pretty` works as on the other commands. Without `--json` it prints the same facts as readable text **(my call)**; that text is not a contract.

```json
{
  "schemaVersion": 1,
  "run": { "...": "every field of this run's entry in list --json" },
  "agents": [
    {
      "agent": "claude",
      "role": "implementer",
      "alive": true,
      "exitedAt": null,
      "lastEntryAt": "2026-12-24T17:22:08.000Z",
      "lastOutputAt": "2026-12-24T17:29:41.000Z",
      "lastMessages": [{ "at": "2026-12-24T17:21:50.000Z", "text": "Task 60 is approved; ..." }],
      "sessionLog": "/Users/me/.ai-whisper/auto-runs/ar_.../mount-claude.log",
      "screen": { "cols": 120, "rows": 40 }
    }
  ],
  "phases": [
    {
      "name": "plan-execution",
      "startedAt": "2026-12-23T17:43:46.238Z",
      "endedAt": null,
      "outcome": null,
      "turns": [
        {
          "id": "<stable turn id>",
          "agent": "claude",
          "role": "implementer",
          "round": 1,
          "startedAt": "2026-12-23T17:43:46.238Z",
          "endedAt": null,
          "entryCount": 1424,
          "summary": "Task 60 is approved; its one carried item is ..."
        }
      ]
    }
  ],
  "history": [
    { "kind": "halt", "at": "<ISO time>", "reason": "<halt reason>" },
    { "kind": "judgement_resume", "at": "<ISO time>", "reason": "<why it stays within the input>", "message": "<instruction>", "number": 1, "origin": "<string or null>" }
  ]
}
```

`agents`, one object per agent of the pair, implementer first:

| Field | Content |
|-------|---------|
| `alive` | `true` when the run's host is alive, a `pair_bound` event exists, and no `agent_exited` event names this agent since the latest `pair_bound`. `false` otherwise, including before the first `pair_bound`. |
| `exitedAt` | Time of that `agent_exited` event, or `null`. |
| `lastEntryAt` | Time of this agent's newest activity, or `null`. |
| `lastOutputAt` | Modification time of the agent's session log, or `null` when the file is missing. It shows that the terminal drew something. It is not evidence of work: an idle agent's screen also repaints. |
| `lastMessages` | The agent's newest messages, at most 3, newest first, each cut to 600 characters **(my call on both numbers)**. Entries of kind `message` only: no tool calls and no handback blocks. |
| `sessionLog` | Absolute path of the file holding the agent's raw terminal output. The file is append-only raw terminal bytes. A consumer may read it, including only its tail. It is the single path inside a run's folder that this contract covers. `null` when the file does not exist. |
| `screen` | `{ "cols": <number>, "rows": <number> }`: the size of the terminal the agent runs in, which is the size the bytes in `sessionLog` are drawn for. A consumer that renders those bytes must use this size. The value comes from the same definition the host uses to start the agent, not from a second copy of the numbers. Always present. |

`phases`, newest first. Each phase's `turns` are newest first:

| Field | Content |
|-------|---------|
| `name`, `startedAt`, `endedAt`, `outcome` | From the workflow's phase runs. `endedAt` and `outcome` are `null` for the current phase. |
| `turns[].id` | An id that stays the same across calls for the same turn. |
| `turns[].round` | The round number of the handoff the turn answers. |
| `turns[].entryCount` | Number of entries inside the turn. |
| `turns[].summary` | The last entry of kind `message` the turn's agent wrote inside the turn, cut to 300 characters **(my call)**. Handback blocks do not count. `null` when it wrote none. |

Which item an entry belongs to is decided by the entry's **position** in the run's ordered timeline, never by comparing times **(my call)**. The ordered timeline is the list `mergeTimeline` returns and `whisper auto-run log` prints: entries in time order, and entries that share a time in the order that function already fixes (workflow entries by cause and effect, then run events, then transcript entries). Times alone cannot decide it: a phase start, a handoff's two entries and an agent's message can all carry one timestamp.

- A handoff appears in the timeline as two entries, its header line and its request block, and a handback as one. These are the turn's **own entries**.
- A turn owns one unbroken range of positions. It starts at the first of the turn's own entries. For a turn with a handback it ends at the last of its own entries, which is the handback. For an open turn it ends at the last entry of the timeline. For a turn that ended without a handback it ends at the last entry whose time is earlier than the turn's end time, and never before the turn's request block.
- So an entry that shares a time with a handoff belongs to that turn when it is positioned after the handoff's header, and to whatever precedes the turn when it is positioned before. An entry positioned after a handback is outside that turn even when it shares the handback's time.
- Turns of one workflow do not overlap. Should two ranges overlap, an entry in both belongs to the turn that starts later.
- Entries outside every turn's range belong to turn-like items whose `agent` is `"ai-whisper"` and whose `role`, `round` and `summary` are `null`. Each is one unbroken range of positions between two turns, before the first turn or after the last. Its `startedAt` and `endedAt` are the times of its first and last entry. An empty range produces no item.
- A phase begins at the position of its `phase <name> started` entry and runs to the position before the next such entry. Entries before the first phase's start go to the first phase. A range of `ai-whisper` entries that crosses a phase's start is split there into one item in each phase, so the entries that close a phase stay in the phase that ended.
- A run with no phase at all has one phase item with `name`, `startedAt`, `endedAt` and `outcome` all `null`, holding one `ai-whisper` item, so every entry stays reachable.
- Because every item is an unbroken range and the ranges cover the timeline, reading the phases, their items and each item's entries in the order `show` gives them (all newest first) yields the ordered timeline exactly reversed, entries with equal times included.

For a run whose agents' original transcripts are gone, `show` reads the copies kept in the run folder, file by file. `show` writes nothing in either form.

`history`, newest first: one item per halt, resume, restart, park and usage-limit change of the run. It is built from the same lifecycle the timeline uses (`buildLifecycle`) together with the run's events, so it agrees with `whisper auto-run log`. A halt that a restart causes on its own way to resuming the workflow is not listed; the `restart` item stands for it **(my call)**. Each item has `kind` and `at`. By kind:

| `kind` | Extra fields |
|--------|--------------|
| `halt` | `reason` (the workflow's halt reason) |
| `judgement_resume` | `reason`, `message`, `number` (1-based), `origin` |
| `operator_resume` | `message` (a string, or `null` for a resume made outside auto-run without one), `origin` |
| `restart` | `origin` |
| `parked` | `reason`, `origin` |
| `limit_wait` | none |
| `limit_resumed` | none |
| `limit_wait_expired` | none |
| `limit_wait_abandoned` | none |

`origin` is `null` for events recorded before this change or by a process without one.

Errors: an unknown run prints a message on standard error and exits 1 with empty standard output. A database error other than busy does the same. A busy database follows the `list` rule: exit 0, with `phases` as an empty array and `run.phase` `null`. `--limit` or `--before` without `--turn` is an error (exit 1).

### 3. Reading a turn's entries

```
whisper auto-run show <run> --turn <turnId> [--before <cursor>] [--limit <n>] --json
```

Prints `{ "schemaVersion": 1, "turnId": "...", "entries": [...], "nextCursor": "<string or null>" }`.

- `entries` are in the reverse of their order in the timeline: newest first, and entries that share a time in the reverse of the order `whisper auto-run log` prints them. Each is `{ "at": "<ISO time>", "actor": "claude", "kind": "message", "text": "..." }`, with `actor` and `kind` as in `TimelineEntry`. Text is cut by the same rules the timeline file uses today.
- `--limit` defaults to 50 and is at most 500. A value outside 1 to 500 is an error.
- `nextCursor` is `null` when no older entry remains; otherwise passing it as `--before` returns the next older page. A cursor stays valid while the run exists.
- An unknown turn id, or a `--before` value that is not a cursor this run produced, exits 1 with a message on standard error.
- A busy database exits 1 with a message that says the database is busy, so a consumer does not mistake a lock for a missing turn.
- Without `--json` the entries are printed as text.

`show` without `--turn` never returns entries. A consumer loads them only for the turn a person opens.

### 4. Task progress

During the `plan-execution` phase of a spec-driven-development run, the implementer keeps a ledger at `<worktree>/.ai-whisper/plan-execution/<plan name>/progress.md`. The `Task <N>: complete (` line is defined in `packages/cli/skills/ai-whisper-plan-execution/references/ledger.md` and already read by that skill's `scripts/handback`. The `Task <N>: base <sha>` line is defined only in the skill's `SKILL.md` today.

- Task ids are whatever the skill's `scripts/task-brief --task-ids` rule accepts, which includes ids such as `3b` or `2.1`. They are compared as strings.
- `total` (number): the number of tasks in the plan file named on the ledger's first line, counted by that same rule. A relative plan path is resolved against the run's worktree.
- `done` (number): the number of distinct ids with a `Task <N>: complete (` line.
- `current` (string or null): the id of the last `Task <N>: base ` line in file order that has no `Task <N>: complete (` line for the same id.
- A missing ledger, a first line that names no plan, a missing plan file, an unreadable file or a `done` greater than `total` gives `progress: null`. Reading never throws.
- When several ledgers exist, the one whose folder was modified last is used **(my call)**.

The ledger reference gains two things: a row defining the `Task <N>: base <sha>` line, as `SKILL.md` already describes it, and a sentence saying that `whisper auto-run list` reads these two line types, so a later edit of the format knows it has a second reader. Nothing else in the skill changes. Because a bundled skill's file changes, the skill's `version` is bumped.

### 5. Who started a run and who waits on it

- `auto-run start` stores the origin in the run record as `startedBy`.
- `auto-run wait`, when it begins, writes a waiter record for the run holding its process id, that process's start time, the origin and the time. It removes the record when it exits, on any outcome and on a signal.
- A waiter record counts only while its process is alive, checked exactly the way `isHostAlive` checks a recorded host (a start time that cannot be read does not make it dead). A dead record is ignored by every reader. Only `wait`, when it begins on that run, deletes dead records; `list` and `show` never write.
- `since` is the time the record was written.
- The run's host removes `AI_WHISPER_ORIGIN` from the environment it gives the agents, so a whisper command an agent runs inside the run is not credited to the terminal that started the run **(my call)**.
- `supervisor` is the live waiter record with the newest time. Several live waiters are allowed; the newest wins.
- `resume`, `restart` and `park` add the origin to the event they append.
- Nothing else about `wait` changes: its polling, outcomes, exit codes and text are the same.

Where the waiter records are kept inside the run folder is the builder's choice. `auto-run remove` must still delete the whole run folder.

### 6. Documentation

- `docs/auto-run-json-contract.md`: the new `list` fields, the `--live` and `--since` flags with the `filter` object, the `show` command in both forms, the `AI_WHISPER_ORIGIN` variable, and the `sessionLog` exception to "the layout of a run's folder is not part of this contract".
- `CHANGELOG.md`: an entry under the next version.

### Known weakness, not fixed here

`stalled` is decided from the newest of the session logs' modification times and the workflow's update time. A session log is rewritten when an agent's screen repaints, so a hung agent with a live screen may never read `stalled`. `quiet` is added beside it and uses entries, which do not have this problem. Changing the stall rule itself would change what `wait` returns to supervisors and is left for a spec of its own.

## Decision log

| # | Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | Who computes the facts | whisper computes and exposes them; the consumer parses ledgers and timelines itself; supervisor sessions post updates | whisper computes **(my call, shown to the operator)** | whisper owns both file formats. A consumer that parses them breaks silently when a format changes. Supervisors posting updates is the pull model that failed. |
| 2 | How "is it moving" is reported | raw timestamps only; a derived word on top of them | Timestamps plus the derived `quiet` flag (operator asked for a judged answer with the age visible) | 9 of 17 asks were about runs whose listed state misled. The age lets a person check the judgement. |
| 3 | Threshold for `quiet` | a new constant; the notice idle cap | The notice idle cap **(my call)** | It is the 15 minutes whisper already treats as too long for an agent to stay silent, and it is already configurable. |
| 4 | What proves an agent is active | entries only; entries plus the path of the raw session log | Both (operator's choice) | The operator wants to see the last screen of the session as evidence it moved in the last minute. A text tail of that log is noise; the consumer renders it in a terminal widget. whisper rendering the screen itself was rejected: it adds a terminal emulator to whisper and gives snapshots, not a live view. |
| 5 | How the supervisor is known | assume the run's repository; record who started the run; record who is waiting | Record who is waiting, and also who started (operator's choice) | Supervision changes hands, and "nobody is waiting" is itself a fact the operator lacked. Matching runs to sessions by reading conversation transcripts was rejected as fragile and intrusive. |
| 6 | One supervisor or many | enforce one; allow many and report the newest | Allow many, report the newest **(my call, shown to the operator)** | Enforcing one means evicting a waiter, which belongs with the later design of a supervisor for all runs. |
| 7 | How a session is identified | whisper learns the host app's variable; a neutral variable the host sets | `AI_WHISPER_ORIGIN`, opaque **(my call, shown to the operator)** | whisper stays unaware of any particular host app. |
| 8 | Where task progress comes from | parse agent prose in the timeline; read the plan-execution ledger; a new command the agent calls | Read the ledger **(my call)** | The ledger's line formats are already fixed and machine-read by the skill's own script, and the skill ships in this repository. Prose parsing is unreliable; a new agent command adds a step agents can forget. |
| 9 | Shape of the timeline data | one flat list; grouped by phase and turn with entries loaded per turn | Grouped, entries per turn on request (operator's choice) | The operator wants a collapsible view by phase change and turn switch, newest first, and no loading of detail nobody opened. |
| 10 | Order of lists in `show` | oldest first; newest first | Newest first everywhere **(my call)** | It is the order the consumer shows, and one rule for phases, turns, entries and history avoids mistakes. |
| 11 | Counting ended and removed runs | whisper counts them; the consumer counts from its own archive | The consumer **(my call)** | `auto-run remove` deletes the record, so whisper has nothing to count. |
| 13 | What counts as an agent being active | main-session entries only; entries plus subagent transcript records | Entries plus subagent records **(my call)** | Plan execution works through subagents. Counting entries alone would mark a healthy run quiet most of the time, which is the false signal this spec exists to remove. |
| 14 | Cutting the list down | one `--live` flag; `--live` and a time window | Both flags (operator's choice) | `--live` is the board's set. The window is for a person reading the list. |
| 15 | Default window | none; 7 days for text and JSON; 7 days for text, all for JSON | 7 days for text, all for JSON (operator's choice) | Applying it to JSON too would silently hide runs from desmondos, which reads the full list with no flags. |
| 16 | How supervisor sessions avoid the full list | rely on the text default; the skill names `--since 7d` explicitly | The skill names the flag (operator's choice) | A supervisor should never read the whole history, whichever output form it uses. |
| 17 | Age of the current state | the consumer reads `show`'s history for every run; `list` carries `stateSince` | `list` carries it (operator left the call to the author) | The board shows "halted 9m ago" and "finished 3h ago" for every row and reads `show` only for the run that is open. |
| 18 | Terminal size for a consumer that draws `sessionLog` | the consumer assumes 120 by 40; `show` reports it | `show` reports it (operator left the call to the author) | The bytes are garbled at any other size, and an assumed size breaks silently when whisper changes its own. |
| 19 | How entries are assigned to turns | by comparing times, with a special rule for ties; by position in the ordered timeline | By position **(my call)** | Several entries often share a timestamp. A rule on times splits a turn's entries around its own handoff and makes the paged entries disagree with `whisper auto-run log`. Position has one answer for every entry. |
| 20 | End time of a canceled run | the workflow's last update; the `stopped` event when there is one | The `stopped` event when there is one **(my call)** | `stop` records the event first and tolerates a failed cancellation, and a run stopped after a setup failure has no workflow. The event is the one time that always exists and always means the cancellation. |
| 21 | Whether the 7-day text default combines with `--live` | always apply it to text; apply it only when neither flag is given | Only when neither flag is given **(my call)** | `--live` promises ended runs with a worktree at any age. A hidden window would break that for a person typing `list --live`. |
| 19 | A workflow database of 2 GiB or more | a hand-written reader for SQLite's pages; reject at that size; open it natively and allow SQLite's `-shm` file | Reject, with native open also allowed (operator's choice, made during the build's code review) | A database that size is unrealistic, and a second SQLite reader is a lasting cost for a case that far away. |
| 12 | Fixing the stall rule here | fix it now; leave it and add `quiet` | Leave it **(my call)** | It changes what `wait` returns to every supervisor. It deserves its own decision. |

## Acceptance criteria

1. `whisper auto-run list --json` prints `schemaVersion` 1 and, for every run, the eight new fields after the existing ones, in the documented order.
2. For a run that is `done`, `canceled` or `setup_failed`, the new fields are `null` except `worktreePresent`, `startedBy` and `stateSince`.
3. For a running run with an open handoff to the implementer, `turn.agent` is the implementer's agent, `turn.role` is `implementer`, and `turn.round` and `turn.since` match that handoff.
4. With no open handoff, `turn` is `null` and `quiet` is `false`. A handoff that failed without a handback, and one left unresolved by an ended phase run, do not count as open. A paused workflow has `quiet: false`.
5. `quiet` of a running run with an open turn is decided by the time since the later of the turn holder's newest activity and `turn.since`: more than the notice idle cap gives `true`, exactly the cap or less gives `false`. With the default 15-minute cap: a holder whose newest activity is 30 minutes old and whose turn started 1 minute ago has `quiet: false`; the same holder with a turn that started 16 minutes ago has `quiet: true`; a holder with no activity at all has `quiet: true` when its turn started 16 minutes ago and `quiet: false` when it started 1 minute ago; a holder whose newest activity is 1 minute old has `quiet: false` however old the turn is. Activity of the other agent does not change the result. A record newly written to a subagent's transcript of the holder's session counts as activity. Setting `AI_WHISPER_NOTICE_IDLE_CAP_MS` moves the boundary.
6. A fresh modification time on a session log, with no new activity, does not change `quiet` or `lastEntryAt`.
7. During plan execution with a ledger holding 60 `complete` lines and a `Task 61: base` line, and a plan of 66 tasks, `progress` is `{ "done": 60, "total": 66, "current": "61" }`. It stays present when that run halts or is parked in plan execution.
8. `progress` is `null` outside plan execution, with a missing or malformed ledger, and with a missing plan file. None of these makes `list` fail.
9. While a `whisper auto-run wait <run>` process is alive, `supervisor.origin` equals that process's `AI_WHISPER_ORIGIN` and `supervisor.since` is the time its record was written. After it exits or is killed, `supervisor` is `null`, whether or not its record file is still there.
10. With two live waiters, `supervisor` is the one that started later. When that one exits, it becomes the earlier one.
11. `wait` returns the same outcome, exit code and text as before this change, in every case its existing tests cover.
12. `startedBy.origin` equals the `AI_WHISPER_ORIGIN` of the `start` call. An origin longer than 200 characters or with a non-printable character is stored as `null`.
13. `judgement_resume`, `operator_resume`, `restart` and `parked` events carry the origin of the command that wrote them.
14. `worktreePresent` is `false` after the run's worktree directory is removed and `true` while it exists.
15. `list --json` and `show --json` append no event, write and delete no file, and copy no transcript.
16. With 100 ended runs and 5 live runs, one with a generated 20 MB transcript, `list --json` completes within 2 seconds in the test suite.
17. `whisper auto-run show <run> --json` prints `run`, `agents`, `phases` and `history` as documented, with phases, turns and history newest first.
18. `agents[].alive` is `false` for an agent named by an `agent_exited` event after the latest `pair_bound`, for both agents when the host is dead, and for both before any `pair_bound`.
19. `agents[].sessionLog` is an absolute path to an existing file, or `null`.
20. Every entry of the run's timeline is counted in exactly one item's `entryCount`, the `ai-whisper` items included, also for a run with no phase and for a run whose original transcripts are gone. Each item's entries are one unbroken range of the ordered timeline. For a timeline that has, at one timestamp and in this order, a `phase started` entry, a handoff's header and request, and a message of the receiving agent, followed later by another message and the handback: the `phase started` entry is in the `ai-whisper` item before the turn, and the other five entries are in the turn.
21. `history` lists every halt that `whisper auto-run log` shows, except a restart's own recovery halt, each with its reason, and every resume with its message. A resume made outside auto-run is an `operator_resume` with `origin` `null`, and its `message` is `null` when none was given.
22. `show <run> --turn <id> --json` returns that turn's entries newest first; following `nextCursor` until it is `null` returns each entry exactly once, and the total equals `entryCount`.
23. `--limit 0`, `--limit 501`, `--limit` or `--before` without `--turn`, an unknown turn id, a cursor the run did not produce and an unknown run each exit 1 with a message on standard error and empty standard output.
24. A turn's `id` is the same on two calls made before and after further entries are written to the run.
25. `auto-run remove` on an ended run still deletes the run folder, waiter records included.
26. `docs/auto-run-json-contract.md` documents every field and command above, and `CHANGELOG.md` has an entry.
27. The `ai-whisper-plan-execution` skill's ledger reference defines the `Task <N>: base <sha>` line and names `whisper auto-run list` as a reader, nothing else in the skill differs, and its `version` is bumped.
28. Tests leave no files behind outside the test run's temporary root.
29. An agent process started by the run's host does not have `AI_WHISPER_ORIGIN` in its environment.
30. `list --live` prints every live run, and an ended run only while its worktree directory exists, whatever its age. This holds for the text output too: text `list --live` prints a run that ended 8 days ago and still has its worktree, and text `list --live --since 7d` does not.
31. `list --since 7d` prints every live run, including one created more than 7 days ago, and an ended run only when its end time is within the last 7 days. A run stopped after a setup failure, which has no workflow, is kept or dropped by the time of its `stopped` event. So is a stopped run whose workflow could not be canceled, whatever that workflow's last update time is. `--since all` prints every run. `--since 36h` works; `--since 7`, `--since week` and `--since 0d` exit 1 with a message on standard error and empty standard output.
32. Text `list` with neither `--live` nor `--since` behaves as `--since 7d` and, when it hides runs, ends with a line giving their number and naming `--since all`. `list --json` with no flags prints every run, as before this change, except above the size limit in section 1.
33. With both flags, an ended run is printed only when it passes both tests.
34. `list --json` prints `filter` after `schemaVersion`, holding the values applied.
35. Every instruction to list runs in the `ai-whisper-auto-run` skill reads `whisper auto-run list --since 7d`; no bare `whisper auto-run list` instruction remains in its `SKILL.md` or references; its `version` is bumped; `shakespii lint` and `shakespii test` pass on the skill directory.
36. A run parked more than 7 days ago appears in `list --since 7d`.
37. `stateSince` of a halted run is the time of its halt and of a parked run the time of its park. For an ended run it is the end time `--since` tests: the workflow's last update for a `done` run; the first `stopped` event for a stopped run, including one stopped after a setup failure and one whose workflow was left uncanceled; the workflow's last update for a run canceled with no `stopped` event; the latest `setup_failed` event for a `setup_failed` run. A later event appended to an ended run does not change it. After a halted run is resumed, `stateSince` is the time of that resume.
38. Two `list --json` calls a minute apart on a run whose state did not change print the same `stateSince`. With a busy database it is `null`.
39. `show --json` prints `agents[].screen` with the columns and rows the host starts the agent's terminal with, read from the same definition; a test fails if the two can differ.

## Verification

- Run the checks that `.github/workflows/ci.yml` runs, exactly as it runs them, and they pass.
- On a machine with a live auto-run in plan execution: `whisper auto-run list --json --pretty` shows its `progress`, `turn` and `lastEntryAt`; `whisper auto-run show <run> --json --pretty` shows both agents and the phases; starting `AI_WHISPER_ORIGIN=test-origin whisper auto-run wait <run>` in another terminal makes `supervisor.origin` read `test-origin`, and stopping it makes `supervisor` `null`.
- Compare `whisper auto-run log <run>` with the entries returned by paging through every item of the same run, `ai-whisper` items included, in the order `show` lists them: the same entries in exactly the reverse order, entries with equal timestamps included.

## Left to the builder

- How `lastEntryAt` and the entries are read without copying transcripts into the run folder on every call, and how reads stay within the time limit (reading the tail of a transcript, caching by file size and modification time, or another way).
- The form of a turn id and of a cursor, within the stability rules above.
- Where waiter records live in the run folder, and how the record is removed on a signal.
- The exact text output of `list` and `show`.
- How the number of tasks is read from a plan file, following the plan format the `writing-implementation-plans` skill produces.
- Whether `alive` should also consult the collab's bindings in the state database, if the run's events alone prove insufficient in testing.
- How subagent transcripts are located for each provider, and which providers have them.
