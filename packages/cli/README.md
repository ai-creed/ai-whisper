# ai-whisper

ai-whisper pairs two coding agents — mount any two of Claude, Codex, agy, and Cursor — into a terminal-native pair that hand work back and forth under a single baton, so one agent implements while the other reviews, and a structured workflow drives the loop to a finished, reviewed deliverable without a human babysitting every round.

## Magic moment

Mount each agent in its own terminal. Each `mount` claims the current shell, launches the real provider CLI, and binds it to the collab:

```bash
# terminal 1
whisper collab mount claude
# terminal 2
whisper collab mount codex
```

Swap in any of the four agents — `whisper collab mount cursor` drives Cursor's `agent` CLI the same way, so e.g. `claude` + `cursor` is a valid pair.

Then, from inside either agent's session, kick off a structured workflow against a spec — just ask in plain language:

```text
Run spec-driven-development using docs/spec.md
```

From there ai-whisper runs the workflow autonomously:

- **Implementer / reviewer assignment** — the agent you trigger the workflow from becomes the implementer and the other agent becomes the reviewer; pass `--implementer` / `--reviewer` to choose explicitly. (Started outside a mounted session with no flags, it falls back to a default pairing and warns.) The baton passes between them; only one owns the turn at a time.
- **Autonomous execution** — the implementer does each step in its real session and hands the result back. An LLM evaluator judges whether the deliverable meets the request.
- **Review loops** — when work isn't good enough yet, the reviewer's findings are composed into a follow-up handoff and the implementer iterates. The loop repeats until the work is approved or the round budget is exhausted.
- **Resumability** — workflow and chain state is durable. If the broker restarts or you stop for the day, you recover and reconnect rather than starting over.
- **Deliverables** — you get committed code plus a review trail (per-step verdicts, round counts), inspectable at any time with `whisper collab dashboard`.

## Visual proof

A real `spec-driven-development` run: Claude (left) and Codex (middle) work in their own mounted
sessions while the dashboard (right) tracks the baton handoffs and per-phase verdicts (~20s).
Click the still to watch it play on the project page.

[![ai-whisper running a spec-driven-development workflow across two mounted agent sessions and the dashboard](docs/assets/workflow-demo-poster.png)](https://ai-creed.dev/projects/ai-whisper/)

## Who this is for

ai-whisper is for engineers who already lean on coding agents and want more structure around them:

- you already use coding agents heavily and want two of them to check each other.
- you work terminal-first and want the agents to live in real terminal sessions, not a web UI.
- you want multi-agent review — a second model gating the first model's output.
- you run long, structured workflows (spec → plan → implement → review) rather than one-off prompts.

It is **not** for:

- one-shot "vibe coding" where you just want a quick answer.
- background automation nobody watches. [Auto-run](#auto-run) builds specs in the background, but a supervisor session watches every run, and the results wait for you to review and merge.
- people new to coding agents looking for a guided, hand-holding experience.

## Prerequisites

You pair any two of four agents — `claude`, `codex`, `agy`, and `cursor`. ai-whisper drives the *real* Claude, Codex, Antigravity, and Cursor CLIs, so install and authenticate whichever of those you plan to mount first. ezio support was removed in v0.20.0 (ai-ezio is sunset).

- **[Claude Code CLI](https://claude.com/claude-code)** — the `claude` command, signed in.
- **[Codex CLI](https://github.com/openai/codex)** — the `codex` command, signed in.
- **[Cursor CLI](https://cursor.com/cli)** — the `agent` command, signed in. (Override the binary with `AI_WHISPER_CURSOR_CMD` if it is on your PATH under a different name.)
- **agy** *(optional)* — the `agy` command (Antigravity CLI), signed in. Mount it with `whisper collab mount agy` (manual-mount parity; no auto-launch via `collab start`).
- **Node.js 22+**.
- **An LLM evaluator with credentials** — workflows are gated by it and refuse to start without it. It supports four providers: **Anthropic** (default), a local **Ollama** model, **OpenAI** (and any OpenAI-compatible backend via a `baseURL` — Azure, OpenRouter, vLLM, LM Studio, …), or reusing an **already-mounted agent CLI** (`claude`/`codex`/`agy`) in non-interactive mode (no separate key — it reuses that CLI's own auth). See [Evaluator configuration](docs/evaluator-configuration.md).
- **tmux** *(optional)* — only for `whisper collab start`, which auto-arranges both agents into panes. The mount flow below does not need it.

> **Platform support:** ai-whisper is terminal-native and Unix-oriented — it drives interactive PTY sessions, so it runs on **macOS and Linux**. It is **not supported natively on Windows**: `whisper collab mount` / `reconnect` require a Unix tty-backed shell and will exit with an error pointing here. On Windows, run ai-whisper inside **[WSL2](https://learn.microsoft.com/windows/wsl/install)** — install Node, your agent CLI, and ai-whisper inside the WSL2 distro and run the commands there, where everything works as-is.

## Safety & permissions

ai-whisper launches each agent in **full-autonomy mode** so the relay can drive it unattended — `claude --dangerously-skip-permissions`, `codex --dangerously-bypass-approvals-and-sandbox`, and `agent --force` (Cursor). Inside the mounted workspace the agents read, write, and run commands without prompting. Point it at code you're willing to let two agents change autonomously, watch the run on the dashboard, and remember you are the final gatekeeper — review the result before you ship it. The deeper rationale is in [Concepts](docs/concepts.md).

## Quickstart

Install from npm:

```bash
npm install -g ai-whisper
```

Or from a repo checkout:

```bash
pnpm install
pnpm build
```

Install the bundled agent skills once (they let the agents verify, kick off, and report on workflows). This also installs `ai-whisper-code-review`, the skill workflow code-review handoffs use to evaluate agent-written code, `ai-whisper-plan-execution`, the skill plan-execution handoffs use to run an approved plan task by task, with checks run by the builder itself, a review of every task against the spec, and before the hand-over a whole-branch review and an acceptance pass that exercises the spec's acceptance criteria, and `writing-implementation-plans`, the skill plan-writing handoffs use to write and review an implementation plan against its spec:

```bash
whisper skill install
```

Workflows require an LLM evaluator with credentials — set this up before running one. See [Evaluator configuration](docs/evaluator-configuration.md).

Then mount both agents and run a workflow:

```bash
# terminal 1
whisper collab mount claude
# terminal 2
whisper collab mount codex
```

The first `mount` creates the collab and starts the broker daemon for the workspace; the second binds the other agent. From either session, start a workflow against a spec or goal file — `spec-driven-development` for a spec, `ralph-loop` for an open-ended goal, plus `quick-task`, `complex-bug-fixing`, and `deliberation` (see [Workflows](docs/workflows.md)). Not sure what an autonomous run looks like? The [interactive demo](https://ai-creed.github.io/ai-whisper/workflows-visual/) plays back a simulated run of each workflow, gates and all. Watch a real one with:

```bash
whisper collab dashboard
```

- `whisper collab dashboard` — live wall of recently-active collabs + per-run inspector.
  Add `--all` to show every workflow run (no per-collab masking); combine with
  `--window all` for the full run ledger.
- From the dashboard you can pause/resume/cancel a workflow run in place, or
  mark an escalated one done (`p`/`r`/`c`/`d`, each confirmed), and a header
  bar shows live counts of running / paused / stuck / done / canceled / idle
  runs.

> Running from a repo checkout instead of a packaged install? Build first (`pnpm build`) and invoke the CLI as `node packages/cli/dist/bin/whisper.js ...` wherever these examples say `whisper ...`.

## What happens if it fails?

A run that stops short usually **escalates** — it does not crash. When the evaluator can't resolve a phase (the round budget is spent, an agent reports it's blocked, or confidence stays too low), the loop halts and turn ownership returns to you. That's a designed exit, not a failure: run state is durable, so you read the dashboard, fix the spec or unblock the agent, and `whisper workflow resume <id>` to pick up where it left off. If the work is actually complete and only the verification was environment-blocked, verify it yourself and mark the run done with `whisper workflow complete <id>` (or press `d` on its dashboard card). Escalation is the system asking for a human exactly when it should — seeing it is normal, not a sign something broke.

## Core concepts

ai-whisper is **not a swarm**. The agents never type at once — work moves by a single baton, one owner at a time. Mounted sessions are *real* agent sessions in your terminal — Claude, Codex, Cursor, or agy CLIs — and those sessions are the source of truth. Autonomy is supervised: every handoff, verdict, and round is inspectable, and runs are resumable rather than fire-and-forget. Work is organized as structured workflows — explicit loops and state transitions, not a free-form chat.

Claude, Codex, agy, and Cursor are supported today — you mount any two of them; the architecture is provider-agnostic by design, so other coding-agent CLIs can be added behind the same relay.

For the full mental model, read [Concepts](docs/concepts.md).

## Auto-run

`whisper auto-run` builds an approved spec in the background while you keep working. Each run gets its own git worktree, its own hidden claude and codex pair, and runs one of the four workflow types there (spec-driven-development by default) with nobody at the terminals. A supervisor session (a Claude Code session using the bundled `ai-whisper-auto-run` skill) starts the runs, waits on them, and tells you when one finishes or needs a decision. You can run several at once.

```bash
whisper auto-run start --spec docs/specs/cache.md --name cache --setup "pnpm install"
whisper auto-run wait cache      # blocks while the run is healthy; the exit code is the outcome
whisper auto-run list            # live runs, and runs ended in the last 7 days
whisper auto-run show cache      # one run: its agents, phases and history
whisper auto-run log cache       # the run's timeline
```

The commands (every one takes a run id or the run's name):

| Command | What it does |
|---|---|
| `start --spec <path> --name <topic>` | Creates `.worktrees/<topic>` on a new branch, launches the run host, prints the run id and returns. Options: `--type` (`spec-driven-development` by default, `quick-task`, `complex-bug-fixing` or `ralph-loop`), `--branch` (default `feat/<name>`, or `fix/<name>` for `complex-bug-fixing`), `--base`, `--implementer`, `--reviewer`, `--setup`, `--max-judgement-resumes`. `--spec` is the input file for every type: a spec, task brief, bug report or goal. A `quick-task` brief that fails the task-brief validator is refused, with every violation printed, before any worktree, branch or run record exists. `--json` prints the new run's identity as JSON. |
| `wait <run>` | Blocks while the run is healthy. Returns on `done` (exit 0), `halted` (10), `canceled` (11), `pair_lost` (12), `stalled` (13) or `setup_failed` (14). A command error exits 1. |
| `list` | One line per run: name, type, state, phase and round, worktree, age, and for a live run its progress. `--live` keeps live runs and ended runs that still have a worktree; `--since <window>` (`7d`, `36h`, `all`) keeps live runs and runs ended within the window. With neither flag the text output behaves as `--since 7d` and says how many runs it hid. `--json` prints every run as JSON for programs unless a flag narrows it. |
| `show <run>` | One run's agents, phases, turns and history. `--turn <id>` prints that turn's entries, a page at a time (`--limit`, `--before`). `--json` prints the same as JSON. |
| `log <run>` | Rebuilds and prints the timeline; `--path` prints only the file's path. |
| `park <run> --reason <text>` | Records that the run waits for the operator in its current condition. |
| `resume <run> --by operator --message <text>` | Resumes a halted run with your own decision; needs no `--reason` and does not count against the cap. Without `--by operator` the command requires `--reason` (the supervisor cites the approved input) and counts against the supervisor's cap. |
| `restart <run>` | Brings up a new host and pair for a run that lost its pair or stalled, and continues the workflow. |
| `stop <run>` | Cancels the workflow and shuts the pair down. Keeps the worktree, branch and run folder. |
| `remove <run> --expect-head <sha>` | Deletes a finished run's worktree, local branch and run folder. It refuses (exit 3, nothing removed) unless the run is `done` or `canceled`, the worktree is clean and on its branch, and the branch is at the given commit. `stop` keeps the worktree; `remove` deletes it. `--json` prints the result as JSON. |

`--pretty` indents the JSON for reading; it only works with `--json`. The JSON shape is a versioned contract: see [Auto-run JSON contract](docs/auto-run-json-contract.md).

**The run folder.** Each run keeps its history in `<state root>/auto-runs/<run id>/` (the state root is `~/.ai-whisper` unless `AI_WHISPER_STATE_ROOT` is set), outside the worktree. It holds `run.json` (the run record), `events.jsonl`, `timeline.md`, `plan-execution/` (a copy of the builder's workspace) and `last-review.md` (the last review reply in full), copies of each agent's session transcript in `transcripts/`, and `host.log` plus `mount-<agent>.log` for debugging. There is no new database table; the workflow's state stays in the shared database.

**Reading the timeline.** `whisper auto-run log <run>` merges the database, the run's events and both agents' transcripts into one time-ordered file. Lines start with a time and a tag: `[ai-whisper]` for kickoff, handoffs, verdicts and halts, `[ai-whisper -> claude]` for what was sent to an agent, `[claude]` and `[codex]` for what the agents said and the tools they ran, and `[supervisor]` for every judgement resume and park, with its reason. Tool results and hidden reasoning are left out; search `transcripts/` for those.

**Usage limits.** When an agent hits its provider's usage limit, the host pauses the workflow and resumes it at the reset time. The agents continue by themselves and the host types nothing, except one fixed line if the agent shows no output for 10 minutes after the resume. While it waits, `list` shows the run as `limit_wait` and `wait` keeps waiting. You can end a wait early with `whisper auto-run resume <run> --by operator --message "…"`; the host also ends it as soon as the workflow is running again, whoever resumed it. From the limit wait until the agent shows new output of its own after the resume, its mount does not auto-capture a handback (capture status `auto_run_limit_wait`), so the limit screen is not recorded as a reply; the hold is released after 30 minutes regardless, so a mount is never stuck. If the waits add up to 24 hours with no progress, the host halts the workflow with the reason `usage limit did not clear within 24 hours` and `wait` returns `halted` for the supervisor or you to judge. If the workflow was already halted when the 24 hours ran out, the earlier halt reason stays, and the timeline's `limit wait expired after 24 hours` line identifies it.

**Permission prompts.** An auto-run mount denies every Claude Code permission prompt with a message telling the agent how to carry on (use the Edit/Write tools, put scripts in a file, keep commands short). The run halts after 3 denials in one workflow turn, or at once when Claude still shows a waiting prompt; answer a waiting prompt in the claude mount terminal before you resume. In a foreground workflow, a waiting prompt during a fetched handoff escalates that handoff with the tool and command in the reason. The prompt is left for you, and nothing is typed into the terminal.

**Nothing is merged.** Auto-run never merges, rebases or pushes, and it never deletes the worktree or branch. When a run is done, you read the timeline, review the worktree, and decide what to merge. For the workflow details see [Workflows](docs/workflows.md#auto-run-building-a-spec-in-the-background).

Known limits:

- Not for deliberation.
- claude and codex only (`--implementer` and `--reviewer` must differ).
- The input file must be inside the repo.
- Reset-time wording from real providers is only partly verified. When the reset time cannot be read, the host retries every 15 minutes.

## Duo characters

When enabled, a collab casts its two agents as a classic movie duo. The first `whisper collab mount` rolls a pair — Sherlock & Watson, Batman & Robin, Walter White & Jesse Pinkman, and four more — and each mount summons its character with ASCII art and an iconic one-liner before the agent CLI starts. The assignment sticks for the lifetime of the collab: the dashboard and relay chrome show `Batman (claude)` instead of a bare vendor name, and the agents themselves are told who they are (character flavor stays in conversational prose only — never in code, commits, or workflow verdicts).

It's cosmetic and **off by default** — a plain `whisper collab mount` rolls nothing, shows nothing, and uses plain vendor names everywhere. Opt in by setting `AI_WHISPER_DUO=on` (also accepts `1`, `true`, `yes`) in your environment; once enabled, silence a single mount with `--no-duo`, which overrides the environment for that mount.

## Learn more

- [Workflows](docs/workflows.md) — how to use the five workflows well: choosing between `spec-driven-development`, `quick-task`, `ralph-loop`, `complex-bug-fixing`, and `deliberation`, authoring the spec, task brief, goal, bug report, or seed that drives the run, and running an approved spec in the background with `whisper auto-run`.
- [Concepts](docs/concepts.md) — the mental model: baton handoff, real mounted sessions, supervised autonomy, workflow-first execution.
- [Relay & handoff flows](docs/relay-handoff-flows.md) — the complete handoff state machine, capture-status table, hotkey reference, per-step verdicts, and troubleshooting.
- [Evaluator configuration](docs/evaluator-configuration.md) — required credentials and options for the LLM evaluator that gates workflows.
- [Legacy attach mode](docs/legacy-attach.md) — the shelved `attach` / `adopt` flows, kept for historical reference.

## Workspace commands

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm format
```

## License

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). Contributions are
accepted under the [Developer Certificate of Origin](CONTRIBUTING.md) (sign off with
`git commit -s`).
