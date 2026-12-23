# Workflows

A workflow is a structured loop: a sequence of phases, each with its own role assignment, its own pass/fail gate, and its own round budget. It is not a long prompt — the structure is what lets autonomy run for a long time without drifting. For the model behind that, read [Concepts](concepts.md); this document is about getting good results from it.

The outcome of a run is mostly decided by two choices you make before anything starts: which workflow you pick, and what you feed it. Everything else — mounting, kickoff, watching the dashboard — is mechanics. This guide spends most of its words on those two choices.

ai-whisper ships five workflows today. All run an implementer and a reviewer that take turns — the agent you trigger the run from becomes the implementer and the other becomes the reviewer (override with `--implementer` / `--reviewer`) — and all are gated by the LLM evaluator that decides, after each handback, whether to advance, loop, or escalate.

> **See one run:** the [interactive workflow demo](https://ai-creed.github.io/ai-whisper/workflows-visual/) plays back a simulated run of each workflow — the two agent terminals, the gates, the round budgets, and every point where control returns to you. (Also viewable locally: open `docs/workflows-visual/index.html`.)

## The five workflows at a glance

**`spec-driven-development`** is a phased pipeline. It moves through spec-refining → plan-writing → plan-execution → code-review. Each phase has its own gate and loops until it is approved or it escalates, then the next phase begins. You give it a spec; it sharpens that spec into a plan and executes the plan under review. Use it when you can describe the deliverable up front.

**`quick-task`** is a single phase, `implement-and-review`: the implementer executes a task brief you've already agreed the approach for, then a reviewer runs a full acceptance review of the whole deliverable — there is no separate plan phase. Before the workflow even starts, a hard gate checks the brief's shape (four required sections, a scope list capped at 5 non-test files) and rejects anything that doesn't fit, with no override. Use it for a small, already-scoped change where writing a full spec would be overkill.

**`ralph-loop`** is a single open-ended phase. It reads a goal file as ground truth and grinds toward it chunk-by-chunk: each iteration the implementer picks the next smallest independently-verifiable chunk, delivers it, and a reviewer checks that chunk. When the implementer claims the whole goal is done, an acceptance review gates completion against the goal's criteria. Use it when the work is long-horizon or hard to fully plan in advance.

**`complex-bug-fixing`** is a fixed three-phase pipeline for a reported bug whose root cause is unknown: diagnosis → fix-and-verify → post-mortem. The implementer must **reproduce the bug themselves** (a committed failing test is strongly preferred — speculation from reading code is not a valid reproduction) and write a diagnosis (root cause + proposed fix + blast radius + residual risks); an adversarial reviewer independently reproduces it and keeps the gate shut until both agree the cause is proven and the fix is net-safe. The fix phase turns the reproduction GREEN and verifies across the blast radius under an acceptance review that also checks test-coverage adequacy; the post-mortem records what happened. The diagnosis and post-mortem are self-verification artifacts for you after the run — they live in the gitignored run dir `.ai-whisper/bugfix/<workflowId>/` and are **not** committed; only the fix and the reproduction test land in the repo. Use it when a bug is reported and a correct, verified, non-regressing fix matters.

**`deliberation`** is an open-ended dialectic. An Explorer and a Challenger propose and adversarially stress-test across Objectives → Approaches → Tradeoffs → Synthesis; a findings doc is committed in the final Synthesis phase. The output is a structured handover into brainstorming or SDD; it never auto-chains. Use it when you have a fuzzy idea, cannot yet describe "done," and want the space mapped before you commit to a spec.

Ralph keeps durable memory under `.ai-whisper/ralph/<workflowId>/`: `PROGRESS.md` (the work ledger) and `LEARNINGS.md` (generalizable lessons). On every iteration the implementer re-orients from the goal file plus these two files rather than from prior conversation, so progress survives context compaction over a long run. The implementer is instructed to commit each chunk's code changes as it delivers them; the reviewer's approval gates whether the loop advances to the next chunk, not whether the commit is made — so a chunk that draws findings may already be in history, followed by fix commits.

## Choosing the workflow

The question to ask is: **can you describe "done" before you start?**

Reach for **quick-task** when:

- it's a small, pre-scoped task and the approach is already approved — in this conversation, or carried over from an earlier one;
- there's no research, no unsettled design decision, and no schema/contract migration left to work out — just execution;
- it fits in the brief's scope cap: 5 non-test files or fewer (test files don't count). If it needs more, split it or move to spec-driven-development.

Reach for **spec-driven-development** when:

- the deliverable is specifiable up front — a feature, an endpoint, a refactor with a clear target shape;
- the work benefits from an explicit plan that a reviewer can approve before code is written;
- it fits in roughly one plan's worth of work. If it sprawls across many independent subsystems, decompose it first and run SDD on each piece.
- anything needing a spec or a plan belongs here, not in quick-task — quick-task has no plan phase and no room to redesign the approach mid-flight.

Reach for **ralph-loop** when:

- the goal is open-ended or long-horizon — a checklist to burn down, a standard to bring a codebase up to, "keep going until all of this is true";
- you cannot realistically plan every step in advance, but you can state what the finished state looks like;
- the work is naturally a series of small, independently-verifiable chunks rather than one atomic deliverable.

Reach for **complex-bug-fixing** when:

- a bug was reported, the **root cause is unknown**, and you cannot yet describe the fix — the whole point is to investigate it;
- a confidently-wrong fix would be expensive, so you want the cause **proven by an observed reproduction** and an adversarial reviewer guarding against symptom-patching before any code changes;
- a correct, verified, non-regressing fix matters more than speed. (For a bug whose fix you can already specify, use SDD instead — you do not need the diagnosis gate.)

Reach for **deliberation** when:

- you have only a fuzzy idea and cannot yet describe "done" — you want the space mapped (objectives, approaches, tradeoffs) before you commit to a spec;
- you want the legwork and the adversarial thinking done autonomously while you are unavailable, and handed back as a findings doc you can review and then take into brainstorming or SDD;
- the topic is usually grounded in a concrete project, though a no-anchor topic still runs (it degrades to web-grounded research). Its output feeds the other workflows — it never auto-chains there.

**Signs you picked wrong:**

- You wrote an SDD spec that is really an open-ended checklist of unrelated items. The plan phase will struggle to produce one coherent plan. Use ralph.
- You wrote a ralph goal that is actually a single well-defined deliverable. You are paying for chunk-by-chunk overhead and per-chunk reviews on something that wanted one plan and one review. Use SDD.
- The run escalates immediately and repeatedly. That is usually an artifact problem, not a workflow problem — see the next section.

## Authoring the artifact

This is the biggest lever you have. A precise artifact is the difference between a run that converges and one that loops until the round budget is exhausted.

### Writing a spec for spec-driven-development

The spec is a **starting point, not a contract**. SDD's first phase refines it, so you do not need to get every detail right — you need to get the *intent* and the *acceptance criteria* right.

A good spec:

- states the deliverable concretely — what exists when this is done, in terms a reviewer can check;
- spells out acceptance criteria explicitly, so the code-review phase has a target to gate against;
- names hard constraints (interfaces to honor, patterns to follow, things that must not change);
- stays scoped to one plan's worth of work.

Avoid: a wishlist of loosely related features, "make it better" without a definition of better, or implementation detail so prescriptive that the plan phase has nothing to add.

> **Weak:** "Improve the auth module. It's messy and slow."
>
> **Strong:** "Replace the per-request token decode in `auth/verify.ts` with a cached verifier. Done when: tokens are verified against a key set cached for its TTL, a cache miss refetches once, expired/invalid tokens still 401, and the existing auth tests pass unchanged. Do not change the public `verifyRequest` signature."

This is not hypothetical. ai-whisper itself was built this way — nearly every feature in this repo started as a spec run through `spec-driven-development`, and those specs are still in the tree under [`docs/superpowers/specs/`](superpowers/specs/). If you want to see what a spec that actually drove a run looks like — scope, acceptance criteria, the level of detail that converges rather than loops — read a few of them. They are battle-tested by the fact that the code they describe exists.

### Writing a brief for quick-task

Unlike the other artifacts here, the brief is not free-form prose you can get partly right — `whisper workflow start` hard-gates its shape before the workflow starts at all. Get the shape right and the gate is invisible; get it wrong and it hands back every violation at once, with no way to override it.

A brief is a markdown file with four required, non-empty sections:

- `## Task` — what + why, in a few lines;
- `## Approved approach` — the approach already agreed (in this conversation, or carried over from an earlier one) — the implementer must implement it as written, not redesign it;
- `## Scope` — every file the task touches, one path per bullet;
- `## Acceptance checks` — how the reviewer verifies the work: commands to run, expected behavior.

The gate caps `## Scope` at 5 non-test files; test files (anything under a `test/`/`tests/`/`__tests__/` path, or named `*.test.*`, `*.spec.*`, or `*_test.*`) don't count against that cap. There is no override flag and no env knob — a brief over the cap, missing a section, or with an empty section fails with every violation listed together and the remedy `Split the task or use spec-driven-development.` The fix is to shrink the task or move to a real spec, not to talk your way past the gate.

By convention briefs live at `.ai-whisper/tasks/<YYYY-MM-DD>-<slug>.md` (gitignored — the brief itself is never committed). The `ai-whisper-quick-task` kickoff skill writes one for you from the approach you've already approved in chat, so you rarely author this file by hand.

### Writing a goal for ralph-loop

The goal file is read as ground truth and **re-read on every iteration**. That single fact drives how you write it: anything you want applied to every chunk must live *inside the goal*, because the implementer re-orients from the goal each iteration rather than from prior conversation, so the goal is the thing that reliably persists across a long run.

A good goal:

- frames the finished state as a checklist of independently-verifiable items, so the loop can pick the next smallest chunk and a reviewer can check it in isolation;
- **embeds the per-chunk procedure** — test-first, lint, commit format, and especially the definition-of-done — directly in the file. There is no separate procedure artifact; the goal carries it;
- defines what "the whole goal is complete" means, so the final acceptance review has a target rather than a vibe.

Avoid: a goal that is really one atomic task (use SDD), procedure kept in your head or in chat (the implementer re-orients from the files, not the conversation, so it will not carry over), or a finish line you never wrote down (the acceptance review cannot pass what it cannot check).

> **Weak:** "Add tests to the project."
>
> **Strong:** "Bring every module under `packages/broker/src/storage/` to ≥90% line coverage.
> For each chunk: pick one untested file, write tests first, then run `pnpm test` and `pnpm lint` — both must pass before you hand back. Commit each file's tests separately as `test(storage): cover <file>`.
> The whole goal is done when `pnpm test --coverage` reports ≥90% for every file in that directory and no test is skipped."

### Writing a bug report for complex-bug-fixing

The bug report is read as the starting point for an investigation, so write it for **reproduction**, not diagnosis. The single biggest lever is how easily the implementer (and then the reviewer, independently) can make the bug happen — the faster they reproduce it, the faster the diagnosis gate converges.

A good bug report:

- describes the **symptom** concretely — what goes wrong, where, and how you know (the error, the wrong output, the crash);
- gives **reproduction steps** precise enough to follow blindly — exact inputs, commands, environment, and the smallest sequence that triggers it;
- states **expected vs actual** behavior explicitly, so "fixed" has a checkable meaning.

Do **not** include your own root-cause theory as if it were settled. The workflow exists to *prove* the cause from an observed reproduction; a confident wrong guess in the report can anchor the run on the wrong premise. If you have a hunch, mark it clearly as a hunch.

> **Weak:** "Login is broken sometimes, probably a token caching bug."
>
> **Strong:** "After ~15 minutes idle, the first request to `/api/me` returns 401 even with a valid session. Repro: log in, wait 15 min, refresh the dashboard → 401 toast; server logs show `token expired` though the session cookie is still present. Expected: the request succeeds (or transparently refreshes). Actual: 401 until a full re-login. (Hunch, unverified: the access token TTL may be shorter than the session TTL.)"

### Writing a seed for deliberation

A seed is a one-to-three sentence statement of the topic you want to deliberate — the fuzzy idea, the problem area, or the question you are trying to map. The seed is the starting point for an open-ended dialectic, so write it for **exploration**, not solution.

A good seed:

- names the topic concretely — what domain or problem are we mapping;
- is open-ended enough to leave room for objectives, approaches, and tradeoffs to emerge — do not prescribe the solution;
- optionally includes an intent-anchor (a concrete grounding like a project or a goal) and/or a non-goal (what we are *not* trying to do), to shape the dialectic without closing it.

Avoid: a seed that is really a spec (you already know the solution), a seed so vague it could mean anything (the Explorer and Challenger will struggle to converge), or a topic with no project grounding at all — deliberation still runs but degrades to web-grounded research, with weaker verification and more open questions.

> **Weak:** "How should we do auth?"
>
> **Strong:** "How should we redesign auth for the dashboard given the new mobile OAuth flow? We're not replacing the session layer, just the initial login path."

## Running a workflow

The mechanics are deliberately thin. From a workspace, mount both agents in separate terminals, then start a workflow from either session:

```bash
# terminal 1
whisper collab mount codex
# terminal 2
whisper collab mount claude

# from either session
whisper workflow start --type=spec-driven-development --spec=/abs/path/to/spec.md
whisper workflow start --type=quick-task --spec=/abs/path/to/task-brief.md
whisper workflow start --type=ralph-loop --spec=/abs/path/to/goal.md
whisper workflow start --type=complex-bug-fixing --spec=/abs/path/to/bug-report.md
whisper workflow start --type=deliberation --spec=/abs/path/to/seed.md
```

The `/aiw-sdd <path>`, `/aiw-quick-task <path>`, `/aiw-ralph <path>`, `/aiw-bugfix <path>`, and `/aiw-deliberation <path>` skills do the same thing with a readiness check first — they require the bundled skills to be installed once (`whisper skill install`; see the README quickstart). Roles follow the caller: the agent you start the run from is the implementer and the other agent reviews, so you do not normally pass `--implementer` / `--reviewer` — add them only to override. (Started outside a mounted session with no flags, the run falls back to the workflow type's default pairing and warns.) Unlike the other skills, `ai-whisper-quick-task` also writes the brief itself, from an approach approved earlier in the conversation — see the previous section.

Then watch it run:

```bash
whisper collab dashboard
```

The dashboard is the inspection surface — every handoff, every evaluator verdict, the round number, and the running cost are visible there. **Do not babysit a run from a chat session.** The broker uses idle detection to know when an agent is ready for the next handoff; an agent that keeps emitting output never reads as idle, and the handoff stalls. Kick off, then observe from the dashboard.

Runs are durable, not fire-and-forget — but how you pick a run back up depends on *what* interrupted it:

- **A halted workflow** (it escalated, or you halted it) resumes directly: `whisper workflow resume <workflowId>`.
- **An interrupted broker or session** (the daemon died, you stopped for the day, a mounted session dropped) is a recovery case, not a resume case: `whisper collab recover`, then `whisper collab reconnect <codex|claude>` for each agent, then check `whisper collab status` / the dashboard. The workflow continues from its durable state once the collab is healthy again.

To stop a run for good: `whisper workflow cancel <workflowId>` (canceled workflows cannot be resumed).

There is a third way out for an escalated run whose **work is actually complete**: sometimes a workflow halts only because the final verification was environment-blocked (an e2e suite that needs credentials or hardware the agents don't have). Verify the result yourself, then mark the run done — `whisper workflow complete <workflowId>`, or press `d` on the run's dashboard card. The run counts as done, with the operator completion recorded (`halt reason: marked done by operator`); resume/cancel semantics are untouched.

### Pausing a healthy run to fix an artifact

Sometimes a run is healthy but heading the wrong way — a glitch in the spec, plan, or source has steered both agents, and you want to step in *without* the escalation semantics of `halt`. Pause it:

```bash
whisper workflow pause <workflowId>
```

Pause freezes the whole loop at the next safe boundary: the in-flight turn is never killed — it finishes and its handback is recorded — but no new turn is delivered while paused. The workflow keeps the collab's active slot, so you cannot accidentally start a second run on top of it. Edit the artifact while the daemon keeps running in the background, then continue:

```bash
whisper workflow resume <workflowId> --message "what I changed and why"
```

On resume the agents receive a one-time notice listing the files you changed while paused (diffed against a snapshot taken at the moment the run quiesced, so your edits are never confused with the agent's own) plus your `--message`, and are told to re-read those files before continuing — so they re-evaluate instead of pressing ahead on stale context. `--message` is optional; with no operator edits and no message, resume just continues the run.

`resume` acts on both **paused** and **halted** workflows (and rejects anything else); `pause` acts only on a **running** workflow. You can also ask a mounted agent to pause for you mid-task ("pause the workflow, I need to fix X") — it knows to look up the id, run `whisper workflow pause`, and stop. (Trigger is CLI-only; on the Codex CLI, note that Ctrl+C at an idle prompt exits the session, so interrupt a *busy* agent before asking.)

When the evaluator cannot resolve a chain — the round budget is exhausted, the agent reports it is blocked, or confidence is too low — the chain **escalates**: the loop stops and ownership returns to you. Escalation is a designed exit, not a crash. For round budgets, verdict vocabulary, and the full state machine, see [Relay & handoff flows](relay-handoff-flows.md); for the evaluator credentials and model, see [Evaluator configuration](evaluator-configuration.md).

## Auto-run: building a spec in the background

`whisper auto-run` runs the spec-driven-development, quick-task, complex-bug-fixing or ralph-loop workflow unattended, in its own git worktree, with a hidden claude and codex pair, so you can keep working in your own session. Use it for a spec, task brief, bug report or goal you have already approved. It is not a different workflow; it is the same workflow run with a host process holding the terminals and watching them. Ask your Claude Code session (with the bundled `ai-whisper-auto-run` skill installed) to "run this spec in the background", or drive the commands yourself.

```bash
whisper auto-run start --spec docs/specs/cache.md --name cache --setup "pnpm install"
whisper auto-run wait cache
```

`--type` picks the workflow: `spec-driven-development` (the default), `quick-task`, `complex-bug-fixing` or `ralph-loop`. `--spec` is the input file for every type: a spec, task brief, bug report or goal. For example, `whisper auto-run start --spec docs/bugs/login.md --name login-fix --type complex-bug-fixing`. A `quick-task` brief that fails the task-brief validator is refused, with every violation printed, before anything is created.

`start` creates `.worktrees/<name>` on branch `feat/<name>` (`fix/<name>` for `complex-bug-fixing`; `--branch` sets the branch, `--base` the base ref; the worktree path is always `.worktrees/<name>`), commits the input file into the worktree if its copy there differs, and returns once the host is launched. `--setup` runs once in the worktree before the pair starts. The pair is claude implementing and codex reviewing unless you override `--implementer` and `--reviewer`.

### Reading `wait`

`wait` blocks while the run is healthy and exits with the outcome. A supervisor runs it in the background, one per run.

| Exit | Outcome | Meaning |
|---|---|---|
| 0 | `done` | The workflow completed. |
| 1 | (error) | The command failed, for example an unknown run. |
| 10 | `halted` | The workflow halted for a reason the host does not handle; the reason is printed. |
| 11 | `canceled` | The workflow was canceled or the run was stopped. |
| 12 | `pair_lost` | The host or one of the agents is gone while the workflow is unfinished. |
| 13 | `stalled` | The workflow reads as running, but neither agent has produced output and nothing has changed for 45 minutes. |
| 14 | `setup_failed` | The worktree, setup command or pair start failed before the workflow began. |

### Halts, parking and restarts

A halted run is judged against the approved input (the spec, brief, bug report or goal). If the answer is already in it, the supervisor resumes it with `whisper auto-run resume <run> --message ... --reason ...`, citing the section; this is capped (2 per run by default, `--max-judgement-resumes`). Anything else is parked with `whisper auto-run park <run> --reason ...`, and `list` shows it as `parked` until you decide. You pass your decision on with `resume --by operator --message ...`, which needs no reason and does not count against the cap. A run that lost its pair or stalled is brought back with `whisper auto-run restart <run>`; the supervisor does this at most twice per run and parks it after that. `whisper auto-run stop <run>` cancels the workflow and shuts the pair down. `stop` keeps the worktree, the branch and the run folder; `whisper auto-run remove <run> --expect-head <sha>` deletes all three once the run is `done` or `canceled`, and refuses if the worktree has uncommitted changes or the branch is not at that commit.

### Usage limits

When an agent hits a provider usage limit, the host pauses the workflow and resumes it at the reset time. The agents continue by themselves and the host types nothing, except one fixed line if the agent still shows no output 10 minutes after the resume. While it waits, `list` shows `limit_wait` and `wait` does not return. The supervisor does not resume, restart or park a run in a limit wait. The operator can end one early with `whisper auto-run resume <run> --by operator --message "…"` (for example after checking that the provider answers again); the host ends its wait as soon as it sees the workflow running, whoever resumed it. While the hold below is on, the notice ladder does not fall back to pasting the request into the limited agent. From the limit wait until the agent shows new output of its own after the resume (the host records `limit_agent_continued`), an auto-run mount does not auto-capture a handback (capture status `auto_run_limit_wait`), so the limit screen cannot be recorded as the agent's reply, even on the first idle check after the resume. The hold is released 30 minutes after the resume regardless, or by a restart, so a mount is never stuck unable to capture. An explicit `whisper handoff reply` is never held. After 24 hours of consecutive limit waits with no progress, the host halts the run with the reason `usage limit did not clear within 24 hours`, and `wait` returns `halted`; a resume restarts the phase with a fresh handoff. If the workflow was already halted when the 24 hours ran out, the earlier halt reason stays, and the timeline's `limit wait expired after 24 hours` line identifies it. If the reset time in the provider's message cannot be read, the host retries every 15 minutes.

### What you get, and what you still do

The run's history is in `<state root>/auto-runs/<run id>/`; `whisper auto-run log <run>` prints the timeline (`--path` prints its location). Auto-run merges nothing, pushes nothing and leaves the worktree and branch for you until you remove them with `whisper auto-run remove`. That command does not check whether the branch was merged, and files that git ignores in the worktree (such as `.env`) are deleted with it, so merge or keep what you need first. Read the timeline, review the diff, run the result, and decide what to merge, as in [You are the final gatekeeper](#you-are-the-final-gatekeeper).

Limits today: not for deliberation; claude and codex only; the input file must be inside the repo; the reset-time wording of real providers is only partly verified.

## You are the final gatekeeper

Autonomous means the *loop* runs without you — implement, review, iterate, converge — not that the result ships on its own. The evaluator gates each handoff and the reviewer agent checks every phase, but that raises the floor; it does not certify that the work clears your bar. The reviewer is a second model, not your QA sign-off, and the acceptance criteria the run converges on are the ones *you* wrote — a run can satisfy a thin or wrong spec perfectly.

So treat a finished workflow as a strong draft, not a shipped deliverable. Before anything merges, deploys, or releases, a human developer still reviews, verifies, and QAs the final output — reads the diff, runs the thing, judges whether it actually solves the problem. ai-whisper does the convergence work and shows you the full trail to make that judgment fast; the decision to ship stays yours. This is the same line concepts.md draws as *supervised autonomy*: escalation hands control back to you mid-run, and so does the end of every run.

## Getting better outcomes

- Pick the workflow by whether you can describe "done" up front: yes → SDD, not yet → ralph.
- Write acceptance criteria a reviewer can actually check. A run can only converge on a target it can see.
- For ralph, embed the per-chunk procedure and the definition-of-done *in the goal file* — the implementer re-orients from it each iteration, so it is the one place instructions reliably persist.
- Keep chunks small and independently verifiable. Big chunks produce big reviews and slow loops.
- Let it run. Observe from the dashboard, not from chat.
- Treat escalation as information. A run that escalates fast almost always means the artifact, not the workflow, needs another pass.
- A finished run is a draft, not a release. Review, run, and QA the deliverable yourself before you ship it — you are the final gatekeeper.
