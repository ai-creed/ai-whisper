# Changelog

All notable changes to the `ai-whisper` package are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.25.0] - 2026-12-27

### Added

- **`whisper auto-run remove <run> --expect-head <sha>` deletes a finished run.** It removes the run's git worktree, its local branch and its run folder, so a run that `stop` left behind no longer has to be cleaned up by hand. The run must be `done` or `canceled`, the worktree clean and on the run's branch, and the branch at the commit given with `--expect-head`; otherwise the command refuses with exit status 3 and removes nothing. It does not check whether the branch was merged, and files that git ignores in the worktree are deleted with it. Exit status 1 is an error, after which a repeated call finishes the removal once you have done what the message says, if it names something. `--json` prints the result for programs (see `docs/auto-run-json-contract.md`). Removing a run that still has its worktree needs git 2.46 or later.
- **`whisper auto-run list` reports how a run is doing, and can be filtered.** Each run in `--json` gains `lastEntryAt`, `turn`, `quiet`, `progress`, `supervisor`, `startedBy`, `worktreePresent` and `stateSince`, and the top-level object gains `filter`. The text output shows a live run's task count, turn holder and time since its last entry, and marks a quiet one. `--live` keeps every live run and an ended run only while its worktree exists; `--since <window>` (`7d`, `36h` or `all`) keeps every live run and an ended run only if it ended within the window.
- **`whisper auto-run show <run>` shows one run in detail.** Its agents (whether alive, newest messages, session log), its phases split into turns, and its history of halts, resumes, restarts, parks and usage-limit waits. `--turn <id>` pages through one turn's entries with `--limit` and `--before`. It writes nothing (see `docs/auto-run-json-contract.md`).
- **auto-run records who started a run and who is waiting on it.** A terminal host can set `AI_WHISPER_ORIGIN`; `start` stores it with the run, `wait` keeps a waiter record while it runs, and `resume`, `restart` and `park` add it to the event they record. The run's agents do not inherit the variable.

### Changed

- **Text `whisper auto-run list` shows the last 7 days by default.** With neither `--live` nor `--since` it behaves as `--since 7d` and says how many older ended runs it hid; `--since all` lists them. `list --json` with no flags still prints every run.
- **`whisper auto-run list` no longer touches whisper's database files.** It answers from a copy in memory, as the new `show` does, where it used to leave `state.db-wal` and `state.db-shm` beside a closed database. A database that changes too often to be copied within 2 seconds counts as busy, and one of 2 GiB or more is an error.
- **The broker's `workflow.resumed` event carries the message given with the resume, and the status the resume replaced.** The new `message` field is absent when there was none; `auto-run show` reads it for a workflow resumed outside auto-run. The new `previousStatus` field, normally `halted` or `paused`, tells `stateSince` whether the resume ended a halt.
- **`whisper auto-run log` no longer says "resumed after limit reset" when the host resumed nothing because the workflow was already running.** Such a limit wait now ends with "limit wait ended: the workflow was already running".
- **`ai-whisper-auto-run` is at 0.9.0.** The supervisor lists runs with `whisper auto-run list --since 7d`.
- **`ai-whisper-plan-execution` is at 1.2.0.** Its ledger reference defines the `Task <N>: base <sha>` line and says that `whisper auto-run list` reads it and the `complete` line.
- **Builders check review findings before changing code in `ralph-loop`, `complex-bug-fixing` and `quick-task`.** The fix prompts ask the builder to check each finding against the code and the task, explain disputed findings to the reviewer and limit each fix to the issue raised. If a fix needs a design decision the task leaves open, the builder reports `CANNOT PROCEED` with the question.

## [0.24.0] - 2026-12-21

### Added

- **The auto-run folder keeps the builder's workspace and the last review.** `plan-execution/` is a copy of the plan-execution workspace (the ledger, briefs and reports; symlinks are never copied), and `last-review.md` is the last review reply in full. Both are written by the timeline, so a finished run can be audited from its folder.

### Changed

- **`ai-whisper-plan-execution` is at 1.1.0.** One blocking standard now serves every review (`references/blocking-standard.md`): a per-task review blocks, carries an item to the whole-branch review, or notes it, and the ledger records each carried item and its ruling. The whole-branch review is followed by an acceptance pass that exercises the spec's acceptance criteria. A full-run test failure that passes when run alone is validated in isolation and no longer sends the task back, and the ledger and review package record it. Fix rounds go to one fixer on the strongest tier that checks each finding against the code and the spec before changing anything. `scripts/handback` prints the handback from the ledger and writes it to `report.md` in the workspace.
- **`ai-whisper-code-review` is at 0.3.0.** It carries the same blocking list, and a test that fails in the full run but passes when run alone is listed under `Non-blocking risks:` instead of being a finding. In the SDD code review it reads the builder's `report.md` when it is current, and its output can carry an `Owner checks outstanding:` block for steps only the owner can do. That block is not a finding and does not stop an approval.
- **`writing-implementation-plans` is at 0.2.0.** A Coverage row whose proof needs the owner (a real sign-in, a physical device) is written with a Test cell that starts `Owner check:` and says what the owner runs and what they should see. The plan review rejects an owner check an agent could do.
- **`ai-whisper-auto-run` is at 0.8.1.** Its final report lists the owner checks outstanding, read from `last-review.md`. Three long sections moved into `references/`.
- **Engine prompts for the SDD plan-execution and code-review phases.** The execution gate treats a failure reported as validated in isolation, or a gate red only from before task 1, as a pass. The code-review request tells the reviewer where the builder's execution report is and adds the optional `Owner checks outstanding:` block, and the review evaluator ignores that block when it classifies a verdict. The fix prompt tells the builder to hand every finding to one fixer and not to fix them in its own session when it has a subagent tool.

### Fixed

- **Requests pasted into a claude pane arrive whole (#3).** A request longer than one pty read (about 1 KB) was typed into claude without paste markers, and claude could keep only the last read, so the agent saw just the tail of the request and reported it as cut off. With claude 2.1.293 this happened in most pasted requests. Requests, the persona brief, notice lines and an operator-amended request are now sent as one bracketed paste once claude has turned paste mode on; `/copy` is still typed. The paste-mode detector also recognises a toggle that is split across two output chunks. This affects paste delivery (`AI_WHISPER_NOTICE_PATH=off`, the notice path's paste fallback, manual accept and amend); codex and agy are unchanged.
- **Coverage rows that name a task by a bare or emphasised id now match their task.** `task-brief` and `review-package` now match a Task cell written as a bare number (`3`, `3, 5`) or wrapped in emphasis or code (`**Task 3**`), which they previously missed.
- **A brief with no Coverage rows is no longer silent.** When the plan has a Coverage table but no row names the task, `task-brief` puts a `WARNING:` line first in the brief and on stderr.

## [0.23.0] - 2026-12-15

### Changed

- **The bundled `ai-whisper-plan-execution` skill is rewritten (version 1.0.0) and no longer needs the superpowers plugin.** Its task loop, prompts and scripts are ported from that project under the MIT licence (the notice ships in the skill) and now live in the skill itself. A builder that runs an approved plan now works differently: the briefs and review packages it hands to subagents carry the plan's constraints, coverage rows and spec references; it runs each task's checks itself instead of trusting the report; reviewers judge against the spec first, and a result that breaks the spec is blocking even when the plan prescribes it; departures from the plan are listed in the handback; and the path is chosen by whether the session has a subagent tool, not by the harness's name.
- **The SDD code-review `fix` prompt points at the skill's fix-round procedure, and a findings round sends that prompt.** A fix round now has the builder check each finding against the code, add new commits on top of the reviewed ones (no amend, no rebase), and have the whole fix diff reviewed; the prompt names the plan and the spec, so the fix round can find the plan's workspace. Because the SDD code-review phase now renders its `fix` template on findings, a findings round no longer gets the generic findings wrapper.

### Fixed

- **`whisper auto-run start` no longer fails with `posix_spawnp failed.` on a fresh install.** The auto-run host now restores the execute bit on node-pty's `spawn-helper` before it spawns a mount, as the agent adapters already do.

## [0.22.0] - 2026-12-13

### Added

- **Bundled `writing-implementation-plans` skill.** A new bundled skill, installed by `whisper skill install`, for writing an implementation plan from an approved spec and for reviewing one. The plan carries a coverage table that ties every spec requirement to a task and a test, and a list of the choices the writer made where the spec was silent. Writer and reviewer run the same nine checks. The skill does not depend on ai-whisper and also works in an ordinary session.

### Changed

- **The SDD plan-writing phase uses the new skill.** The kickoff, `implement` and `fix` prompts point the writer at `writing-implementation-plans`, and the `review` prompt points the reviewer at its review procedure and now reviews the plan against the spec and the code the plan touches, not only the spec's acceptance criteria. The writer prompts also carry a new rule: when the spec cannot be met as written, the writer writes no plan and hands back CANNOT PROCEED, which halts the run for a human to change the spec.

### Fixed

- **`whisper collab tell` no longer fails when no reply arrives in time.** It now prints `Instruction sent; no reply yet.` and exits normally. A failed work item and every other error still fail the command. (#8)
- **Every workflow pause takes its own workspace snapshot.** After a paused workflow was resumed, a later pause took no snapshot, so its resume notice listed no changed files. (#6)

## [0.21.0] - 2026-12-10

### Added

- **JSON output for `whisper auto-run list` and `start`.** `whisper auto-run list --json` prints every run (id, name, type, state, phase, round, reason, repo, worktree, branch, base commit, creation time and resume counts) and `whisper auto-run start --json` prints the new run's identity, so a program can drive auto-runs without parsing text. `--pretty`, with `--json`, indents the output. Without `--json` both commands print what they printed before. The shape is a versioned contract: see `docs/auto-run-json-contract.md`.

## [0.20.0] - 2026-12-07

### Added

- **Claude permission prompts no longer stall an auto-run.** Claude Code still prompts in bypass mode for commands it cannot parse (for example "Dangerous rm operation not ruled out" on `$`-heavy heredocs), and an unattended run used to sit on that prompt until the 15-minute idle escalation. An auto-run's claude mount now denies every permission prompt through a `PermissionRequest` hook, with a message telling the agent how to carry on (use the Edit/Write tools, put scripts in a file, keep commands short); the agent continues instead of waiting. The run halts with a specific reason after 3 denials in one workflow turn, or within seconds when Claude still shows a waiting prompt. In a foreground workflow, a waiting prompt during a fetched handoff escalates that handoff with the tool and command in the reason; nothing is typed into the terminal. Bundled skill `ai-whisper-plan-execution` 0.2.1 tells implementers to edit files with Edit/Write rather than python or sed heredocs and to give every Bash command a description.

### Changed

- **Auto-run supervision is scoped to the session's repo.** Bundled skill `ai-whisper-auto-run` 0.8.0: `whisper auto-run list` shows runs from every repo on the machine, and the supervisor now acts only on runs whose worktree is inside the repo it was started in. Other repos' runs get at most a one-line mention unless the operator explicitly asks for them.

### Removed

- **The ezio provider (ai-ezio is sunset).** `whisper collab mount ezio` and every `ezio` agent value are gone; ezio input is refused with `ezio was removed in ai-whisper v0.20.0 (ai-ezio is sunset). Use claude, codex, cursor or agy.` Also removed: `whisper skill install --target ezio`, the `e2e:ai-ezio-*` scripts, and the `release-on-ezio` co-release workflow. ai-whisper now installs and builds without an ai-ezio checkout.

### Changed

- **Broker schema v9 deletes ezio sessions, bindings and attach claims.** Active workflows with an ezio role are halted at broker start with their open attempt closed, and such workflows can no longer be resumed; start a new workflow with claude, codex, cursor or agy.

## [0.19.0] - 2026-12-04

### Added

- **`whisper auto-run start --type`: auto-run is no longer SDD only.** `--type` accepts `spec-driven-development` (the default), `quick-task`, `complex-bug-fixing` and `ralph-loop`; `deliberation` and unknown types are refused with a message naming the accepted types. `--spec` is the input file for every type. For `quick-task`, `start` runs the task-brief validator and refuses a failing brief, printing every violation, before any worktree, branch or run record exists. The default branch is `fix/<name>` for `complex-bug-fixing` and `feat/<name>` otherwise; `--branch` overrides. Run records without a type read as SDD. `list` shows the type and the `log` kickoff line names the type and its input. Bundled skill `ai-whisper-auto-run` 0.6.0 picks the workflow type, writes the input file from a ticket, starts runs without asking when you delegated, and judges halts per type.

### Fixed

- **A limit wait can be ended by hand, and ends when the workflow is resumed outside the host.** `whisper auto-run resume <run> --by operator --message …` now works during a limit wait, on a paused or halted workflow; a supervisor resume is still refused. When the workflow is resumed by anyone other than the host (that resume, or `whisper workflow resume` in the run's worktree), the host ends its wait at once and records `limit_resumed` with `by: "external"`, so `auto-run list` no longer shows `limit_wait` for a running workflow.
- **No paste into an agent still on its limit screen.** While an auto-run mount holds its agent for a usage limit (until the agent shows output of its own after the resume, or 30 minutes), the notice ladder no longer falls back to pasting the request; it prints `paste fallback held — auto-run limit wait` once and pastes on a later idle tick once the hold ends.
- **An auto-run no longer waits a day when a usage limit shows up again just after its reset.** Providers name the reset only to the minute, so a limit seen again seconds after the resume, or a repaint of the old message, named a time that had just passed, and the host rolled it to the same time tomorrow. A reset time that passed at most 15 minutes ago is now kept, and the host retries 2 minutes later instead of waiting until the next day. The first resume still happens at the reset time itself.

## [0.18.0] - 2026-12-01

### Added

- **`whisper auto-run`: build an approved spec in the background.** `start`, `wait`, `list`, `log`, `park`, `resume`, `restart` and `stop` run the spec-driven-development workflow unattended in its own git worktree with a hidden claude and codex pair, one run host per run, so several specs can build in parallel under one supervisor session. `wait` reports the outcome by exit code (0 done, 10 halted, 11 canceled, 12 pair lost, 13 stalled, 14 setup failed). Each run keeps a run record, events, a merged timeline and transcript copies under `<state root>/auto-runs/<run id>/`. Before the agents start, the host grants both providers folder trust for the worktree and for the broker temp folder the mounts are handed with `--add-dir`, so no trust dialog stops a hidden agent. Supervisor judgement resumes are capped (default 2) and carry a reason. Limits: SDD only, claude and codex only, the spec must be inside the repo, nothing is merged or pushed and the worktree and branch are left for the operator.
- **Usage limits during an auto-run are waited out.** The host pauses the workflow at a provider usage limit and resumes it at the reset time; the agents continue by themselves and the host types nothing, except one fixed line if the agent shows no output 10 minutes after the resume. A limit that already halted the workflow is resumed after the reset. After 24 hours of consecutive limit waits the host halts the run for the supervisor. An unreadable reset time falls back to a 15-minute retry; real-provider reset wording is only partly verified. Auto-run mounts do not auto-capture a handback from the start of a limit wait until the agent shows output of its own after the resume, with a 30-minute safety release (new capture diagnostic status `auto_run_limit_wait`).
- **New bundled skill `ai-whisper-auto-run`** for the supervisor session: starts runs, backgrounds a `wait` per run, judges halts against the spec, and reports.
- **New broker operation** to halt a running or paused workflow whose agents are gone, so the halted resume can restart the phase (it ends the open phase run as escalated and the interrupted handoff as failed). No schema change: the schema version is unchanged and there is no new table.

### Security

- Patched Dependabot advisories: `fastify` raised to ^5.12.7 and `nanoid` to ^5.1.16, and the override floors raised for the MCP SDK, `hono`, the `express` chain, `ip-address` and `fast-uri`, plus the dev-only `vite`, `source-map-js`, `js-yaml`, `brace-expansion` and `@humanfs/node`.

## [0.17.0] - 2026-10-31

### Added

- **Read-heavy workflow phases now license harness-side parallel read subagents.** A canonical `WORKFLOW_READ_FANOUT_GUIDANCE` fragment rides every code-review handoff (SDD code-review, quick-task review, ralph chunk + acceptance reviews, bugfix fix review), the three deliberation Explorer research layers, and the bugfix diagnosis kickoff: read-only fan-out with synthesis before handback, writes and handbacks strictly serial, relay isolation intact. Deliberation Synthesis is deliberately excluded (composition, not breadth research). The `ai-whisper-deliberation-craft` (0.2.0) and `ai-whisper-code-review` (0.2.0) skills carry matching how-to sections.
- **Pair-vs-solo evaluation kit (`eval/`).** A resumable 90-run campaign runner comparing a solo headless implementer, a solo implementer with a mandated self-review protocol, and the ai-whisper pair on 15 fresh TypeScript tasks with held-out mechanical grading, metered-vs-estimated token accounting, pinned reviewer/evaluator configuration with pre-spend drift refusal, and a ledger-reproducible `report.md`. Dev tooling only; nothing ships in the CLI package.
- **Eval campaigns bill the claude seats to the claude.ai subscription by default.** `pnpm eval -- init --billing subscription|api` pins who pays for the solo arms and the Arm C claude mount; `subscription` (default) strips the Anthropic API credentials from the agent environment so `claude` uses its login, `api` keeps them. `slice` and `run` probe `claude auth status` before any spend and refuse when the shell cannot honour the pin. Ledger rows carry `billing`; `report.md` labels subscription cost as notional. Manifests and ledgers from before the pin read as `api`.
- **Eval runs that hit a seat's usage limit are aborted, not scored.** The runner detects the claude and codex account-limit messages, returns the run to pending with no ledger row, stops the slice and exits 4 so the remaining runs wait for the limit to reset.
- **Agent-facing notice-path commands.** Three agent-facing commands land: `whisper handoff show <id>` prints a workflow handoff's full request, `whisper handoff reply <id> --file <path>` hands back finished work through the existing handback path (a later clipboard capture can no longer overwrite it), and `whisper turn done` records the end of a seat's turn. All three refuse with agent-facing guidance on a CLI↔broker version mismatch and never migrate the shared DB. Storage is additive and ungated (schema version stays 8): new nullable `relay_handoff` delivery columns, `broker_daemon.cli_version`, and `session_binding.turn_done_at` — no new collab-scoped table, so an installed 0.16.0 `whisper collab purge` still runs. **Downgrade note:** once this version has touched a `state.db`, an older CLI's `whisper collab recover` lost-and-found import refuses the widened `relay_handoff` rows (its 29-column guard); upgrade rather than downgrade.
- **Workflow handoffs reach mounted agents as one-line notices.** claude, codex, agy and cursor mounts now type a single-line notice instead of pasting the whole request; the agent fetches it with `whisper handoff show <id>` and hands back with `whisper handoff reply <id> --file <path>`. An idle-gated ladder recovers a missed step visibly: an unread notice gets one reminder and then falls back to paste, a finished turn with no reply gets one nudge and then falls back to `/copy` capture, and anything else escalates for operator review (`AI_WHISPER_NOTICE_STRICT=1` escalates instead of falling back; `AI_WHISPER_NOTICE_IDLE_CAP_MS`, default 900000, floor 60000, sets the extended idle cap). Mounts stamp `AI_WHISPER_COLLAB`, dashboard evidence rows show `via <delivery>/<capture>`, and `whisper collab inspect` shows `notice path: <n> fallback(s)`. ezio keeps its native path, and `AI_WHISPER_NOTICE_PATH=off` restores paste delivery for every provider (requests still carry the handback footer).

## [0.16.0] - 2026-07-24

### Added

- **Workflow history is now a permanent run ledger.** Every `collab_id`-bearing table is explicitly classified as ledger (`collab`, `workflows`, `workflow_phases`, `relay_chains`, `relay_handoff` — never deleted), runtime (removed when a collab is archived), or diagnostics (owned solely by the 30-day age sweep), with a drift guard that fails the suite the moment a new table lands unclassified. The `collab` table gains an `archived_at` lifecycle column (schema v8, contract surface in `docs/state-db-read-contract.md`); archived collabs are hidden from every live path (start, mount, status, default dashboard wall), cannot have workflows resumed (explicit read-only-history error, no state change), and never block starting fresh work in the same workspace.
- **Halted workflows now resume where they left off.** Resuming a halted workflow used to restart the active phase from round 1 with a fresh kickoff — all prior rounds' context discarded. Resume now captures a seed (halt reason as of resume time, the escalated chain's final handback, a per-round verdict digest, and the operator's `--message`) and the next kickoff prepends it, under deterministic size caps (24k budget with per-field caps and a fixed overflow order). The seeded chain gets the phase's full round budget, prior chains stay immutable, and seeds survive failed kickoff transactions. Works for every halt shape, including halts that never created a chain.
- **One-shot recovery import** (`scripts/import-recovery.ts`, dev tooling): imports workflow history recovered from a purged database's SQLite freelist, with exact width+prefix record predicates, two-edge referential closure (workflow and chain parents; orphans skipped and counted, never fabricated), three-tier count verification that aborts before any write, archived tombstone collabs for missing parents, and a daemon-safe read-only preflight that leaves a refused target byte-identical (WAL included).

### Changed

- **`whisper collab purge` archives instead of deleting.** Stale (and `--force`d protected) collabs now have only their runtime rows removed; all workflow/chain/handoff history is kept and the collab is marked archived (`status='stopped'`, `archived_at` set). All decision-point copy says archive; there is no destructive escape hatch. Already-archived collabs are skipped on later purges.
- **`whisper collab dashboard --window all` now implies the run-ledger view** (one card per workflow run, archived runs included and tagged), so "show me everything that ever ran" needs no extra flag; `--all` remains an explicit override at any window. Archived cards — compact and full variants alike, including force-archived paused/running runs — render their preserved chain status and `R<current>/<max>` round counters.
- **Dashboard inspect view: `b` returns to the wall; Esc is unbound there.** Esc is the prefix byte of every ANSI escape sequence, so stray sequences from programs sharing the tty could kick the operator back to the wall mid-inspection. Esc still cancels a pending confirm prompt.

### Fixed

- **Collabs with workflows but no relay handoffs were invisible on the dashboard wall** regardless of window — eligibility now falls back to workflow recency, not just handoff activity.
- **Operator `--message` was silently dropped when resuming a halted workflow** (the paused path delivered it; the halted path ignored it). It now lands verbatim in the seeded kickoff on every halted resume.
- **Resuming a halted execute/review phase no longer corrupts the code-review commit range.** The driver used to re-anchor `baseBeforeExecution` to the workspace HEAD at resume time, collapsing the reviewer's range to an empty diff when the prior attempt's work was already committed (the manual "base re-anchor dance" workaround). Seeded kickoffs inherit the original base — for base-establishing and base-consuming phases both — and render `{commitRange}` live as `original-base..HEAD`.

## [0.15.1] - 2026-07-18

### Fixed

- **Recurring `SQLITE_BUSY_SNAPSHOT: database is locked` crashes.** Turn handback delivery (and any other write) could crash when several processes — mounts, the daemon, relay-monitor — wrote the shared state db at the same moment: transactions began as deferred readers, and a competing commit between their first read and first write failed the lock upgrade instantly, bypassing `busy_timeout`. Every transaction now takes the write lock up front (`BEGIN IMMEDIATE`) and waits in a bounded retry queue behind other writers (each attempt capped to the remaining `maxWriteWaitMs` budget) instead of crashing on a stale WAL snapshot.
- **Ctrl+T transcript view in mounted ezio panes.** Ctrl+T now dumps the session transcript inline — the same render as `/transcript` — instead of doing nothing. With a partially typed line, the dump renders above and the line is re-echoed intact beneath, so editing continues where it left off. Stray C0 control bytes are dropped from the input line buffer instead of invisibly prefixing the next line and breaking slash-command interception (a poisoned `/transcript` used to be submitted to the engine as a real turn).
- **Subagent progress lines no longer smear the spinner row.** The mounted ezio adapter routes subagent report lines through the renderer's notify guard instead of writing raw to the pane mid-turn, so `[subagent]` progress can't land on the live spinner line. (Requires the paired `@ai-ezio/surface` notify seam, included in this release's build.)
- **Mounted `/resume` picker no longer intermittently shows an empty session list.** `--list-sessions` output is now read until stream close rather than process exit — exit could fire while stdout chunks were still in flight, and the truncated JSON read as "no sessions".

## [0.15.0] - 2026-07-13

### Added

- **`ai-whisper-workflow` dispatcher skill.** One kickoff skill now dispatches all four workflow types (SDD, bugfix, deliberation, ralph); the former per-type kickoff skills (`ai-whisper-sdd`, `-bugfix`, `-deliberation`, `-ralph`) ship as thin aliases that keep their picker names and delegate to the dispatcher. The bundle grows from 8 to 9 skills, and every skill now ships with its evaluation suite (`evals/`) as a product asset.
- **Version-guarded `whisper skill install`.** Installs no longer error on existing destinations. Each bundled skill's frontmatter `version` is compared (semver) against the installed copy per target: missing or versionless destinations install, newer bundles upgrade, equal versions report `up-to-date` with zero writes, and a newer installed copy is skipped with a pointer to `--force` (whose meaning is now explicitly "reinstall even when the installed copy is same-version or newer"). Results are reported per skill and per target instead of aborting on the first conflict.
- **Skills QA in CI.** Every bundled skill is gated by `shakespii lint` and deterministic `shakespii test` (no live model sweeps), plus a version-bump assertion: bundled skill content cannot change without increasing its `version` frontmatter. The rule is documented in AGENTS.md.

### Changed

- **Bundled skills replaced with the calibrated corpus.** All skill content now lands bit-for-bit from the M5d-calibrated source (ai-skills @ `91890bb`, all at `version: 0.1.0`); ai-whisper owns these skills going forward. Existing versionless installs upgrade in place on the next `whisper skill install`; installs already at the calibrated versions are a no-op. Note: the calibrated prose documents workflow seats as `codex`/`claude`/`ezio`/`agy` — re-adding the `cursor` mention ships as a later versioned content edit.

## [0.14.0] - 2026-07-06

### Added

- **Cursor (agent CLI) adapter — a fifth supported agent.** ai-whisper now drives the real Cursor `agent` CLI, so you can `whisper collab mount cursor` and pair it with any other agent (e.g. `claude` + `cursor`). Cursor is a replacement role like `ezio`/`agy` — any two distinct agents form the implementer+reviewer pair. Because the Cursor CLI exposes no turn-completion hook, its mounted handback is captured by reading the session transcript — treated as authoritative over the PTY scrape — gated on turn completion, with prompt-anchored selection, a transcript freshness floor (rejects a prior run's stale transcript), and capture breadcrumbs/diagnostics to keep handbacks reliable. Override the binary path with `AI_WHISPER_CURSOR_CMD`. The five kickoff skills' collab-readiness sections now document `cursor` as a mountable agent type.

### Changed

- **Duo characters are now OFF by default.** A plain `whisper collab mount` no longer summons movie-duo characters — the feature is now opt-in. Enable it by setting `AI_WHISPER_DUO=on` (also accepts `1`, `true`, `yes`) in your environment; `--no-duo` remains a per-mount kill switch and overrides an enabling env. This reverses the previous default-on behavior, and there is no positive `--duo` flag.

## [0.13.0] - 2026-07-04

### Added

- **`quick-task` workflow — the lightweight sibling of spec-driven-development**: for small, pre-scoped tasks where the human approves the approach in chat and a formal spec would be ceremony. The workflow runs a single `implement-and-review` phase — implementer builds the whole brief and commits, reviewer acceptance-reviews the live commit range against the brief, findings loop back as fix rounds (max 5). A **hard scope gate** at `whisper workflow start` refuses any brief that is not demonstrably small: the brief must carry four sections (`## Task`, `## Approved approach`, `## Scope`, `## Acceptance checks`) and declare every file it touches under `## Scope`, capped at **5 non-test files** (test files are uncounted). There is no override flag — if the gate trips, split the task or use spec-driven-development; all violations are reported at once so a malformed brief converges in one retry. The new `ai-whisper-quick-task` kickoff skill writes the brief from the approved chat discussion into the gitignored `.ai-whisper/tasks/` (creating `.ai-whisper/.gitignore` when absent), pre-checks that the task is executable right away (research or design smell → it recommends spec-driven-development or deliberation instead), and must relay gate violations verbatim — never silently shrink the scope list. Mid-flight the implementer is held to the declared scope: work materially exceeding it hands back CANNOT PROCEED and the run halts to the human. Purely declarative on the existing driver — no schema or evaluator changes.

### Changed

- **Kickoff skills now document every supported agent type**: the collab-readiness sections of all five kickoff skills (`sdd`, `ralph`, `bugfix`, `deliberation`, `quick-task`) still described the `codex`/`claude`/`ezio` trio; `agy` (Antigravity) has been a supported adapter for a while. The readiness rule now reads "exactly two of the supported agent types", `ezio` and `agy` are both documented as replacement roles, the status JSON example includes the `agy` row, and the reconnect remediation is agent-agnostic. A new sweep test derives the expected mentions from the canonical `agentTypes` list, so the next adapter (cursor is on the horizon) fails CI until every kickoff skill catches up.

## [0.12.1] - 2026-07-03

### Changed

- **Duo roles are now body/brain, assigned by mount order**: the cosmetic duo role vocabulary changes from `reviewer`/`implementer` to the metaphorical **body**/**brain** ("he got the brain, I got the body, the face, and the hair"), and the roll is no longer random within the pair — the first mounted agent always claims the duo's body character (the sidekick/doer: Watson, Igor, Sancho Panza, C-3PO, Robin, Groot, Jesse Pinkman) and the second gets the brain (Sherlock, Frankenstein, Don Quixote, R2-D2, Batman, Rocket, Walter White). This matches the natural flow where the first terminal you open does the hands-on spec work, and the metaphor can never be confused with the workflow's real implementer/reviewer role bindings. The new vocabulary flows through the summon banner (`⚡ Summoning WATSON — the body, the face, and the hair...`), the session-start persona brief, the relay-handoff persona fragment, and the `AI_WHISPER_CHARACTER_ROLE` env stamp. Assignments and rolls persisted by ≤0.12.0 are normalized on read (`reviewer`→`brain`, `implementer`→`body`) — live collabs keep working across the upgrade with no database migration.

### Fixed

- **Duo persona brief required a manual Enter on claude/codex mounts**: the session-start persona brief was injected within milliseconds of the agent PTY spawning — before the TUI started reading its tty — so the kernel coalesced the brief text and the trailing carriage-return submit beat into a single read, which claude's paste heuristic rendered as a literal newline. The brief sat unsubmitted in the composer until the operator pressed Enter. The injection now waits for the provider TUI to look ready (first output plus a quiet gap, default 500ms, capped at 10s so a silent provider can never hang the mount) before submitting; ezio's protocol-native submit path skips the wait. As a bonus, codex mounts now usually get the reliable bracketed-paste injection path, since by settle time the paste-mode detector has seen the TUI's boot output. Tunable via `AI_WHISPER_DUO_BRIEF_QUIET_MS` / `AI_WHISPER_DUO_BRIEF_MAX_WAIT_MS`.

## [0.12.0] - 2026-07-03

### Added

- **Movie-duo characters at mount**: `whisper collab mount` now summons each agent as one half of a movie duo — an ASCII character banner, a themed summoning line, and the character's iconic punchline print before the agent CLI spawns. Seven duos ship baked in (Sherlock & Watson, Frankenstein & Igor, Don Quixote & Sancho Panza, C-3PO & R2-D2, Batman & Robin, Rocket & Groot, Walter White & Jesse Pinkman); the pair is rolled per collab and persisted as per-agent claim rows in the broker, so both terminals stay consistent and a re-mount inherits a character only from a dead owner session. The persona carries into the session — an `AI_WHISPER_CHARACTER`/`AI_WHISPER_CHARACTER_ROLE` env stamp, a ≤3-line session-start brief, and a relay-handoff fragment keep the agent in character (conversational prose only; code, commits, and workflow verdicts stay untouched) — and the dashboard and relay chrome display character names like `Batman (claude)`. Duo mode is on by default; opt out per mount with `--no-duo` or permanently with `AI_WHISPER_DUO=off`. Codex's viewport-clearing TUI gets a dramatic pause plus a scrollback-push so the art survives in history, and narrow terminals fall back to a name-only banner.
- **Operator mark-done for escalated workflows**: when an escalated run's work is actually complete but the final verification was environment-blocked (e.g. the e2e suite needs credentials the collab machine lacks), the operator can verify manually and mark the workflow done — `whisper workflow complete <workflowId>` from the CLI, or the new `d` key on a halted run's dashboard card (behind the usual `(y/n)` confirm; the footer key legend reads `p/r/c/d act`). Only `halted` workflows are eligible; the broker's new `markWorkflowDone` runs its eligibility guards and the `halted → done` transition atomically in one immediate transaction and emits `workflow.done` only if the transition committed, so a raced or ineligible call throws instead of emitting a false completion event. The run keeps `halt reason: marked done by operator` as the audit trail distinguishing operator completion from natural completion, and any still-open phase runs are swept closed. No database migration.

## [0.11.0] - 2026-07-01

### Added

- **`whisper collab purge` — reclaim stale collab state across every workspace**: enumerate collabs across all known workspaces, classify each as stale (no live broker/daemon process) or active, and cascade-delete the stale ones from every collab-scoped table. Safe by default: a collab with a non-terminal (resumable) workflow is protected unless `--force`; deletion refuses to run without `--yes` (use `--dry-run` to classify and print only); and the cascade is TOCTOU-safe with a schema-drift guard that aborts rather than partially wipe if the collab-scoped table set has drifted. Scope the sweep with `--collab <id>` or `--workspace <path>` (mutually exclusive), and add `--json` for machine-readable output.
- **Accumulated "hands-off time saved" metric**: a new `whisper workflow stats` command reports the summed wall-clock elapsed of every completed (`done`/`halted`) workflow across all history — the time you were hands-off while the agents drove the work — with a per-status breakdown and a `--json` form. The collab dashboard summary bar gains a live segment showing the same figure as a coarse duration plus a whole-hour total and run count (e.g. `hands-off saved 14d 12h (or 348h) (135 wf runs)`), so the number can drive a cost-of-labor showcase. Computed on read from workflow timestamps — no persisted counter and no database migration.

## [0.10.0] - 2026-06-30

### Added

- **OpenAI (and OpenAI-compatible) evaluator provider**: point the LLM evaluator that gates every workflow at OpenAI — or any OpenAI-compatible backend (Azure OpenAI, OpenRouter, vLLM, LM Studio, …) via an optional `baseURL`. Set `provider`/`fallback` to `"openai"`; it needs an `OPENAI_API_KEY` (in `~/.ai-whisper/auth.json` or the environment) and an explicit `model` — there is no default, because with `baseURL` in play the correct model id depends entirely on the backend, so a missing model is reported at kickoff as `invalid_config` and a missing key as `missing_openai_key`. The provider requests JSON via the SDK's structured output (a non-strict `json_schema`) while the existing regex-extraction + zod validation remains the authoritative validator, so a backend that ignores `response_format` still degrades gracefully. New env knobs: `AI_WHISPER_EVALUATOR_OPENAI_MODEL`, `AI_WHISPER_EVALUATOR_OPENAI_BASE_URL`.
- **Agent-CLI evaluator provider — reuse an already-mounted CLI as the evaluator**: set `provider`/`fallback` to `"agent-cli"` to run one of your mounted agent CLIs (`claude`/`codex`/`agy`) in non-interactive mode as the evaluator, with **no separate API key** — it reuses that CLI's own auth and whatever model it is configured to use. `agent` is required (no default); each agent ships a validated `-p`/print preset (probed against the installed CLIs — `agy` v1.0.13 confirmed) plus field-by-field `executable`/`execArgs`/`promptVia` overrides. A spawn failure or non-zero exit classifies as provider-unavailable and engages the configured fallback; a missing executable on `PATH` is reported at kickoff as `agent_cli_unavailable`, and a missing agent as `invalid_config`. New env knob: `AI_WHISPER_EVALUATOR_AGENT_CLI_AGENT`. `whisper env --json` reports the new statuses, and there is no database migration. See [Evaluator configuration](docs/evaluator-configuration.md).

## [0.9.0] - 2026-06-28

### Added

- **Antigravity (`agy`) as a fourth agent — full manual-mount parity**: mount Google's Antigravity CLI alongside claude/codex/ezio with `whisper collab mount agy`. Adds the `@ai-whisper/adapter-antigravity` package (provider factory, PTY-backed live session, prompt builders, output parser, claude-style PTY submit strategy), `@@agy` relay directives with preview prefix, agy in every CLI agent choice/help string and the companion-agent messaging, bound agy/ezio roles surfaced in the operator `inspect` dashboard, an agent display-name helper that generalizes the reconnect/mount/broker text, and skill install to `~/.gemini/config/skills`. agy can now serve as a workflow implementer or reviewer.
- **agy turn-events via lifecycle hooks**: `agy` is now a first-class hook-capable turn-event provider, default-on like claude/codex. On mount, ai-whisper installs a non-destructive `ai-whisper-turn-events` group in the workspace `.agents/hooks.json` and removes it on teardown (user-authored hook groups are left intact). The `Stop` hook — gated on the mounted parent's `conversationId` with `fullyIdle: true` — drives turn-end capture exactly once per turn, ignoring subagent `Stop`s and mid-turn pauses, while the invocation/tool hooks act as a heartbeat plus a tool-in-flight bracket so long subagent runs never trip a false idle. Hook events route to the mount via a baked `--workspace-id` (agy payloads carry no cwd). `--turn-events` now lists agy among the hook-capable providers and defaults it on; `--turn-events off`/`none` reverts to pure clipboard capture. Verified against live interactive `agy` v1.0.13.

### Changed

- **Mounted ai-ezio adapter migrated to `loadSessionHosts` + `DelegatedToolRegistry`**: the mounted ai-ezio adapter resolves session hosts through the registry seam, keeping the inlined `@ai-ezio/*` layer aligned with the current harness.

## [0.8.1] - 2026-06-25

### Added

- **Dashboard `--all` run-ledger mode**: `whisper collab dashboard --all` renders one card per workflow RUN instead of one per collab (no per-collab masking), so every run on a collab is visible at once. It still respects `--window` per run; pair it with `--window all` for the complete run ledger. Snapshots, render keys, pane selection, and Inspector focus are now keyed by run (`workflowId ?? collabId`) so two runs of the same collab no longer collide on screen.
- **Paused workflows in the dashboard**: a `paused` workflow is now a first-class dashboard state — it renders with a `‖` glyph, groups under ACTIVE, stays eligible regardless of the activity `--window` (like running), and surfaces in the default Wall as well as under `--all`. Previously paused runs were silently dropped from the dashboard.
- **Dashboard summary bar**: the Wall gains a header line with live counts of every run state — `● running ‖ paused ⚠ stuck ✓ done ✖ canceled ◌ idle` — counted across the full visible scope (it respects `--all`/`--window` and spans every page, not just the page on screen), so overall fleet health reads at a glance.
- **In-dashboard workflow actions**: pause, resume, and cancel a workflow run directly from the dashboard with `p` / `r` / `c`, from both the Wall (selected card) and the Inspector (focused run), without dropping to the `whisper workflow …` CLI. Each action is behind a `(y/n)` modal confirm, validates against the run's live status first (a key that does not apply shows a hint and does nothing), and reports the result — success or the broker's error — on an auto-expiring status line.

### Fixed

- **Paused workflow diagnosed as STUCK in the Inspector**: the Inspector's liveness diagnosis lacked a `paused` short-circuit, so a paused (quiescent, resumable) run was reported as STUCK, contradicting its `‖` glyph. Paused runs are now treated as quiescent, not failed.
- **Paused latest workflow vanishing from the default Wall**: the default-mode eligibility query treated only `running` as window-independent, so a collab whose latest workflow was paused with no recent activity could drop off the Wall. Paused now joins running as window-independent.

## [0.8.0] - 2026-06-24

### Added

- **Dashboard cards — worktree/cwd line + readable artifact filename**: Wall cards now show the artifact's basename on its own line — the full, copyable filename instead of a gutted middle-ellipsis (`docs/…gn.md`) — plus a new `⌂` line with the run's abbreviated working directory (`$HOME` → `~`, a leading `/private` stripped). Worktree runs (`~/Dev/ai-14all/.worktrees/devel`) are now distinguishable from a main checkout, and runs sharing a directory are told apart by their now-readable filenames. Compact DONE/CANCELED cards drop the redundant `P4/4` token; long paths front-clip to keep the distinctive tail. The Wall allocator's `CARD_HEIGHT` budget moves in lockstep with the new card heights (`{ full: 7, compact: 5 }`) so pagination stays correct.
- **LLM evaluator readiness in `whisper env --json`**: the env report gains an `evaluator: { status, ready }` block reporting whether the evaluator that gates the workflows has credentials, resolved from config alone (`auth.json` / `config.json` / `.env` + process env) without a running daemon. External supervisors (e.g. ai-14all's Plugins panel) can use it to warn that workflows will fail before one is started. `status` is the reason (`ready` / `missing_anthropic_key` / `invalid_config` / `disabled` / `unknown`); `ready` is the boolean rollup.

### Fixed

- **Inspector Timeline duplicate-key flood on resumed workflows**: the Timeline tab keyed its phase rows on `phaseIndex`, which is not unique once an escalated phase is resumed — resume opens a fresh `phase_runs` row at the same index, so `getWorkflowPhaseRuns` returned two rows sharing a key and React emitted a flood of "Encountered two children with the same key" warnings that corrupted the tab. Rows are now keyed on the unique `phaseRunId`; both the escalated attempt and the resumed retry render correctly.

## [0.7.0] - 2026-06-22

### Added

- **deliberation**: new fourth workflow — paired Explorer/Challenger dialectic across Objectives → Approaches → Tradeoffs → Synthesis, producing a committed findings doc; adds the `deliberation-loop` evaluator key that rejects hollow approvals.

## [0.6.1] - 2026-06-21

### Fixed

- **Capture-path hang on a wedged pasteboard** — when the host slept, locked, or
  hit an auto-logoff transition, the macOS pasteboard server (`pboard`) could
  become unresponsive while the mount processes stayed alive, and the
  auto-handback clipboard capture (`pbpaste` + the NSPasteboard `changeCount`
  helper) made unbounded `execFile` calls that never returned — wedging the
  `autoHandbackInFlight` latch and hanging the workflow indefinitely with nothing
  delivered to the relay orchestrator. The capture subprocess calls are now
  bounded by an `execFile` timeout (`AI_WHISPER_CLIPBOARD_IO_TIMEOUT_MS`, default
  `8000`) plus `killSignal`; a `pbpaste` timeout surfaces as a tagged
  `CaptureIoTimeoutError` that becomes a retryable `timed_out` capture status, and
  a lease-acquire failure becomes `lease_unavailable`. Both — together with a new
  relay watchdog (`AI_WHISPER_CAPTURE_WATCHDOG_MS`, default `20000`) bounding the
  whole capture await — are routed into the existing retry ladder, releasing the
  latch and escalating to a visible empty handback at the budget floor instead of
  hanging, and never delivering a partial-PTY fallback on a timeout.

### Changed

- The host-global clipboard capture lease is reconciled with the longer capture
  windows: `DEFAULT_LEASE_TTL_MS` raised `5000` → `25000` and kept ≥ the watchdog
  (derived at the mount as `max(watchdog + 5000, DEFAULT_LEASE_TTL_MS)`);
  per-capture release is now token-scoped on `acquired_at` (a late orphan release
  can no longer clear a newer lease); and the mount-teardown release is pid-scoped
  so it frees only this mount's own lease.

## [0.6.0] - 2026-06-19

> Backfilled retroactively — `0.6.0` shipped to npm without a CHANGELOG entry
> or a `v0.6.0` git tag.

### Added

- **Mounted ezio `/resume` + `/rename`** — a `whisper collab mount ezio` pane can
  now resume a prior conversation and rename the current one. A host-owned
  `runInteractiveOverlay` renders the `/resume` picker, backed by new
  `OverlayIO` / `OverlayRunner` types in `@ai-whisper/shared` and a `resume`
  method on the ai-ezio engine facet.

### Changed

- **Windows guidance** — `whisper collab mount` / `reconnect` now fail fast with
  explicit WSL2 setup guidance instead of an opaque error on native Windows.
- Bundled ai-ezio `v0.2.0-beta.5`.
- Dependency hygiene — overrode `hono` to `4.12.26` and bumped `esbuild`, `tsx`,
  `@anthropic-ai/sdk`, and `postcss` to clear Dependabot alerts.

### Fixed

- Mounted ezio sessions are marked busy at input submit rather than on
  turn-start, closing a window where a fast follow-up could interleave.

## [0.5.9] - 2026-06-14

### Added

- **Mounted ezio slash commands** — a human typing a `/`-command in a
  `whisper collab mount ezio` pane is now handled locally instead of being sent
  to the model (which previously swallowed it and hung the pane). The ai-ezio
  adapter implements a new optional `tryConsumeLocalCommand(line)` method on
  `InteractiveSessionController`; the operator line-input hook in `live-session.ts`
  erases the echoed input and asks the adapter to consume the line before
  submitting a turn, so a command renders on a clean line with no stripe and no
  submission. Supported set: `/help`, `/new` (`/clear`), `/status`, `/skills`,
  `/copy`, `/usage`, `/transcript`, `/compact`. `/quit` and `/exit` are excluded
  (the host owns session lifecycle) and fall through to the standard
  "unknown command" message.
- The mounted `SlashController` (built from the relocated `@ai-ezio/surface`
  package) is wired with mounted capabilities: last assistant-turn content/usage
  tracking for `/copy` and `/usage`, an injectable clipboard, and a minted
  `HAX_TRANSCRIPT` path rendered inline (dump mode, no pager) for `/transcript`.

### Changed

- `AiEzioEngineSession` widened with `start({ transcriptPath })`,
  `transcriptPath`, `newConversation()`, and `status()` (type-only; the real hax
  `Session` already implements them).

### Internal

- Interception is operator-only by construction: `tryConsumeLocalCommand` is
  called from exactly one site (the operator line hook). Relayed/injected turns
  reach `writeUserInput` through `mount-session-main.ts`'s `injectedWrite` and are
  never treated as commands — guarded by `test/injected-input.test.ts`.

Requires `@ai-creed/ai-ezio` ≥ 0.2.0-beta.4 (the `@ai-ezio/surface` slash seams).

## [0.5.8] - 2026-06-13

### Added

- **External integration contracts for supervisors (`whisper env --json`, event
  socket, read contract).** Sanctioned, consumer-agnostic surfaces any external
  supervisor (e.g. ai-14all) can rely on:
  - `whisper env --json` prints exactly one parseable JSON object
    (`engineVersion`, `installPath`, `stateRoot`, `dbSchemaVersion`,
    `protocolVersion`) on stdout and exits 0 — pure-stdout, no DB or network, the
    machine-readable answer to "are you there and can we talk?".
  - A per-collab broker-daemon **event socket** at
    `<stateRoot>/sockets/events-<collabId>.sock` (protocol version `"1"`): a
    `hello` frame on connect, then one newline-delimited JSON wake-up frame per
    broker event (type-level exhaustiveness guard over every `BrokerEventMap`
    name), fanned out to any number of clients with dead-client isolation, and
    created/unlinked with the daemon lifecycle. CLI-originated workflow lifecycle
    events (`whisper workflow start/pause/resume/cancel`, which run on a
    transient runtime) reach the socket reliably via an append-only outbox the
    daemon tails — no transition is lost even when pause and resume land back to
    back.
  - A committed **`docs/state-db-read-contract.md`** documenting the versioned
    read-only surface (access rules, `PRAGMA user_version` gate, exact
    table/column subset, semantics, heartbeat-cadence guarantee, and the socket
    path/protocol), plus a CI contract test that fails if any contract
    table/column or the protocol version drifts without a doc + version bump.

- **Mounted-mode auto-compaction for ezio.** Auto-compaction is now wired into
  mounted ezio sessions through the shared harness driver, carrying cortex
  rehydration forward into the compacted summary (parity with the standalone
  CLI).

### Security

- Patched 6 critical/high Dependabot dependency advisories.

## [0.5.7] - 2026-06-12

### Added

- **Bundled `ai-whisper-plan-execution` skill.** A new bundled skill (shipped in
  the package and installed by `whisper skill install` into the Claude, Codex,
  and ezio skill directories) that structures HOW a workflow implementer
  executes an approved implementation plan: per-task subagent fan-out with
  two-stage review via `superpowers:subagent-driven-development` when the
  harness supports it (with a built-in minimal fallback protocol when it
  doesn't), a model-allocation policy (reviewer tier ≥ implementer tier,
  escalate one tier after a second failed review), an inline escape hatch for
  small or purely mechanical plans, and a mandatory execution-mode disclosure
  in the handback. Harnesses without subagent support (e.g. Codex/ezio as
  implementer) are explicitly unaffected — the skill never blocks or changes
  their handback.

- **SDD plan-execution guidance fragment.** The spec-driven-development
  workflow's plan-execution kickoff and step templates now append
  `PLAN_EXECUTION_SKILL_GUIDANCE`, pointing the implementer at the bundled
  skill while keeping the workflow handback contract authoritative. No other
  workflow phase or template picks up the fragment.

## [0.5.6] - 2026-06-11

### Added

- **Event-driven turn handback for mounted Claude and Codex (`--turn-events`).**
  An opt-in flag that detects turn completion over a local socket — a
  dependency-free turn-event shim plus per-launch provider wiring (Claude
  Stop-hook `--settings`, Codex `notify`) — instead of inferring it from idle
  timing. The relay routes the resulting handback through a relevance gate and a
  turn-fidelity shape gate, with a no-event grace-timeout fallback so a dropped
  event can never halt a workflow. Turn-event diagnostics are persisted (broker
  schema v6) with a retention sweep.

- **Mounted ezio staleness guard.** At ezio mount start, `ai-whisper` now prints a
  dim, non-blocking advisory when the bundled ezio snapshot is older than your
  installed standalone `@ai-creed/ai-ezio` (offline comparison), or when
  `ai-whisper` itself is behind the latest published version (cached ~24h, with a
  bounded 2s network check that runs detached and never blocks mount startup).
  Suppress both with `AI_WHISPER_NO_UPDATE_CHECK=1`.

- **ezio build provenance.** The published bundle now records the exact
  `@ai-creed/ai-ezio` version and git sha it was built against, so the mounted ezio
  version is introspectable at runtime (and drives the staleness guard above).

- **Dashboard Wall cards** now show each collab's start time and its repo-relative
  spec/artifact path, with agent health derived from live sessions.

## [0.5.5] - 2026-06-09

### Fixed

- **`ai-whisper` failed to start with `ERR_MODULE_NOT_FOUND:
  @modelcontextprotocol/sdk` after a clean global install (0.5.4 regression).**
  The mounted ai-ezio MCP host (inlined into the bundle from
  `@ai-ezio/mcp-host`) imports `@modelcontextprotocol/sdk`, which the CLI
  bundle externalizes but did not declare as a runtime dependency — so npm
  never installed it. Added it to the published package's `dependencies`, and
  wired the existing bundle self-containment smoke test (`npm pack` → install
  in a clean dir → `whisper --version`) into both CI and the publish workflow
  so an undeclared externalized dependency can no longer reach the registry.

## [0.5.4] - 2026-06-09

### Fixed

- **Autonomous workflows no longer halt when a mounted agent's `/copy` is slow
  to reach the clipboard.** A read-before-write race in the relay capture
  pipeline could read an empty clipboard before the target agent's `/copy`
  finished writing it, classify the empty clip as a confident "no response",
  and deliver an empty handback that escalated the review gate and halted the
  workflow. The capture layer now re-polls under the held lease while the
  pasteboard change-count has not advanced (the `/copy` is still in flight),
  and the relay retries an empty-clip confident-miss instead of burning its
  one-shot guard — kept distinct from a present-but-rejected clip, a lease
  degrade, or a capture exception, which retain their existing single-shot
  behavior.

## [0.5.3] - 2026-06-08

### Fixed

- **`npm install -g ai-whisper` now succeeds on Node 26.** Bumped
  `better-sqlite3` from `^11.8.1` to `^12.10.0`. `better-sqlite3` 11.x ships no
  prebuilt binary for Node 26, and its native source fails to compile against
  Node 26's V8 (it uses the removed `v8::Object::GetPrototype`,
  `v8::Context::GetIsolate`, and `PropertyCallbackInfo::This` APIs), so a fresh
  global install on Node 26 aborted in `node-gyp`. 12.10.0 ships a Node 26
  (ABI 147) prebuilt binary and declares support for `node: 20.x – 26.x`. No
  API changes in ai-whisper's usage; the full suite (including the SQLite
  migration / capture-lease / state.db paths) is green on Node 26.

## [0.5.2] - 2026-06-08

### Fixed

- **Relay no longer accepts a stale prior-phase clipboard as the current
  gate's handback.** At the capture gate, a `/copy` that returned clipboard
  content left over from an earlier phase could be delivered as the current
  phase's reply (observed as a code-review gate handing back the *previous*
  phase's output). The capture gate now rejects clipboard whose provenance
  does not match the in-flight phase, so a stale read degrades to a re-capture
  instead of a wrong-phase handback. Covered by a RED reproduction test.

### Changed

- **Mounted markdown renderer now lives in `@ai-ezio/surface`.** The
  dependency-light markdown→ANSI renderer that drives the ezio mounted pane was
  extracted out of `@ai-whisper/adapter-ai-ezio` into the shared
  `@ai-ezio/surface` package; the adapter now consumes it rather than carrying
  its own copy. The renderer's previously-inlined npm dependencies (`marked`,
  `marked-terminal`, `string-width`, `cli-table3`) are now externalized by the
  bundle and declared in the published package's `dependencies`, so the
  self-contained artifact keeps installing them normally on a fresh install.
  A repeatable smoke test (`npm pack` + clean install) guards bundle
  self-containment, and an e2e test asserts markdown tables still render as a
  grid in the mounted pane.

## [0.5.1] - 2026-06-06

### Fixed

- **Published artifact is now self-contained — fixes `ERR_MODULE_NOT_FOUND`
  on a fresh install.** 0.5.0 shipped broken: the esbuild bundle inlined only
  `@ai-whisper/*` workspace packages and externalized everything else,
  including the `@ai-ezio/harness` + `@ai-ezio/protocol` `file:` dependencies
  that the ezio adapter imports. Those packages are not published to npm, so a
  fresh global install threw `ERR_MODULE_NOT_FOUND` on `@ai-ezio/harness` for
  *every* command (even `--version`); dev checkouts worked only because their
  `node_modules` carried the `file:` symlinks. The bundle now also inlines the
  pure-TS `@ai-ezio` packages, leaving only the platform-specific hax *binary*
  package (`@ai-ezio/hax-<platform>`) runtime-resolved via
  `createRequire(import.meta.url)` (ESM-safe). Verified against a global
  install with no `@ai-ezio` present.

## [0.5.0] - 2026-06-06

### Added

- **`ezio` as a first-class, mountable agent type.** Alongside `codex` and
  `claude`, ai-whisper now drives `ezio` — a hax-backed, protocol-native agent
  — through a new `@ai-whisper/adapter-ai-ezio` adapter (provider +
  live session). Unlike the PTY-scraped agents, ezio handoff/handback rides the
  structured JSONL protocol: turn completion is an explicit event
  (`onTurnFinished`), so relay handbacks resolve from real turn boundaries
  rather than quiescence heuristics (PTY-style quiescence handback is
  suppressed for protocol-native sessions while auto-accept is preserved).
  Mount it with `whisper collab mount ezio`, and target it in relay directives
  as `@@ezio`.
- **REPL-parity mounted pane for ezio.** A dependency-free markdown→ANSI
  renderer drives a mounted pane that mirrors the standalone ezio REPL: a status
  banner on ready, a usage line, a hax-purple prompt, a magenta stripe echo of
  the operator's submitted input, markdown rendered at turn end, tool calls with
  diffs, and a thinking spinner.
- **Line-buffered operator input for protocol-native sessions.** Operator
  keystrokes are buffered into whole lines before submit; `Ctrl+C` cancels the
  in-flight turn (or clears the current line) and `Ctrl+D` exits the mount.
- **Workflow roles resolve from bound agents.** A shared `AgentType` (exported
  from `@ai-whisper/shared`, with a drift-prevention guard) lets ezio stand in
  for `codex` or `claude` in any workflow role, so ezio-paired SDD / ralph /
  bugfix runs work end to end.
- **`whisper skill install --target ezio`.** The skill installer accepts the
  ezio target and installs the workflow skills into the ezio engine-visible
  directory.

### Changed

- **Workflow-launcher readiness gates are ezio-aware.** The bundled
  `ai-whisper-sdd`, `ai-whisper-ralph`, and `ai-whisper-bugfix` skills now
  accept `ezio` as a valid replacement agent when checking that the required
  roles are bound before a workflow starts.

### Fixed

- **Capture learns each agent's `/copy` change-count signature instead of
  assuming `1`.** Some agents (notably `claude`) emit a multi-write `/copy`,
  which the capture path previously misread as foreign interference and
  delivered as an empty handback — halting long autonomous steps. Capture now
  learns the agent's actual change-count signature, so legitimate multi-write
  copies are accepted.

## [0.4.5] - 2026-06-04

### Added

- **Bundled `ai-whisper-code-review` skill.** A workflow-agnostic guideline for
  reviewing code written by agents: what counts as a blocking finding (with
  file/line or command evidence), how to judge committed tests, how to review
  fix rounds, and how to avoid low-value nit loops. It is installed alongside
  the other workflow skills by `whisper skill install` (into both
  `~/.claude/skills/` and `~/.codex/skills/`). Code-bearing workflow review
  handoffs — SDD `code-review`, complex-bug-fixing `fix-and-verify`, and both
  the Ralph per-item and acceptance reviews — now ask the reviewer to use this
  skill for *how* to inspect code, while the existing `WORKFLOW_REVIEW_PROTOCOL`
  stays authoritative for output shape and evaluator semantics (the guidance is
  injected before the protocol, preserving the verdict-before-`Non-blocking
  risks:` ordering that the evaluator depends on). Non-code reviews (spec, plan,
  diagnosis, post-mortem) are deliberately left unchanged.

## [0.4.4] - 2026-06-03

### Fixed

- **Long autonomous workflow steps no longer halt on a single transient
  empty capture (Mode C).** On heavy `execute`/`fix` steps, the relay's
  auto-handback fired exactly once when the agent pane went idle; if that
  single `/copy` came back empty (clipboard *and* PTY both empty — a
  transient miss), it delivered an empty handback and the orchestrator
  escalated to a permanent halt (`"No handbackText provided"`), even though
  the agent had really completed the work. The auto-handback now retries an
  empty `no_response_captured` capture across later idle ticks — bounded
  (`AI_WHISPER_AUTO_HANDBACK_MAX_ATTEMPTS`, default 3) and spaced
  (`AI_WHISPER_AUTO_HANDBACK_RETRY_MS`, default 10 s) — and only delivers an
  empty handback (the genuine-failure escalate floor) after the budget is
  exhausted. A confidently-rejected reply (`no_response_captured_confidently`,
  i.e. the agent did reply) is delivered immediately, not retried.
- **Concurrent capture overlap guard.** The 1 s idle timer could start a
  second `/copy` for the same handoff while the first capture (up to ~5 s
  with the clipboard poll and lease wait) was still in flight, risking a
  duplicate handback. A synchronous in-flight reservation now serializes
  auto-handback attempts per handoff, released on every exit.

## [0.4.3] - 2026-05-30

### Changed

- **Codex prompt injection now uses bracketed paste instead of a per-character
  drip.** The relay typed the inter-agent handoff prompt into codex one
  character at a time with a 5 ms gap (≈ `len × 5 ms` — ~30 s for a 6 KB prompt,
  the observed sluggishness). It now writes the whole payload in a single
  bracketed-paste sequence (`ESC[200~ … ESC[201~`) and submits with one `\r` on
  a separate beat. Spike- and live-verified against codex v0.135.0, including a
  10 KB multi-line payload: codex ingests it as one pasted block and submits it
  cleanly. Large prompts now inject near-instantly.

### Added

- **Resilient submit-strategy selection.** A detector watches codex's PTY output
  for the bracketed-paste mode toggle (`ESC[?2004h` / `ESC[?2004l`); the codex
  submit strategy resolves to `override ?? (enabled ? bracketed : keystream)`.
  The legacy per-character keystream is retained as the automatic fallback — if
  codex ever stops advertising bracketed paste, selection falls back with no
  code change. `AI_WHISPER_CODEX_SUBMIT_STRATEGY` (`bracketed` | `keystream` |
  `chunk`) pins the strategy manually. Embedded paste end-markers in the payload
  are sanitized so they cannot close the paste early.

## [0.4.2] - 2026-05-30

### Fixed

- **Capture lease no longer throws `database is locked` and halts the
  workflow.** Root cause of the handback-capture failures: `acquireCaptureLease`
  ran as a `DEFERRED` transaction (SELECT, then write the lease row). In WAL
  mode that read→write lock promotion fails with an *immediate* `SQLITE_BUSY`
  ("database is locked") — `busy_timeout` does **not** cover lock promotions —
  the moment any other connection commits after the read snapshot. With multiple
  mount processes sharing `state.db` that race is constant, so the auto-handback
  capture threw, the throw was swallowed into an empty handback, and the workflow
  halted with `"No handbackText provided"`. The lease now acquires with `BEGIN
  IMMEDIATE`, taking the write lock up front so there is no promotion and
  `busy_timeout` applies again. Defense in depth: the capture poll-acquire loop
  now treats a residual lock error as "not acquired" and degrades to PTY-only
  instead of letting it propagate into a swallowed empty handback. The 0.4.1
  diagnostics are what surfaced this — they are retained.
- **Reverted the TEMP 30 s lease poll-acquire window** from 0.4.1 back to the
  4 s default. It never addressed this failure (the poll loop never saw a retry
  signal — the call *threw*); the `IMMEDIATE` transaction is the actual fix.

## [0.4.1] - 2026-05-30

### Fixed

- **Auto-handback no longer halts under lease contention.** When multiple
  mount processes share the host-global clipboard-capture lease (typical
  during cross-project autonomous work), the 4 s acquire window was too
  short to outlast a competing holder — `runLeasedCapture` would degrade
  to PTY-only without ever typing `/copy`, and the orchestrator received
  an empty handback and halted with `"No handbackText provided"` even
  though the reviewer had produced a substantive response. Raises the
  poll-acquire window to 30 s (TEMP marker in `mount-session-main.ts`),
  which absorbs typical contention while remaining invisible end-to-end
  (auto-handback already waits ≥30 s grace + provider idle). Proper fix
  per the capture-reliability hardening design is per-provider capture
  strategies (Phase 2); this is the operator-unblock bridge.

### Added

- **Capture-pipeline diagnostics in the mount stderr.** The auto-handback
  path in `mounted-turn-owned-relay.ts` was silently swallowing every
  failure (lease degrade, null short-circuit, unexpected exception),
  leaving operators with no signal beyond an empty `relay_capture_diagnostics`
  row. Adds `console.warn`s at every silent exit point — entry trace
  (`auto-handback fire: target=… handoff=… turnLen=… turnConf=…`), lease
  degrade (`/copy was NOT executed; PTY fallback only`), `captureHandbackText`
  null return (`likely no session claim`), and previously-swallowed
  exceptions (full error + stack). The first three lines now appear in
  the codex/claude mount terminal so the next halt is immediately
  diagnosable.

## [0.4.0] - 2026-05-28

### Added

- **Status-first dashboard redesign.** `whisper collab dashboard` is rebuilt
  around a single colored glyph per card (`●` running, `⚠` stuck/halted, `✓`
  done, `✖` canceled, `◌` idle / manual relay) so state reads at a glance and
  the screaming `Chain active · ALIVE` text is gone. The Wall is now a grouped
  priority-fill grid with section headers and counts —
  **ACTIVE → IDLE/MANUAL → HALTED → DONE/CANCELED** — laid out in
  most-recently-kicked-off order within each group, with stuck-but-running
  workflows pinned to the front of ACTIVE so escalations stay loud. ACTIVE
  renders full 4-line cards (phase progress bar `▰▱`, per-agent health dots,
  two latest event rows); HALTED / DONE / CANCELED / IDLE collapse to compact
  2-line cards so the operator sees ~12 collabs at a time instead of ~3.
  ACTIVE is never dropped to make room for DONE — lower-priority groups only
  fill the leftover row budget — and the legend lives in the footer. The
  Inspector adopts the same visual language: status glyph in the header,
  terracotta-accented active tab, aligned/colored timeline + cost + evidence
  tables, and workflow-history rows prefixed by the same glyph map.
- **Shared `THEME` + `AGENT_COLOR` palette borrowed from ai-cortex.** A new
  `packages/cli/src/runtime/theme.ts` centralizes all dashboard colors —
  terracotta `#D97757` accent for brand / Inspector active tab,
  palette-green `#7FB069` for card selection (visually distinct from the red
  stuck / canceled border), plus `ok`/`warn`/`err`/`muted` tokens. Per-agent
  tokens render `claude` in signature terracotta and `codex` in palette teal
  `#5FB3C9`, replacing the legacy cyan/magenta in event lines. Card borders
  are now `single` style to match ai-cortex.
- **`whisper collab dashboard --window <duration>` flag.** Operator can widen
  or shrink the eligible-collab activity window from the command line without
  setting `AI_WHISPER_DASHBOARD_WINDOW_MS`. Accepts raw ms or human suffixes
  (`Ns`/`Nm`/`Nh`/`Nd`, decimals fine: `1.5h`) and the literal `all` (or
  `max` / `∞`) for unbounded — useful for inspecting historical or finished
  collabs that fell out of the default 30-minute window. Precedence: flag >
  env > default.

### Changed

- **Workflow type auto-abbreviates on narrow cards.** When a card's pane is
  below the 48-column threshold (e.g. a 2-column grid on an 80-col terminal),
  the dimmed workflow type renders as `bugfix` / `sdd` / `ralph` instead of
  the full `complex-bug-fixing` / `spec-driven-development` / `ralph-loop` to
  keep the header from truncating. Unknown types fall back to the first
  dash-segment, capped at 8 chars. Wide panes and the Inspector always show
  the full name.
- **Elapsed counter freezes on terminal cards.** A `done`/`canceled`/`halted`
  workflow's elapsed value is now computed against its `last_activity_at` end
  time instead of `now`, so the displayed duration reflects the run's actual
  length and stops ticking. Running workflows still advance normally.
- **`CollabSummary.workflowCreatedAt` is now projected.** A single additive
  nullable field on the broker's `CollabSummary` carries the bound workflow's
  `created_at`, so the Wall can sort collabs by kickoff recency. The
  eligible-collab query, finished backfill, and every other type/cast remain
  untouched.

### Fixed

- **`--window all` no longer crashes the dashboard.** `Number.MAX_SAFE_INTEGER`
  underflowed `Date.now() - sinceMs` below epoch and
  `new Date(<negative>).toISOString()` threw `RangeError: Invalid time value`.
  The eligible-collab cutoff is now clamped to ≥ 0, degenerating to
  `1970-01-01` for unbounded windows — exactly the "any collab with activity
  ever" semantic the operator asked for.

## [0.3.0] - 2026-05-28

### Added

- **Operator pause / resume for running workflows.** A healthy, running workflow
  can now be frozen in place and continued later — without the escalation
  semantics of `halt`. This closes a concrete dogfooding failure mode: when a
  glitch in an artifact (spec/plan/source) steered both agents wrong, the
  operator's only options were to let the autonomous loop keep burning rounds on
  the bad artifact or `halt` it (which pollutes the review trail as "the system
  gave up"). New commands:
  - `whisper workflow pause <id>` — freeze a running workflow.
  - `whisper workflow resume <id> [--message "<note>"]` — continue it, optionally
    telling the agents what changed.

  `paused` is a first-class workflow status that **occupies the active-workflow
  slot** (the one-workflow-per-collab invariant and its partial unique index now
  count `running` **and** `paused`), so a second workflow cannot start during a
  pause. Pause freezes **all** delivery/orchestration drivers through a single
  broker chokepoint — a shared `isWorkflowDeliverySuspended` predicate gates the
  pending-orchestration list, claim, auto-accept, and the mount-side request
  injection — so a paused workflow delivers no new turn while a future driver
  inherits the gate by construction. The in-flight turn is never killed: its
  handback is still recorded so the loop can quiesce at a clean boundary, and the
  workspace snapshot baseline is captured **at that boundary** (via
  `git stash create`, scoped to tracked files excluding `.ai-whisper/`), not at
  the pause-command instant — so an in-flight agent's final writes are never
  misattributed to the operator. On resume, the agents receive a one-time notice
  listing the files the operator changed since the workflow quiesced plus the
  optional operator note, prepended exactly once to the next outgoing request
  (whether a handoff already pending accept or the next orchestrator-created
  loop handoff), requiring them to re-read and re-evaluate before continuing.
  Mid-workflow "pause the workflow" guidance — including the Codex-CLI Ctrl+C
  caveat — rides the canonical workflow handoff prompt and the bundled kickoff
  skills. The existing `halted → running` resume path is unchanged.

## [0.2.1] - 2026-05-25

### Fixed

- **Stranded autonomous runs from duplicate active collabs.** A single workspace
  could accumulate more than one `active` collab; a workflow would then bind to
  one collab while the live mounted agents and the running daemon belonged to
  another, so its first handoff was created but never delivered or evaluated —
  the run hung forever at its first step while every operator surface
  (`status`, `inspect`, dashboard) reported "healthy". `ai-whisper` now enforces
  **one active collab per workspace** as an invariant: `mount` transparently
  re-adopts the existing active collab — including re-adopting one whose daemon
  has died, via `recover` — instead of creating a duplicate; a partial unique
  index makes the invariant impossible to violate from any code path; and a
  migration dedups any pre-existing duplicate active collabs (by survivor rules)
  before the index is created, re-run on every `applyMigrations`.
- **Clipboard capture race across concurrent collabs.** The relay captures an
  agent's handback by injecting `/copy` and reading the macOS system clipboard;
  with multiple collabs (or a human ⌘C) active on one host, a collab could read
  *another* collab's response and deliver it into the wrong workflow — worsened
  by the ≥100-char fast-path that trusts any substantial clipboard without a
  similarity check. A new **host-global capture lease** (a singleton row in the
  shared SQLite DB) now serializes every `/copy`→read window cross-process, so
  each read is provably this collab's own output. The lease reclaims stale
  holders (dead pid / TTL), releases on disconnect, and is swept on broker
  startup. `classifyCapture` and its load-bearing ≥100-char fast-path are
  unchanged — the lease removes the race that made the fast-path unsafe.

### Added

- **`changeCount` interference check** for the held capture window: snapshots
  `NSPasteboard.changeCount` before and after `/copy` (via a tiny `swiftc`-built
  native helper) to catch a human ⌘C that the lease cannot serialize. On
  interference it runs a bounded ladder — re-capture under the still-held lease
  → accept only on content similarity/identity (bypassing the ≥100-char
  fast-path) → degrade to the PTY turn text — and never blocks the turn. The
  helper degrades to a skipped check when unavailable (non-macOS or build
  failure), so capture still proceeds on the lease alone.
- `interference_detected` flag on relay capture diagnostics, recording when a
  foreign clipboard write was detected during a held capture window.

## [0.2.0] - 2026-05-25

### Added

- **`complex-bug-fixing` workflow** — a third bundled workflow alongside
  `spec-driven-development` and `ralph-loop`. A fixed three-phase pipeline for a
  reported bug whose root cause is unknown: **diagnosis → fix-and-verify →
  post-mortem**.
  - **Diagnosis** is guarded by a dedicated adversarial review protocol
    (`WORKFLOW_DIAGNOSIS_PROTOCOL`): the implementer must reproduce the bug
    themselves (a committed RED test is strongly preferred — speculation from
    reading code is not a valid reproduction), and the reviewer independently
    reproduces it and keeps the gate shut until both agree the cause is proven
    and the fix is net-safe.
  - **Fix-and-verify** turns the reproduction GREEN and verifies across the
    declared blast radius under an acceptance review that also checks
    test-coverage adequacy.
  - **Post-mortem** records confirmed cause, fix, coverage gaps, residual risks,
    and lessons learned.
  - Diagnosis and post-mortem artifacts live in a gitignored per-run dir
    (`.ai-whisper/bugfix/<workflowId>/`) and are not committed — only the fix and
    the reproduction test land in the repo.
- **`/aiw-bugfix <path>` kickoff skill** — fire-and-forget wrapper that starts
  `complex-bug-fixing` on a bug report after a collab-readiness check, mirroring
  `/aiw-sdd` and `/aiw-ralph`.
- Documentation for the new workflow in `docs/workflows.md` (at-a-glance entry,
  "choosing the workflow", and an "authoring a bug report" guide) and an updated
  bundled-workflows list in `docs/evaluator-configuration.md`.

### Changed

- Engine: added an opt-in `PhaseConfig.anchorCommitBaseOnEntry` flag so a
  review-loop phase can anchor the commit base on entry. This lets the
  fix-and-verify acceptance review resolve `{commitRange}` as `base..HEAD`,
  spanning both the phase-1 RED reproduction test commit and the phase-2 fix
  commits. The change is strictly additive — `spec-driven-development` and
  `ralph-loop` commit-range resolution is unchanged, guarded by regression
  tests.

## [0.1.4] - 2026-05-24

### Added

- `-v` / `--version` flag for the CLI, with a best-effort notice when a newer
  version is available.

### Changed

- Docs: README prerequisites, safety/permissions, and a "what happens if it
  fails" section; the two-agent non-goal codified in the concepts doc.
- Packaging: declare `engines.node >= 22` and add npm keywords.

## [0.1.3] - 2026-05-24

### Fixed

- Dashboard: clear on wall↔inspector switch (no duplicated frames), keep
  recently finished workflows visible (floor of 3), and stop rendering done
  workflows as stuck.

## [0.1.2] - 2026-05-24

### Added

- Caller-becomes-implementer role resolution and the workflows guide.

### Fixed

- Relay-handoff documentation correction.

## [0.1.1] - 2026-05-24

### Fixed

- Ship `README`, `LICENSE`, and `NOTICE` inside the published package. They live
  at the repo root but the package publishes from `packages/cli`, so npm
  previously showed no README and the tarball carried no license; a build step
  now copies them into `packages/cli`.

## [0.1.0] - 2026-05-24

### Added

- Initial public release: terminal-first relay for paired AI coding agents
  (Claude + Codex) driven by structured workflows, with npm metadata
  (description, repository, homepage).

[0.25.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.25.0
[0.21.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.21.0
[0.20.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.20.0
[0.19.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.19.0
[0.18.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.18.0
[0.17.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.17.0
[0.16.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.16.0
[0.15.1]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.15.1
[0.15.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.15.0
[0.14.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.14.0
[0.13.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.13.0
[0.12.1]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.12.1
[0.12.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.12.0
[0.11.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.11.0
[0.10.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.10.0
[0.9.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.9.0
[0.8.1]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.8.1
[0.8.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.8.0
[0.7.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.7.0
[0.6.1]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.6.1
[0.6.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.6.0
[0.5.9]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.9
[0.5.8]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.8
[0.5.7]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.7
[0.5.6]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.6
[0.5.5]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.5
[0.5.4]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.4
[0.5.3]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.3
[0.5.2]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.2
[0.5.1]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.1
[0.5.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.5.0
[0.4.5]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.4.5
[0.4.4]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.4.4
[0.4.3]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.4.3
[0.4.2]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.4.2
[0.4.1]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.4.1
[0.4.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.4.0
[0.3.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.3.0
[0.2.1]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.2.1
[0.2.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.2.0
[0.1.4]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.1.4
[0.1.3]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.1.3
[0.1.2]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.1.2
[0.1.1]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.1.1
[0.1.0]: https://github.com/ai-creed/ai-whisper/releases/tag/v0.1.0
