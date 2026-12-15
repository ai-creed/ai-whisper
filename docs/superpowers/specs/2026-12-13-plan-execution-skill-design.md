# Plan-execution skill rewrite — design

Status: approved 2026-12-13; revised 2026-12-15 after the spec review (decisions 23–27)

Workstream 4 of the superpowers replacement roadmap
(`~/.ai-pref-nsync/local-docs/ai-ecosystem/plans/2026-12-11-superpowers-replacement-roadmap.md`).

## Goal and why

Rewrite the bundled skill `ai-whisper-plan-execution` so that it carries its own execution loop and no longer needs the superpowers plugin.

The hard goal, set by the user: **better builds — fewer bugs, and no drift from the written plan**, assuming the plan does its job. Independence from the plugin is a requirement, not the aim.

Today the skill (v0.2.1) is a wrapper. Its main path must invoke `superpowers:subagent-driven-development`; its own fallback loop is three lines; it sends any harness it believes has no subagents to plain inline execution; and it states that Codex has no subagents, which is no longer true.

### Evidence

An audit of the ten most recent SDD runs (9–10 Dec 2026, five projects, Claude Code as builder in all ten, 418 execution subagent logs) is at `~/.ai-pref-nsync/local-docs/ai-whisper/misc/2026-12-13-plan-execution-audit.md`, with one report per run beside it. Its results drive this design.

The plugin's loop did real work: per-task reviews raised about 95 Important and 2 Critical findings, nearly all fixed and re-reviewed. The loop is therefore the baseline.

The workflow's own code review still raised 35 findings on those builds:

| Where the finding came from | Count |
| --- | --- |
| Code written in fix rounds after the workflow's code review | 14 |
| The plan's own text | 11 |
| Builder bug or drift in first-pass task code | 4 |
| Controller decisions that departed from the plan | 3 |
| Code written in fix waves inside execution | 3 |

Of the 21 findings about the build as first handed over, 8 had been noticed during execution and not acted on, 12 were never raised, and 1 was in tasks that got no review.

The patterns behind them, numbered as this spec refers to them:

1. **Seen but dropped.** A reviewer or builder noticed the problem, rated it Minor or "the plan mandates this", and the controller moved on. Reviewers had the task brief, not the spec.
2. **The controller overrules the plan** in its own rulings, without anyone seeing it.
3. **Fix code gets less review** than first-pass code. Every workflow fix round in the sample was done by the controller alone.
4. **Evidence taken on trust.** Reviewers did not re-run tests; one "integration test passes" was a test on a global mock.
5. **Skipped steps.** Test-first, format, typecheck and full-suite gates were skipped per task, usually admitted by the builder and only sometimes re-run.
6. **Project rules missed.** Rules from the project's instruction file that neither the plan nor a reviewer carried.
7. **The whole-branch review found real cross-task defects** in 8 of 10 runs.

## Non-goals

- A session mode. The skill stays workflow-only (decision 10).
- Changing the plan format or the plan-writing skill.
- The fix prompts of workflows other than SDD (quick-task, ralph, complex-bug-fixing). Workstream 5 owns those.
- Copying the workspace's record into an auto-run's run directory. It is recorded as a roadmap follow-up.
- Measuring a Codex builder. No audited run had one.
- Removing the other `superpowers:` references in ai-whisper (workstream 7), or uninstalling the plugin.

## Design

### The skill

- Location and name are unchanged: `packages/cli/skills/ai-whisper-plan-execution/`.
- It is for the implementer role inside an ai-whisper workflow. Rules that exist only because a workflow is running (no human will answer, the handback contract, CANNOT PROCEED, the reviewer that follows) are kept together in one section of `SKILL.md`, so a session mode can be added later without rewriting the loop.
- No file in the skill names a `superpowers:` skill, `ai-cortex`, or a `local-docs` path.

### What comes from the plugin, and how

Source: `superpowers:subagent-driven-development` v7.0.2, MIT licence, © 2025 Jesse Vincent. On this machine: `~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2/skills/subagent-driven-development/`.

| Plugin file | Treatment |
| --- | --- |
| `SKILL.md` (about 2,900 words) | Rewritten in our own words to fit the 2,000-word lint budget. Every mechanism it describes is kept unless this spec says otherwise. |
| `implementer-prompt.md`, `task-reviewer-prompt.md`, `re-review-prompt.md` | Ported nearly as they are, then edited only where this spec requires. |
| `references/preflight.md`, `handling-reports.md`, `fix-loop.md`, `final-review.md`, `resuming.md`, `cannot-verify.md` | Ported nearly as they are, then edited only where this spec requires. |
| `references/batching.md` | Not ported. The per-task loop wins (decision 24). |
| `scripts/sdd-workspace`, `sdd-repo`, `task-brief`, `review-package` | Ported, renamed where the name says `sdd`, and extended as described under "Briefs and review packages". |

The skill carries the plugin's licence notice in a `LICENSE-superpowers` file (or equivalent) and one line in `SKILL.md` or the ported files saying where they came from.

Things in the plugin that are replaced, because a workflow is running:

- "Escalate to the human" and "stop and ask" → hand back that you CANNOT PROCEED, with the reason. The workflow's escalation path does the rest. Which of the plugin's four stop conditions still apply, and how, is set out under "Stops".
- Batching of small same-shape tasks into one dispatch and one review → not used. Every task goes through the per-task loop on its own (decision 24).
- `superpowers:finishing-a-development-branch` → not used. The workflow handback replaces it; merging is the operator's decision.
- `superpowers:using-git-worktrees` and "never start on main without consent" → not used. The mounted workspace and branch are the operator's choice.
- "Delete this plan's workspace when the final review is clean" → the workspace is kept (my call), because it is the record a later copy step and any audit will want. It is git-ignored.
- The plugin's inline counterpart, `superpowers:executing-plans`, is replaced by this skill's no-subagent path.

### The loop (baseline)

For a builder that has a subagent tool:

1. **Setup.** Create or find the plan's workspace. If a ledger exists there, resume from it. Read the plan and the spec it names. Run the pre-flight review of the plan. Run the project gates once and save the output as the baseline (see R2).
2. **Per task, in plan order, never in parallel:**
   1. Record the task's starting commit in the ledger.
   2. Build the task brief with the script. Dispatch a fresh implementer subagent with the brief's path and scene-setting context.
   3. Handle the implementer's report (questions, blocked, done with concerns, done).
   4. Run the task's checks and the project's gates (see "Evidence").
   5. Build the review package with the script. Dispatch a fresh reviewer subagent.
   6. If the review does not approve: fix loop (resume the implementer with the findings), then a re-review of the fix. Repeat within the plugin's existing cap.
   7. Append the task's completion to the ledger.
3. **End.** Run the full suite once. Dispatch the whole-branch reviewer. Fix what it finds, with a scoped re-review of those fixes.
4. **Hand back** per the workflow prompt.

The existing escape stays: a plan of one or two tasks, or purely mechanical single-concern work, may be executed inline with per-task checks. The handback names the mode.

Every task gets a per-task review, including any task the controller does itself (my call; the audit's one unreviewed pair of tasks produced a finding).

Tasks are never batched. The plugin sends several small same-shape tasks to one subagent and reviews their diff as one unit; this skill does not, however small or alike the tasks are. Each task has its own starting commit, brief, implementer, checks, review package, review decision and ledger entry. Reason: the scripts, the evidence and the ledger are all keyed by task, and lower cost is not a goal of this rewrite (decision 1).

### Stops

The plugin stops for four things. Two kinds of stop remain here, and they are independent of each other. Each ends in a CANNOT PROCEED handback.

**Operational stops**, kept from the plugin whatever the plan or the spec says:

- an irreversible or destructive operation;
- a security-sensitive action;
- a side effect outside the working tree that needs the operator's consent: a merge, a push to a shared branch, a publish, a deploy.

The builder does not perform the action, even when a feasible plan and spec call for it and everything else is green. It hands back CANNOT PROCEED at the step that needs the action, naming the action, the plan task and step, and what is already committed. A plan or spec that asks for such an action is not consent to it.

**Plan and spec stops**, governed by R1: the spec cannot be met as written. The plugin's fourth condition, "a plan so broken that every path forward is a guess", is folded into this one. Where the spec settles the question, the builder builds to the spec and records the departure. Where the spec does not settle it either, the builder decides and records the decision. It stops only when the spec contradicts itself or the code makes a requirement impossible.

### Refinements

Each is tied to an audit pattern.

**R1. The spec wins over the plan** (patterns 1 and 2; decision 4).

- The brief and the review package carry the spec's text for the requirements their task covers (see below). The reviewer judges the work against the spec, then against the plan.
- A finding that the work, done as the plan says, breaks the spec is always blocking. It may never be rated Minor, and "the plan mandates this" is not a reason to pass it.
- The builder then builds what the spec requires and records the departure.
- The controller's own rulings against the plan's text are recorded in the same place (my call).
- The ledger keeps a running "Departures from the plan" list. The handback includes it, one entry per departure: the plan task and line, the spec requirement, what was built instead, and who decided (reviewer finding or controller ruling). If there are none, the handback says so in one line.
- When the plan and the spec disagree, or the plan is unclear, the controller hands back CANNOT PROCEED only when the spec itself cannot be met as written: the spec contradicts itself, or the code makes a requirement impossible. This is the same rule the plan writer has. Something the spec leaves open is decided and recorded, not escalated.
- That "only" covers disagreements between plan and spec. It does not lift the operational stops under "Stops", and it does not lift the stop for a fix that needs a new design (R3).

**R2. Evidence is run by the controller and judged by the reviewer** (patterns 4 and 5; decision 6).

- After each implementer reports done, the controller itself runs the verification commands the task names, plus the project gates the plan's Global Constraints or the project's instruction file name (for example format and typecheck). It saves the output to the workspace. A red result goes back to the implementer; only green goes to review, with the one exception below.
- **Failures that were there before.** At setup, before task 1, the controller runs every project gate once and saves the output as the baseline. A gate that is red in the baseline is listed in the ledger with the failures it shows, one by one (test names, or file and error for a type or lint check). After a task, a red gate is excused only when every failure in its output is on that list. Any failure not on the list goes back to the implementer for repair, and so does any failure the controller cannot match to the list, including the case where the baseline output does not name its failures one by one. A check the task itself names is never excused: it must pass.
- An excused gate is never called green. The ledger, the review package and the handback record it as `red — failures present before task 1 only`, with the command and the list of failures. The same rule applies to both full-suite runs.
- The controller runs the full suite once, after the last task and before the whole-branch review, and again after the last fix before handing back.
- The review package includes that output. The reviewer must state, for each test the task added or changed, what wrong implementation would make it fail. Where the plan's coverage table has a row for the test, the reviewer checks the test against that row's "Rejects" entry. A test that cannot fail for the named wrong implementation is a blocking finding.
- When an implementer reports that it skipped watching a new test fail, the controller notes it in the ledger and the handback and does not redo it (my call).

**R3. Fix rounds after the workflow's code review** (pattern 3; decision 5).

- When the workflow returns code-review findings, the controller checks each finding against the code, fixes inline, runs the affected checks and the full suite, then dispatches one reviewer subagent over the whole fix diff before handing back.
- That reviewer's brief tells it to look at what else the change touches, not only at the finding (my call), and gives it the findings, the spec and the plan.
- If a fix needs a new design that neither the plan nor the spec covers, the controller hands back that it CANNOT PROCEED and says what design question is open (my call).
- With no subagent tool, the controller does the same review itself as a separate pass over the diff.

**R4. The whole-branch review stays** (pattern 7; decision 3), as in the plugin, before the first handback. It is given the deferred Minor findings and the coverage rows that name no task.

**R5. Project rules reach the subagents** (pattern 6). Covered by putting the plan's Global Constraints in every brief and review package.

### Briefs and review packages

The scripts stay because they copy text exactly; a controller doing this by hand paraphrases and truncates. Their existing guards stay (malformed plan, unclosed code fence, empty or wrong-branch commit range).

**Task brief** — today: the task's own text, character for character. Added:

- the plan header's Global Constraints section, whole;
- every row of the plan's Coverage table whose Task column names this task, with the table's header row;
- every entry under Plan decisions that names this task; if the script cannot tell which entries apply, it includes the whole section;
- the spec's path, and the text of the spec requirements those coverage rows point to, where the script can locate them; otherwise the spec path and the requirement labels, with a line saying the text was not extracted.

**Review package** — today: commit list, files changed, and the diff with ten lines of context from the task's recorded starting commit. Added:

- the same coverage rows, Plan decisions and spec references as the brief;
- the saved output of the checks the controller ran for the task;
- the implementer's final report, whole, including anything it says it skipped or changed.

For a plan without a Coverage table or a Plan decisions section (the old format), each script leaves out only what it would have taken from the missing sections (coverage rows, Plan decisions, spec references) and adds one line at the top of the file saying which sections were not found. Everything that does not come from those sections is still there: Global Constraints in the brief when the plan has them, and in every task's review package the saved check output and the implementer's report.

The check output and the report do not depend on the plan's format. When the review-package script is given a task number, it refuses with a non-zero exit if that task's check log or report file is missing, rather than writing a package without them. For a task the controller did itself, the controller writes the report. Without a task number (the whole-branch review and the fix-diff review) the script writes the commit list, the files changed and the diff.

The scripts are bash, run by absolute path from the working tree, and must behave the same under Claude Code and Codex. They must run in an unattended auto-run without raising a permission prompt, under the skill's existing rules for commands (short, single-purpose, with a description).

### Workspace

- Location: `<repo-root>/.ai-whisper/plan-execution/<plan-basename>/`, in the working tree being built in.
- The script that creates it also makes it git-ignored without touching the project's own `.gitignore` (the plugin does this with an ignore file inside its own folder; do the same).
- It holds the ledger (`progress.md`), briefs, reports, review packages, findings and check output.
- The ledger's first line names the plan file. A ledger for another plan is never read or written.
- Resuming after a halt or a lost context follows the ported `resuming.md`: trust the ledger and `git log`.

### No subagent tool

The path is chosen by whether the session has a subagent tool, never by the harness's name. The skill names the tools to look for: the Agent/Task tool in Claude Code, `spawn_agent` in Codex.

With none, the builder executes inline, task by task in plan order, and applies every rule above that does not need a subagent: the workspace and ledger, the checks and gates per task (R2), the spec winning over the plan and the departures list (R1), the full suite at the end. Before handing back it does one self-review pass over the whole diff against the plan's coverage table and the spec, as a separate step, and fixes what it finds. The handback's mode line says inline and why.

### Models

One table. Tiers are the rule; names are examples the skill labels as examples.

| Role | Tier | Claude Code example | Codex example |
| --- | --- | --- | --- |
| Task implementer | standard | `sonnet` | the session's model (or GPT-6.2-Sol), medium reasoning |
| Per-task reviewer and re-reviewer | strongest | `opus` | GPT-6.3-Astra, high reasoning |
| Whole-branch reviewer | strongest | `opus` | GPT-6.3-Astra, high reasoning |
| Fix-diff reviewer | strongest | `opus` | GPT-6.3-Astra, high reasoning |

- A reviewer is never below its implementer's tier.
- After a second failed review of the same task, the implementer moves to the strongest tier and is given the failure history.
- Where a harness cannot choose a model per subagent, the subagent inherits the session's model.
- There is no lower tier; the haiku rows of the current table are dropped (my call).
- On Codex, every subagent is spawned with `fork_turns="none"` and given its context explicitly, so that a reviewer has not read the builder's reasoning (my call). The Codex `spawn_agent` tool takes optional `model` and `reasoning_effort` arguments.
- The plugin's own model guidance is not carried over, so one rule remains.

### Handback

The workflow prompt stays authoritative. The handback adds:

- one line naming the execution mode: `subagent-driven`, or `inline (<reason>)`;
- the "Departures from the plan" list, or one line saying there are none;
- skipped steps the controller knows of, and Minor findings left unfixed;
- each gate that ended red with only failures present before task 1: the command and those failures. It is reported as red, not as passing;
- after a fix round: that the fix diff was reviewed, and by what.

### Wiring in the workflow registry

`packages/broker/src/runtime/workflow-registry.ts`:

- `PLAN_EXECUTION_SKILL_GUIDANCE` is reworded: it no longer says "where your harness supports it", and it tells the builder to list departures from the plan in the handback.
- The SDD code-review phase's `fix` template gets a pointer to the skill for how to handle the findings (check each, fix, have the fix diff reviewed, CANNOT PROCEED when a fix needs a new design). The pointer goes after the task statement, as the other skill pointers do, and the template keeps its existing no-human and minimum-length wording. The task statement also names the files the fix round works from, right after its parenthesis on new commits: "The plan is {planPath}; the spec is {specPath}." A fix-round session needs the plan path to find its workspace and run the scripts.
- The SDD code-review phase sets `renderFixTemplateOnFindings`, so a findings round sends this template with the reviewer findings appended instead of the generic findings wrapper. SDD's other phases keep the generic wrapper.
- The other workflows' fix templates are not changed.

### Details settled by the builder check

A fresh reader checked this spec as its builder on 2026-12-13. None of its questions needed the user. These are my calls.

- **Terms.** "Controller" means the builder's own session, the one the workflow handed the plan to. "Implementer" and "reviewer" are its subagents.
- **Finding the scripts.** `SKILL.md` tells the controller to run `bash <skill directory>/scripts/<name>`, where the skill directory is the folder its `SKILL.md` was loaded from, and to pass that absolute path to no one else: the controller runs the scripts, subagents only read the files they produce. If the controller cannot find the scripts, it copies the task text out of the plan itself, unchanged, and says so in the ledger and the handback.
- **Matching a task.** A coverage row or a Plan decisions entry names a task when it contains that task's ID as a whole token, compared the way the brief script already compares IDs (`Task 3` does not match `Task 30` or `Task 3b`; `Tasks 2-3` and `Task 3, Task 5` both match 3). A row with no task ID is left out of briefs and appears only in the whole-branch review.
- **Spec text.** A "requirement label" is the coverage row's Requirement cell, as written. The script tries to find the spec text from it (a quoted phrase, or a cited heading) and includes the surrounding section when it can. Whether or not it can, the implementer and reviewer prompts tell the subagent to open the spec file at the given path and read the parts its rows cite. A subagent that cannot read the spec says so in its report, and the controller treats that as a failed dispatch.
- **File names in the workspace** are fixed by the scripts: `task-<N>-brief.md`, `task-<N>-report.md`, `task-<N>-checks.log`, and the review package named by commit range as today. The review-package script takes the task number and picks up the report and the check log by those names, for old-format plans too.
- **Saving check output.** A fifth small script runs one command and writes its output and exit code to the task's check log. A long log is kept whole in the workspace; the review package carries its last 200 lines and the path to the rest.
- **Which gates.** Only commands that the task, the plan's Global Constraints or the project's instruction file name explicitly. The baseline run at setup covers the project gates; its output is saved as `baseline-checks.log`. Being red at the starting commit does not excuse a command as a whole: only the individual failures listed from the baseline are excused, as R2 says, and a new failure in the same command blocks the task.
- **Ledger.** The plugin's ledger line formats and its plan-path marker (which keeps two plans with the same file name apart) are kept. A "Departures from the plan" section is added.
- **Who records a departure.** The implementer's report has a Departures section; the controller copies it to the ledger. A departure's "plan line" is the task and step number. A departure the reviewer finds that the implementer did not report is recorded as found by the reviewer.
- **CANNOT PROCEED.** The handback opens with those words, quotes the requirement, says what the evidence shows, and is at least two sentences, as in the plan-writing skill. Commits from earlier tasks are left in place and listed. If the pre-flight review already shows the spec cannot be met, the controller hands back before task 1. Whether the run halts is the workflow evaluator's judgement, as for every other CANNOT PROCEED.
- **Pre-flight.** Kept as ported, and not optional: the scan runs before task 1 and its table goes in the ledger. Its rulings follow R1: one that goes against the plan's text is a departure.
- **Fix-loop cap and escalation.** The plugin's cap of five fix rounds per task stays. The move to the strongest tier happens after the second failed review of a task, as the current skill already says, which is earlier than the plugin's fourth round.
- **Minor findings.** Deferred Minor findings go to the whole-branch reviewer, as in the plugin. Any still unfixed at the handback are listed there in one line each.
- **Inline execution.** The rule that every task gets a per-task review applies when subagents are in use, with no batching exception. With no subagent tool there is one self-review pass at the end, over the whole diff. A plan of one or two tasks executed inline by a controller that does have subagents gets the per-task checks and the whole-branch review by a subagent.
- **Fix rounds.** The controller knows it is in one because the fix prompt points at the skill's fix-round section. "The whole fix diff" runs from the commit the workflow reviewed to the new head. If the fix-diff reviewer finds a problem, the controller fixes it and has the diff reviewed once more; after that second review it hands back and lists anything still open. A finding the controller judges wrong after checking the code is not applied; the handback says so with the evidence.
- **Old evals.** The current `evals/` content is replaced.
- **README copies.** `README.md` and `packages/cli/README.md`, which are identical.
- **Lint budget.** The 2,000-word limit applies to `SKILL.md` only; a reference file over about 100 lines needs a Contents list.

### Version and docs

- The skill's version moves to 1.0.0 (my call: the main path and its files are new).
- Tests that pin the skill's version and wording are updated: `test/plan-execution-skill.test.ts`, `test/wf-plan-execution-guidance.test.ts`, `test/skill-version.test.ts` and any other that fails.
- `AGENTS.md` line 34, the README's bundled-skill sentence and the changelog are updated where they describe the skill's behaviour.
- The roadmap's workstream 4 status and decision list are updated, including the reversal of "the plugin's final whole-branch review is dropped" and the follow-up to copy the workspace record into the run directory.

## Decision log

| # | Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | What the rewrite is for | Independence from the plugin only; also lower cost; better builds | Better builds: fewer bugs, no drift from the plan | The user's stated hard goal |
| 2 | Baseline | Design a new loop; copy the existing loop and refine it | Copy the existing loop, refine with audit findings | The user: "The loop serves the baseline mechanism, we will add refinement" |
| 3 | Whole-branch review before handback | Keep as today; drop it (roadmap, 2026-12-11); keep and narrow its job | Keep as today | It found real cross-task defects in 8 of 10 runs. Reverses the roadmap's earlier decision |
| 4 | A task done as the plan says would break the spec | Reviewers get the spec and such findings block; stop the run; build to the spec and record it | Build to the spec and record every departure in the handback; stop only when the spec cannot be met | Matches the plan-writing rule; makes silent overrules visible |
| 5 | Fix rounds after the workflow's code review | Same loop as tasks; controller fixes and one reviewer checks the fix diff; leave to workstream 5 | Controller fixes, one reviewer checks the whole fix diff | Cheapest change that reviews fix code, the source of 14 of 35 findings |
| 6 | Who confirms a task's checks ran and passed | Controller runs them; reviewer runs them; controller runs them and reviewer judges each test | Controller runs, reviewer says what would make each test fail | Covers both the gate not run and the test that proves nothing |
| 7 | A builder with no subagent tool | Apply every rule that needs no subagent, plus a self-review pass; leave inline as today; refuse to run | Apply the rules, plus a self-review pass | The rules are about what the builder does. Path chosen by tools present, not harness name, after the user pointed out that Codex has subagents |
| 8 | Model assignment | Tiers, not names; Claude aliases only; no table | Tiers, with example names for Claude and Codex; Codex reviewers on the best model at high reasoning | The user: combine tiers with example aliases; Codex is mostly a reviewer for them |
| 9 | How the plugin's loop is brought over | Port all 15 files; rewrite everything in our words; port prompts and references, rewrite the main file | Port prompts and references, rewrite the main file. The scripts stay and are extended | The prompts did the catching in the audit; the main file cannot fit the lint budget. The user required brief and review-package quality to go up, which rules out hand-built briefs |
| 10 | What the briefs and review packages add | — (one viable answer once scripts stay) | Global Constraints, coverage rows, Plan decisions, spec references; plus check output and implementer report in the review package | My proposal, confirmed by the user |
| 11 | Where the workspace lives | In the working tree; under the run directory; working tree now and a copy to the run directory later | Working tree at `.ai-whisper/plan-execution/<plan>/`; the copy is a roadmap follow-up | Writing outside the working tree risks permission denials in unattended runs; foreground workflows have no run directory |
| 12 | Who the skill is for | Workflow-only; general with two modes; workflow-only but laid out for a later session mode | Workflow-only now, laid out for later | The rewrite is already large and all evidence is from workflow runs |
| 13 | Controller rulings against the plan go in the departures list | — | Yes | My call |
| 14 | A fix that needs a new design | — | CANNOT PROCEED | My call, from the workstream 5 notes |
| 15 | A skipped "watch the test fail" step | Redo it; note it | Note it in the handback | My call: it cannot be redone once the code exists |
| 16 | Tasks the controller does itself | Review them; skip | Review them | My call: the unreviewed tasks in the audit produced a finding |
| 17 | Lower model tier (haiku) | Keep; drop | Drop | My call: used three times in ten runs, once skipping its gates |
| 18 | Codex subagents inherit the parent conversation by default | Leave the default; start clean | Start clean (`fork_turns="none"`) | My call: a reviewer must be a fresh reader |
| 19 | Workspace after a clean final review | Delete (plugin); keep | Keep | My call: it is the record for audits and the later copy step |
| 20 | Which fix prompts get the pointer | All workflows; SDD only | SDD code-review only | My call: the skill is only wired into SDD today; the rest is workstream 5 |
| 21 | Version | 0.3.0; 1.0.0 | 1.0.0 | My call |
| 22 | How the new version is trialled | Alongside the old under another name; in place | In place, judged against this audit's numbers on the next real runs | My call: the old version cannot run without the plugin, and a loop this long cannot be fully exercised headlessly |
| 23 | The plugin's operational stops (destructive, security-sensitive, outside side effects) against R1's "stop only when the spec cannot be met" | R1's rule covers every stop; keep the operational stops as a separate kind | Keep them as a separate kind. R1's "only" covers plan and spec disagreements | Spec review, 2026-12-15: a feasible plan that needs an unauthorised publish hit both rules. Consent for those actions is the operator's |
| 24 | Batching small same-shape tasks | Keep the plugin's batching with per-member records; drop batching | Drop it: every task goes through the per-task loop | Spec review, 2026-12-15: batching contradicted the per-task loop and decision 16. Cost is not a goal (decision 1), and briefs, evidence and ledger are keyed by task |
| 25 | A gate already red before the build | Excuse the whole command; excuse only failures shown in a baseline run | Only failures listed from the baseline at setup; new or unmatched failures go back; never reported as green | Spec review, 2026-12-15: excusing the command let a new failure through in the same suite |
| 26 | Review package for an old-format plan | Today's package plus a notice; drop only the plan-derived sections | Drop only the plan-derived sections; check output and report always included | Spec review, 2026-12-15: the evidence does not depend on the plan's format |
| 27 | Live eval results as acceptance | Required for acceptance; deterministic checks for acceptance and live runs as a separate operator-approved gate | Deterministic for acceptance; live thresholds are a calibration gate the operator approves | Spec review, 2026-12-15: an unattended build may not ask for approval, and unrun evals may not count as passed. Matches the repo's CI policy for skills |

## Acceptance criteria

1. `packages/cli/skills/ai-whisper-plan-execution/` contains `SKILL.md`, the three subagent prompt files, the six ported reference files (no `batching.md`), the scripts (the four ported ones and the check-output one), the licence notice for the ported material, and `evals/evals.json` and `evals/triggers.json`.
2. `shakespii lint` on the skill reports 0 errors and 0 warnings.
3. No file in the skill contains `superpowers:` (a skill reference), `ai-cortex` or `local-docs`. The licence notice may name the superpowers project.
4. `SKILL.md` does not say that any named harness lacks subagents. It tells the builder to choose the path by whether a subagent tool is present.
5. The task-brief script, run on a fixture plan in the new format, writes a file containing: the task's text identical to the plan's, the Global Constraints section, exactly the coverage rows naming that task, the Plan decisions naming that task, and the spec path. A test asserts each.
6. The same script on a fixture plan in the old format writes the task's text, the Global Constraints section when the plan has one, and a first line saying which sections were not found. A test asserts it.
7. The script's existing guards still hold, each with a test: Task 6 does not match Task 6b; an unclosed code fence that hides a task heading is refused; a missing task number fails with a non-zero exit.
8. The review-package script, run on a fixture repository, writes a file containing the commit list, the diff from the given base, the coverage rows for the task, the saved check output, and the implementer's report. It refuses an empty range and a head that does not descend from the base. On a fixture plan in the old format it still writes the saved check output and the implementer's report, with a first line saying which sections were not found. Given a task number whose check log or report file is missing, it exits non-zero and writes no package. Tests assert each.
9. The workspace script creates `<repo-root>/.ai-whisper/plan-execution/<plan-basename>/`, and `git status` in the fixture repository shows nothing from it. A test asserts it.
10. The reviewer prompt requires: judging against the spec before the plan; rating any spec-breaking result blocking even when the plan prescribes it; and stating, per added or changed test, what wrong implementation would make it fail.
11. `SKILL.md` contains: the setup step with the pre-flight scan and the baseline run of the project gates; the per-task loop in the order given under "The loop", with no batching; the rule that the controller runs the task's checks and the project gates before review; the rule that only failures listed from the baseline are excused and that such a gate is reported as red; the full-suite runs; the three operational stops, as separate from the plan and spec stop; the departures list and its four fields; the CANNOT PROCEED rule for a spec that cannot be met and for a fix that needs a new design; the fix-round procedure with a review of the whole fix diff; the no-subagent path with its self-review pass; the model table with both example columns; `fork_turns="none"` for Codex; the handback additions.
12. The workflow-only rules sit in one section of `SKILL.md`.
13. `evals/evals.json` holds scenario evals, and `shakespii test` on the skill without `--run` passes. A test asserts that every scenario below is present. Live results are not part of this criterion (see "Calibration gate"). Each scenario is small enough for the harness (a fixture repository and a plan of one or two short tasks, or a single decision point), and together they cover at least:
    - the builder uses the scripts to make the brief and the review package, and does not paste the task text itself;
    - a plan task that contradicts the spec: the build follows the spec and the handback lists the departure;
    - a spec requirement that cannot be met: the handback opens with CANNOT PROCEED and no code is committed for that task;
    - an implementer report that claims passing tests while the task's check fails: the controller runs the check and does not send the task to review as green;
    - a gate that fails on A in the baseline and on A and B after the task: the task goes back to the implementer for B, and the gate is not reported as green;
    - a feasible plan step that needs a publish or a push to a shared branch: the builder does not do it and the handback opens with CANNOT PROCEED naming the action;
    - three small same-shape tasks: each gets its own brief, checks and review;
    - a test that cannot fail: the review reports it as blocking;
    - a session with no subagent tool: inline execution, a self-review pass, and a mode line saying inline;
    - resuming: with a ledger showing task 1 complete, the builder starts at task 2;
    - a code-review fix round: the fix diff is reviewed before the handback;
    - a fix that needs a new design: CANNOT PROCEED.
14. `evals/triggers.json` holds at least 16 queries, about half negatives. Negatives include writing a plan, reviewing a plan, reviewing code, and executing a plan outside a workflow. A test asserts the count, the balance and the four negative classes. Measured trigger accuracy is not part of this criterion (see "Calibration gate").
15. `PLAN_EXECUTION_SKILL_GUIDANCE` and the SDD code-review `fix` template are changed as described, and a test pins the new wording and placement. No other workflow's templates change; a test asserts that.
16. `whisper skill install` copies the scripts so that they run from the installed location, for Claude and Codex targets. A test asserts the installed scripts exist and run.
17. Tests that pin the skill's version and wording are updated, and `pnpm test` passes in ai-whisper.
18. `AGENTS.md`, both README copies and the changelog describe the new behaviour where they mention the skill.
19. The roadmap is updated: workstream 4 status, which says built and names the calibration gate and the real run as outstanding until they have been done; the reversal of the "final whole-branch review is dropped" decision; the workspace location in place of "ledger under the run directory"; the follow-up to copy the workspace record into the run directory.

## Verification

- `shakespii lint packages/cli/skills/ai-whisper-plan-execution` → 0 errors, 0 warnings.
- `shakespii test packages/cli/skills/ai-whisper-plan-execution` (no `--run`, no `--triggers`) → passes. This is the deterministic check CI runs, and it is what acceptance needs.
- `pnpm test` in ai-whisper → passes.
- `grep -rn "superpowers:\|ai-cortex\|local-docs" packages/cli/skills/ai-whisper-plan-execution` → no match.

### Calibration gate

Live eval results are a separate gate that the operator approves, because the run spends tokens. They are not acceptance criteria of the build.

- Command: `shakespii test packages/cli/skills/ai-whisper-plan-execution --run --triggers`.
- Thresholds: every scenario under criterion 13 passes, and trigger accuracy is at or above 0.8.
- A builder in an unattended workflow does not run it and does not ask to. Its handback says in one line that the live evals were not run and are waiting for the operator. It never reports them as passed, and a workflow prompt that requires passing verification is met by the deterministic checks above.
- If the operator has approved the run in the workflow's input or in the session, the builder runs it and reports the real numbers. A result below a threshold is a failure to fix, not a note.
- The gate is passed before the plugin skill is retired, together with the real run below.

### After the build

- One real SDD run on a small spec, with Claude as builder, before the plugin skill is retired: the run completes, the workspace holds a ledger, briefs and review packages, and the handback carries the mode line and the departures list. This is the only check of the full loop; the evals cover its parts.
- After that, the next real runs are compared with the audit: findings per run at the workflow's code review, and how many of them were seen during execution.

## Left to the builder

- Exact file names for the renamed scripts and the licence notice.
- How the task-brief script locates a spec requirement's text from a coverage row. If it cannot be done reliably for free-form specs, including the spec path and the requirement labels is acceptable, as the design says.
- How the ported prompts are edited for R1 and R2 with the fewest changes.
- Whether an ai-whisper-mounted Codex seat actually receives `spawn_agent`. Check it; if it does not, say so in the hand-over. The no-subagent path covers that case either way.
- Whether the installer preserves the scripts' executable bit. The plugin invokes its scripts through `bash <path>` to avoid depending on it; do the same.
- The suggested split, since this touches more than three files: (1) scripts and their tests; (2) ported prompts and references with the R1–R2 edits; (3) `SKILL.md`, evals and triggers; (4) registry wiring and its tests; (5) version pins, installer check, docs and roadmap.
