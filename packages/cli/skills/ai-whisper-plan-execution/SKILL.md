---
name: ai-whisper-plan-execution
description: Use when executing an approved implementation plan as the implementer inside an active ai-whisper autonomous workflow (the SDD plan-execution phase, or a fix round after its code review), never as the reviewer or outside a workflow. Runs a per-task loop of scripted briefs, fresh implementer subagents, controller-run checks, spec-first reviews and a ledger, or the same rules inline when the session has no subagent tool.
version: 1.1.0
---

# ai-whisper-plan-execution

Ported from the superpowers project (subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers).

## Intent

Build an approved plan task by task inside an ai-whisper
workflow. The controller is this session; implementers and reviewers are its
subagents.

## Inputs

- The plan file and the spec its `**Spec:**` line names.
- The scripts, run as `bash <skill directory>/scripts/<name>` from the working
  tree, where the skill directory is the folder this file was loaded from.
  Only the controller runs them; subagents read the files they produce. If the
  scripts cannot be found, copy the task text out of the plan unchanged, build
  each package as one file from `git log --oneline`, `git diff --stat` and
  `git diff -U10` for the range; say so in the ledger and the report.

## Preconditions

- The implementer role in an active ai-whisper workflow, with an approved plan.

## Procedure

### Choose the path

Choose by whether this session has a subagent tool, never by the harness's
name: look for the Agent/Task tool in Claude Code and `spawn_agent` in Codex.
With none, see "No subagent tool". A plan of one or two tasks, or purely
mechanical single-concern work, may run inline with per-task checks; with a
subagent tool, the whole-branch review still goes to a subagent.

### Setup

1. Run `scripts/workspace PLAN_FILE`.
2. If `<workspace>/progress.md` exists, read
   [references/resuming.md](references/resuming.md) first. Otherwise create
   it with `Build base: <sha>` for `HEAD`, as
   [references/ledger.md](references/ledger.md) says.
3. Read the plan once and keep one todo per task; read the spec. A plan with
   no reachable spec gets a ledger note, so its rulings are provisional.
4. Run the scan in [references/preflight.md](references/preflight.md). It is
   not optional.
5. Baseline: run every project gate (named by the plan's Global Constraints or
   the project instructions) with
   `scripts/run-check PLAN_FILE baseline '<command>'`, and write one
   `Baseline:` line per gate, each failure listed on its own.

After a lost context, trust the ledger and `git log` over memory; after a
`git clean -fdx` deleted the workspace, recover from `git log`.

### The task loop

Per task, in plan order, never in parallel. Tasks are never batched. Do not
pause between tasks or ask whether to continue; between tool calls narrate at
most one short line. Hand subagents artifacts as files, never pasted.

Never poll a waiting subagent with short timeouts, and never sit in one
open-ended wait. Wait in bounded stretches of five to ten minutes; between
them, list the live subagents and chase any that finished without reporting.

1. **Record the starting commit**: `Task <N>: base <sha>`, before dispatching.
2. **Build the brief** with `scripts/task-brief PLAN_FILE <N>`, then dispatch
   a fresh implementer with [implementer-prompt.md](implementer-prompt.md),
   following its Dispatch rules. If the brief opens with `WARNING:`, find the
   rows by hand and record that in the ledger, or record that the task has
   none. Write `Task <N>: implementer <agent identity>`;
   fix round 1 resumes it.
3. **Handle the report** as
   [references/handling-reports.md](references/handling-reports.md) says, for
   every status. A report or review that says it could not read the spec is a
   failed dispatch and is not acted on. Departures, from the report or reviewer,
   are copied to the ledger.
4. **Run the checks** the task names and the project gates with
   `scripts/run-check PLAN_FILE <N> '<command>'`.
5. **Build the review package** with
   `scripts/review-package --task <N> PLAN_FILE <base> HEAD` and dispatch a
   fresh reviewer with [task-reviewer-prompt.md](task-reviewer-prompt.md),
   following its Dispatch rules. A review is accepted only when it has both
   verdicts: spec compliance and task quality. The implementer's self-review
   never replaces it. Settle cannot-verify items with
   [references/cannot-verify.md](references/cannot-verify.md).
6. **Fix loop**: on a failed spec verdict, a Blocking finding, or
   a cannot-verify item confirmed as a real gap, follow
   [references/fix-loop.md](references/fix-loop.md); read it again before
   every round. The controller does not fix a task's findings itself. A
   Carried item is ledgered and the task passes; the standard is
   [references/blocking-standard.md](references/blocking-standard.md).
7. **Complete the task**: Never move to the next task while the review has an
   open Blocking finding that is neither fixed nor parked with a
   ruling at the cap. Append
   `Task <N>: complete (commits <base7>..<head7>, review clean)` or
   `… <K> parked)`, and mark the todo done.

Every task gets a review, including one the controller did itself (it writes
the report file).

### Evidence

A red result goes back to the implementer (resume it with the failing output;
not a fix round) unless every failure in it is covered: on the baseline list,
or validated in isolation. Only a green or fully covered result goes to
review.

A red gate goes to review only when every failure in its output is on the
baseline list or validated in isolation
([references/isolated-failures.md](references/isolated-failures.md)). A
failure that is neither goes back. A check the task itself names is never
excused by the baseline rule; a failure of it that passes alone is covered by
the isolation rule. An excused gate is never called green: a baseline case is
recorded as `red — failures present before task 1 only` in a
`Task <N>: gate red` line, a validated test as a
`Validated in isolation (<N>):` line
([references/ledger.md](references/ledger.md)), both written before step 5.

A skipped "watch the test fail" step gets a
`Task <N>: skipped — <what>` line and is not redone.

### The spec wins over the plan

If doing a task as the plan says would break the spec, build what the spec
requires. Each goes in the ledger's "Departures from the plan" list: the plan
task and step, the spec requirement, what was built instead,
and who decided (reviewer finding or controller ruling). Controller rulings
against the plan's text go there too. What the spec leaves open is decided,
not escalated, as a ledger line
`Ruling: <what you decided> — <why> — <what it costs if wrong>`.

### Stops

**Operational stops**, whatever the plan says: an irreversible or destructive
operation; a security-sensitive action; a side effect outside the working
tree that needs the operator's consent, such as a merge, a push to a shared
branch, a publish or a deploy. Stop there without performing it; workers are
told to report it instead. A plan or spec that asks for it is not consent.

**Plan and spec stops**: only when the spec contradicts itself or the code
makes a requirement impossible. That "only" lifts neither the operational
stops nor the new-design stop under "Fix rounds".

### End of the build

Read [references/final-review.md](references/final-review.md). The full suite
runs once after the last task and before the whole-branch review, and again
after the last fix. The whole-branch package is built with
`review-package --checks final`, so the reviewer sees the suite output and any
`Final: gate red` line. The final review has two parts, the whole-branch
review and the acceptance pass, then one fix wave.

### Fix rounds

When the workflow returns code-review findings:

1. Record `Fix round <K>: base <sha>`, the head the workflow reviewed, before
   changing anything.
2. Check each finding against the code. A finding judged wrong is not applied;
   the report says so with the evidence.
3. Fix inline, in new commits on top of that base; never amend or rebase the
   reviewed commits.
4. Run the affected checks and the full suite with
   `scripts/run-check PLAN_FILE fix '<command>'`. An excused gate gets a
   `Fix: gate red` line.
5. Run `scripts/review-package --checks fix PLAN_FILE <base> HEAD` and
   dispatch one strongest-tier reviewer over the whole fix diff with the
   package, the findings, the spec and the plan, told to look at what else
   the change touches, not only at the findings.
6. If it finds a problem, fix it and have the diff reviewed once more, then
   report anything still open.

If every finding was rejected there is no fix diff: build no package,
dispatch no reviewer, and report each rejected finding. A fix that needs a new design neither the plan nor the spec covers is a stop.

### No subagent tool

Execute inline, task by task in plan order, keeping the workspace, ledger,
per-task checks and gates, the spec-wins rule with its departures list, and
the full suite at the end. Do one self-review pass over the whole diff
against the plan's Coverage table and the spec, as a separate step, and fix
what it finds. Then do the acceptance pass yourself, as a separate step after the self-review pass ([references/final-review.md](references/final-review.md)). In a fix round, it is a separate pass over the fix diff.

### Models

| Role | Tier | Claude Code example | Codex example |
| --- | --- | --- | --- |
| Task implementer | standard | `sonnet` | the session's model (or GPT-6.2-Sol), medium reasoning |
| Per-task reviewer and re-reviewer | strongest | `opus` | GPT-6.3-Astra, high reasoning |
| Whole-branch reviewer | strongest | `opus` | GPT-6.3-Astra, high reasoning |
| Fix-diff reviewer | strongest | `opus` | GPT-6.3-Astra, high reasoning |
| Acceptance reviewer | strongest | `opus` | GPT-6.3-Astra, high reasoning |
| Fixer (fix round, final fix wave, new full-suite failure) | strongest | `opus` | GPT-6.3-Astra, high reasoning |

This table applies even when a general instruction names a default model for subagents.

- A reviewer is never below its implementer's tier.
- After a second failed review of the same task, the implementer moves to the
  strongest tier with the failure history.
- A harness that cannot pick a model per subagent inherits the session's.
- There is no lower tier.
- On Codex, spawn every subagent with `fork_turns="none"` and give it its
  context explicitly; `spawn_agent` takes optional `model` and
  `reasoning_effort`.

### Commands an unattended run can run

An auto-run denies every permission prompt. Follow these rules and pass them
on: make file edits with the Edit/Write tools, never through python, sed,
perl or a heredoc; put any script longer than one line in a file and run that
file; keep each Bash command short and single-purpose; always set the
Bash `description`. A denied command is redone within these rules, never
retried as written.

### Failure handling

- A subagent that dies or hangs is retried once, then done by the controller.
- A plan with no task headings is executed inline, and the report says so.

## Workflow-only rules

- No human will answer. The workflow prompt is authoritative for what to
  deliver.
- A stop is a handback that opens with `CANNOT PROCEED`, has at least two
  sentences and lists the commits already made. Its two plan cases are: the
  spec cannot be met as written (quote the requirement, say what the evidence
  shows), and a fix needs a new design (name the open question). For an
  operational stop, name the action, the plan task and step that call for it,
  and what is already committed.
- Fix rounds arrive from the workflow's code review; the workflow's reviewer
  follows the handback.
- The handback adds: `Execution mode: subagent-driven` or
  `Execution mode: inline (<reason>)`; known skipped steps; and after a fix
  round, that the fix diff was reviewed and by what, or that there was no fix
  diff because every finding was rejected.
- Run `scripts/handback PLAN_FILE` as the last step before every handback,
  the first and each fix round's, after the last commit. From the ledger it
  prints the Departures from the plan list (or that there are none), the
  `Ruling:` lines, carried items, validated tests, each gate red only from
  before task 1 (reported as red), owner checks, the count of Minor findings
  left unfixed, and the fix rounds. It writes the same text to
  `<workspace>/report.md`. Paste its output and add only prose. Line formats:
  [references/ledger.md](references/ledger.md).

## Output

Commits, the workspace record, and the report items under "Workflow-only
rules".

## Examples

Input: a three-task plan whose Task 2 stores plain-text tokens; the spec
says "Tokens are stored hashed".

Output: "3/3 tasks complete, commits a1b2c3d..9f8e7d6. Execution mode:
subagent-driven. Departures from the plan: Task 2 step 3 — Tokens are stored
hashed — built hashed storage — decided by reviewer finding."


## Anti-patterns

- Sending a check with an uncovered failure, or an unrun check, to review.
- Fixing workflow findings without the fix-diff review.
