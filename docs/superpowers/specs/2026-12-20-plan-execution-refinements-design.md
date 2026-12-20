# Plan-execution refinements after the trial audit — design

Status: approved 2026-12-20; revised the same day after the workflow's spec review, round 1 (D6, D8, D9, new D10, criteria 12, 15, 17, 20, 22 and 27–29)

Follows `2026-12-13-plan-execution-skill-design.md` (the skill's 1.0.0 design). Where the two disagree, this one wins.

## Goal and why

Cut the number of findings the workflow's code review raises on a build's first handover, and the number of fix rounds after it, without sending every task into long fix-and-review loops.

The way to get there: every review inside plan execution judges to the same standard as the workflow's reviewer, and the final review exercises the spec's acceptance criteria instead of only reading the diff.

### Evidence

The audit of eight real SDD runs on `ai-whisper-plan-execution` 1.0.0 (15–18 December 2026) is at `~/.ai-pref-nsync/local-docs/ai-whisper/misc/2026-12-18-plan-execution-trial-audit.md`. What it found, in the order this design answers it:

- The workflow's first code review raised 50 code findings over eight runs. 21 of them had been seen during execution: 14 were rated Minor and left, 4 were fixed badly, 3 were dismissed. 28 were never raised.
- The per-task reviewer prompt came from the superpowers plugin. It rates by judgement on three levels and reads the diff only. The workflow's reviewer (`ai-whisper-code-review`) has a binary blocking list, runs targeted verification and does an adversarial pass. Nobody chose this difference; it came with the port.
- The final whole-branch review was told to "triage" deferred Minors and had no standard of its own. In one run it looked at 61 deferred items, fixed none, and three came back as findings.
- Reviewers read code and did not run it. In two runs, 16 findings had a coverage row and a named test that passed and could not catch the defect.
- 16 later-round findings were all in fix-round code. Fix-diff reviewers named the seed of the next finding as Minor and approved.
- 16 finding rows in four runs were steps only the owner can do (a real sign-in, the owner's own recording).
- Three runs halted or failed on a full test run that was red only because the machine was under load.
- Six of eight runs lost their workspace when the worktree was removed.
- Briefs in three runs had empty coverage rows because the script could not parse the plan's table. One handback reported 27 deferred Minors where the ledger held about 70.

## Non-goals

- **The engine's 15-minute idle rule.** It halted one run while the builder was mid-fix, so the next review opened on half-fixed code. This is an engine defect and gets its own bug report.
- **Plan quality.** 8 of the 50 findings trace to plan or spec text. This design does not change how plans are written, except for the owner-check mark below.
- **A new workflow end state.** A run that ends with owner checks outstanding ends as done.
- **Lower cost.** As in the 1.0.0 design, cost is not a goal. No tier is lowered.
- **Per-task reviewers running the suite.** They still read the diff.
- **Mirroring into ai-skills, installing skills, live evals.** Each is a separate step the operator approves.

## Design

Terms: the **controller** is the builder's own session, the one the workflow handed the plan to. **Subagents** are the sessions it dispatches. The **workflow reviewer** is the other agent of the pair, which reviews after the handback.

### D1. One blocking standard

The section "What counts as blocking" in `ai-whisper-code-review/SKILL.md` is the reference for every review: per-task, whole-branch, fix-diff and the workflow's own.

- The plan-execution skill carries a copy of that list in one reference file of its own, because its subagents cannot be assumed to have the other skill. Every reviewer prompt points at that one file.
- A test asserts that the copy and the code-review skill's list have the same items, so they cannot drift apart silently (my call).

### D2. Per-task reviews: block, carry or note

A per-task reviewer sorts each problem into one of three:

**Blocking** (enters the fix loop, as Critical and Important do today):

- a spec requirement or acceptance criterion the task covers is not met;
- wrong behaviour in ordinary use, or visible to a user;
- data loss or wrong state on a path the task implements;
- a test that cannot fail for the requirement it is tied to, or that checks the wrong layer;
- work that follows the plan and breaks the spec (unchanged from 1.0.0).

**Carried** (the task passes; the item goes to the final review):

- a defect that needs a rare condition to show, such as a race, a retry, a crash at a particular moment or malformed outside input, unless it falls under "data loss or wrong state" above;
- a missing behaviour or test that is nice to have and that no requirement asks for.

Each carried item states the condition that triggers it and what goes wrong. The controller writes it to the ledger as its own line type, separate from Minor.

**Minor**: style, naming and polish. Recorded as today, not carried, never fixed in the loop.

Details:

- The weak-test rule is wider than in 1.0.0. There, a test was blocking only when it could not fail for the one wrong implementation named in the coverage row's Rejects cell. Now the reviewer asks whether the test can fail for the requirement itself, and uses the Rejects cell as one example.
- The prompt's lines "Not everything is Critical" and "Coverage could be broader … are Minor" are removed. They were the route by which blocking defects were rated Minor.
- When a reviewer cannot tell whether a condition is ordinary or rare, it carries the item (my call: a carried item is guaranteed a ruling to the full standard, and blocking on doubt is what fills the fix loop).
- The reviewer still reads the diff once and does not re-run the suite. It may run one focused probe, and "ordinary-use behaviour that cannot be judged from the diff" is a valid reason for it (my call).
- The fix-loop cap of five rounds per task and the move to the strongest tier after the second failed review are unchanged.

### D3. The final review rules on every carried item

The whole-branch review before the first handback takes the full blocking standard (D1), with no loosening.

- It is given the ledger's carried list. For each item it returns a ruling: **fix now**, or **left** with a reason. "Triage" is no longer the instruction, and an item without a ruling is a failed review that the controller sends back.
- "Fix now" items join the review's own findings in the one existing fix wave. There is still one fix subagent, one scoped re-review and no second wave.
- Items ruled "left" are listed in the handback and in the execution report (D10), each with its triggering condition and the reason. The workflow reviewer reads them in the report and can overrule any of them.
- Minor lines are passed to the final review for information only. It does not have to rule on them.

### D4. The acceptance pass

The final review gains a second part, run after the whole-branch diff review and before the fix wave.

- The controller dispatches acceptance reviewers on the strongest tier. Each gets the spec, the plan's Coverage table, the branch and a list of acceptance criteria to cover.
- For each criterion the reviewer exercises the real path (runs the command, drives the route, or writes a scratch test), then tries one way to break it. It reports each criterion as one of:
  - **exercised and holding**, with the command or steps and what it saw;
  - **exercised and broken**, with the same evidence; this is a finding;
  - **not exercisable**, with the reason.
- A criterion the plan marks as an owner check (D6) is not exercised. The reviewer checks instead that the agent-doable work toward it exists.
- A criterion reported "not exercisable" that the plan did not mark is recorded as an unforeseen owner check (D6).
- Reviewers work in a scratch location and leave the checkout unchanged. The operational stops apply to them: no push, publish, deploy, real sign-in or destructive action.
- Size: one reviewer for a plan whose spec has up to about ten acceptance criteria; above that, the controller splits the criteria by spec section across two to four reviewers. They are dispatched one at a time, because several reviewers running builds and tests at once cause the load failures D5 exists to handle (my calls).
- Findings from the acceptance pass go into the same single fix wave as D3's.
- With no subagent tool, the controller does the acceptance pass itself as a separate step after its self-review pass.

### D5. A test that fails in the full run and passes alone

When a full run of a gate fails:

1. The controller re-runs each failing test file alone, once, through `run-check`.
2. A test that passes alone counts as **validated in isolation**. The gate is treated as passing for the purpose of going on.
3. A test that still fails alone is a real failure and goes back to the implementer or fixer.
4. A validated test also goes on the carried list (D3) when the branch added or changed that test, or when its failure in the full run was not a timeout.

Rules around it:

- This is separate from the baseline rule, which stays: a failure present before task 1 is still recorded as `red — failures present before task 1 only`.
- The ledger and the handback name every test validated this way, with the full-run failure message and the command that passed alone. The gate is never reported as plain green.
- A check the task itself names is covered by the same rule (my call: the owner's statement was about the test, not about which command ran it).
- A gate whose output does not name the failing tests cannot be validated this way and stays red.

Two places outside the skill must agree, or the run halts anyway as it did in the trial:

- **The execution gate.** `EXECUTION_SYSTEM_PROMPT` in `packages/cli/src/runtime/relay-orchestrator-evaluator.ts` gains a rule: a handback that reports every remaining full-run failure as validated in isolation, with the commands, is `execution-pass`.
- **The workflow reviewer.** `ai-whisper-code-review` gains the same rule for its own verification runs: a test that fails in the reviewer's full run and passes alone is not a finding by itself. The reviewer lists it under `Non-blocking risks:`. It is a finding if it fails alone. The execution report (D10) tells the reviewer which tests the builder validated this way; the reviewer still decides from its own runs.

### D6. Owner checks

Some acceptance criteria can only be verified by the owner: a real account sign-in, a physical device, a paid service, the owner's own judgement of a result.

**In the plan** (`writing-implementation-plans`, which must stay general and name no workflow tool):

- A Coverage row whose proof needs the owner writes its Test cell as `Owner check: <what the owner runs and what they should see>`.
- The row still names a task. That task delivers everything an agent can do toward the criterion: unit tests of the parts, and the written procedure the owner will follow.
- The plan reviewer challenges every such row with one question: could an agent do this? A row marked as an owner check that an agent could do is a finding. So is a criterion with no proof at all that should have been marked.

**In the build:**

- The handback has a section `Owner checks outstanding:` with one entry per marked row: the criterion, what the owner runs, what they should see. The execution report (D10) has the same section, and that copy is the one the workflow reviewer reads.
- When the builder meets a step it cannot do that the plan did not mark (for example, the only available version of an outside tool fails), it records the step in the ledger with the evidence and lists it in the same section of the handback and of the report, flagged as not foreseen by the plan and with the evidence. It does not hand back CANNOT PROCEED for it unless the rest of the plan depends on the step.

**In the workflow's review:**

- The reviewer does not put an owner check under `Findings:`. It puts it in its own `Owner checks outstanding:` block and may approve with that block present.
- Its entries come from two places: the plan's Coverage rows written as `Owner check:`, and the `Owner checks outstanding:` section of the execution report (D10). A step the plan did not foresee is in neither the plan nor the diff, so the report is the only place the reviewer can learn of it.
- For each entry it checks two things: that an agent could not have done the step, and that the agent-doable work toward it exists. If an agent could have done it, or that work is missing, it is a finding. For an unforeseen step it also checks the evidence the report gives, and it may try the step itself within the operational stops.
- The block is allowed in SDD code reviews only. `WORKFLOW_REVIEW_PROTOCOL` in `packages/broker/src/runtime/workflow-registry.ts` is embedded word for word in the review templates of Ralph, bugfix and quick-task and in SDD's spec and plan reviews, so it is not edited. A new exported fragment in the same file is added to `SDD_CODE_REVIEW` alone, between `CODE_REVIEW_SKILL_GUIDANCE` and `WORKFLOW_REVIEW_PROTOCOL`. It says two things: where the execution report is (D10), and that this review may add one optional `Owner checks outstanding:` block to the protocol's output format, after `Findings:` (or after the matrix when there are no findings) and before the verdict line. The protocol's rule that the verdict line comes before `Non-blocking risks:`, which is last, still holds (my call, see decision 23).
- `ai-whisper-code-review` describes the block and says to use it only when the review request allows it. In other workflows a step only the owner can do is handled as today.
- The review evaluator treats an approval line with an `Owner checks outstanding:` block as an approval. `REVIEW_SYSTEM_PROMPT` is one prompt for every workflow's review; the new line has no effect where no such block appears.

**After the run:** the run ends as done. The `ai-whisper-auto-run` skill's final report lists the owner checks outstanding from the last review, so the operator sees what is left before merging (my call). The supervisor reads them from the full copy of the last review in the run folder (D10), not from the timeline, which cuts long replies.

### D7. Fix rounds after the workflow's code review

When the workflow returns findings, the controller no longer fixes inline.

1. The controller records `Fix round <K>: base <sha>` as today.
2. It dispatches **one fixer** on the strongest tier with the spec, the plan, the ledger, the findings as written and the branch diff. Never one fixer per finding, and never several in parallel.
3. The fixer first checks every finding against the code and the spec and reports a verdict for each before changing anything: **confirmed**, with the file and line that shows the defect, or **disputed**, with the reason. The prompt says that disputing is a valid result.
4. The controller rules on the disputed findings only. It may read code to do so.
   - Upheld: the finding goes back to the fixer.
   - Rejected: the finding is not applied and goes in the handback and in the execution report (D10) with the reason, so the workflow reviewer can overrule.
5. The fixer fixes the confirmed and upheld findings in new commits on top of the base.
6. The controller runs the affected checks and the full suite (D5 applies), builds the fix package and dispatches the fix-diff reviewer, as today.
7. The fix-diff reviewer uses the full blocking standard (D1). Nothing can be carried in a fix round, because no later review inside execution exists to rule on it: anything that meets the standard blocks the handback.
8. If the fix-diff review finds a problem, the same fixer is resumed with it and the diff is reviewed once more; then the controller hands back and lists anything still open. This cap is unchanged.
9. The ledger records each fix round: every finding's verdict, each ruling with its reason, the commits. The next round's fixer reads that record first.
10. Before handing back, the controller writes the execution report again (D10), so the repeat review reads this round's rejected findings and not the first handback's.

Unchanged: if every finding is rejected there is no fix diff and no review; a fix that needs a new design is a CANNOT PROCEED. With no subagent tool, the controller checks, fixes and reviews in separate passes, as in 1.0.0.

`PLAN_EXECUTION_FIX_ROUND_GUIDANCE` in the workflow registry is reworded to match: it must not tell the controller to fix the findings itself.

### D8. The workspace outlives the worktree

- The workspace stays at `<repo-root>/.ai-whisper/plan-execution/<plan-basename>/` in the worktree. Nothing changes for the builder or its subagents.
- For an auto-run, the host copies the worktree's whole `.ai-whisper/plan-execution/` folder into the run folder, as `~/.ai-whisper/auto-runs/<run>/plan-execution/`, in the same step that copies the transcripts (`rebuildTimeline` in `packages/cli/src/auto-run/timeline.ts`). That step runs when the run halts, when it ends, and on `whisper auto-run log`.
- The copy replaces files that changed and never deletes: if the worktree is already gone, the earlier copy stays as it is.
- A failed copy does not throw. It adds one note line to the timeline, as an unavailable transcript does.
- A workflow started in the foreground has no run folder. Nothing is copied; the worktree belongs to the operator (my call).

I told the owner the copy would happen "at each handback". The host has no per-handback hook for this, and a worktree is only removed after the run ends, so copying on halt, on end and on every `log` gives the same protection (my call).

### D9. Tooling fixes

- **Coverage-table parsing.** The `task-brief` and `review-package` scripts must match a task in the Coverage table's Task column in the forms the plan-writing skill allows and the trial plans used, at least: `3`, `Task 3`, `Tasks 2-3`, `Task 3, Task 5`, and a cell with surrounding emphasis or backticks. The existing whole-token rule stays (`Task 3` never matches `Task 30` or `Task 3b`).
- **No empty briefs.** When a plan has a Coverage table and a task ends up with no coverage rows, `task-brief` prints a warning to stderr and writes the same warning as the brief's first line. The controller must then either find the rows by hand and record that in the ledger, or record that the task has none (some tasks, such as a setup task, legitimately have none). A hard failure would stop those (my call).
- **Handback from the ledger.** A new script prints the handback's lists and counts from the ledger: tasks done against tasks in the plan, departures, rulings, carried items with their final rulings, tests validated in isolation, gates red from the baseline, owner checks outstanding, Minor lines by count, and fix rounds with verdicts. The controller pastes its output and adds only prose. The same script writes the execution report (D10). The ledger's new line types (carried, final ruling, validated in isolation, owner check, fix-round verdict) are fixed by the scripts so this script can read them.
- **Format gates and the workspace.** A named preflight step: if the baseline run of a format gate fails only on files inside the workspace, the controller adds the workspace path to that formatter's ignore file in one commit, records a ruling line and re-runs the baseline for that gate. If the formatter has no ignore file the controller can find, the failure is listed in the baseline as today.

### D10. What the workflow reviewer and the supervisor read

Two readers need text the engine does not hand them. A review request is rendered from the spec path, the plan path and the commit range (`renderReviewRequestText` in `packages/broker/src/control/workflow-control.ts`); it never carries the builder's handback, on the first review or a later one. And the timeline cuts every handoff text at 4,000 characters, while `whisper handoff show` prints only a request, and only while that handoff is open.

**The execution report, for the workflow reviewer.**

- The handback script (D9) writes its output to `<workspace>/report.md` as well as printing it. The file starts with the plan's path, the `HEAD` commit it was written at, and which handback it belongs to (the first, or fix round K). Its sections are the script's: carried items with their final rulings and reasons, tests validated in isolation with their evidence, gates red from the baseline, owner checks outstanding (marked rows and unforeseen steps, the latter with their evidence), and fix rounds with every verdict, ruling and reason.
- Everything the reviewer has to rule on is therefore a ledger line. The controller's prose stays in the handback and is not needed by the reviewer.
- The controller runs the script as its last step before every handback, the first and each fix round's, after its last commit. The workspace is git-ignored, so writing the file does not move `HEAD`.
- The reviewer and the builder work in the same checkout, so the reviewer reads the file from disk. The SDD fragment of D6 tells it where: the folder under `<repo-root>/.ai-whisper/plan-execution/` whose `plan-path` file names the plan at `{planPath}`, file `report.md`. The fragment is part of `SDD_CODE_REVIEW`, which is both the kickoff and the `review` step template of the code-review phase, so the first review and every repeat review carry it.
- The report is the builder's account, not an instruction. The reviewer checks each entry against the code and the spec, as D3, D6 and D7 say, and can overrule any of it.
- The report counts as current when the commit it names is the `HEAD` under review. When the file is missing, or names another commit, the reviewer says so under `Non-blocking risks:` and reviews without it: owner checks then come from the plan's marked rows only, a step the plan did not mark is judged as it is today, and nothing is treated as left, rejected or validated on the builder's word. A builder that did not use the skill writes no report, and this is the path its review takes.
- `ai-whisper-code-review` describes this for any review request that names an execution report.

**The last review in full, for the supervisor.**

- In the step that rebuilds the timeline (`rebuildTimeline`, which also makes D8's copy), the host writes `<run folder>/last-review.md`: the whole reply of the newest handoff whose step is `review` and that has a reply, with one heading line giving the handoff id, the phase and the round. The text comes from the same workflow history the timeline is built from, before any cut.
- The file is replaced on every rebuild. When the history cannot be read, or holds no review reply yet, an earlier file stays as it is and nothing is thrown; the timeline's existing note about unreadable history covers the first case.
- The timeline's own 4,000-character cut is unchanged.
- The supervisor's final report takes `Owner checks outstanding:` from this file. When the file is absent, or the last review has no such block, the report says there are none recorded.

### Details settled by the builder check

A fresh reader checked this spec as its builder on 2026-12-20. None of its questions needed the owner. These are my calls.

- **The shared list and the per-task list.** The reference file of D1 is the code-review skill's list, item for item. The per-task prompt applies it with one loosening only, the carried class of D2. Everything else on the shared list blocks a task as it blocks a branch: a regression of existing behaviour, a security or permissions defect, unsafe command execution. A security defect is never carried, whatever condition triggers it.
- **Section names.** The per-task review's sections are renamed Blocking, Carried and Minor in the prompt, in `SKILL.md`, in `fix-loop.md`, in `re-review-prompt.md` and in the tests that pin them. Critical and Important are no longer used.
- **Per-task re-reviews.** A re-reviewer sorts a new problem in a task's fix diff the same three ways. Today such problems are written as deferred Minors; that rule goes.
- **Parked findings.** A finding left open when a task's fix loop hits its cap joins the carried list and gets a ruling at the final review, like any other carried item.
- **A validated test that should be carried, after carrying has closed.** The full suite also runs after the final fix wave and in fix rounds, where no review is left to rule. A test that D5 step 4 would carry is then listed in the handback as `validated in isolation, not ruled on`, with the reason it would have been carried. It does not block the handback.
- **The execution gate.** The new rule in `EXECUTION_SYSTEM_PROMPT` covers both kinds of reported non-green: tests validated in isolation, and gates red only from failures present before task 1.
- **The review evaluator.** It is a model reading `REVIEW_SYSTEM_PROMPT`, and only the `Non-blocking risks:` block is stripped before it reads. So the prompt needs a line about the owner-checks block (criterion 21).
- **Coverage parsing today.** `names_task` in `task-brief` already matches `Task 3`, `Tasks 2-3` and `Task 3, Task 5`. Missing are a bare number, a bare list such as `3, 5`, and a cell wrapped in emphasis or backticks. `review-package` takes its rows from `task-brief --context-only`, so one parser is fixed.
- **Acceptance pass inputs.** The criteria are the spec's acceptance-criteria section; when a spec has none, the Requirement cells of the plan's Coverage table. Scratch files go under `<workspace>/acceptance/`, which is git-ignored; "checkout unchanged" means `git status` shows nothing new and no tracked file differs.
- **The workspace copy.** A missing source folder is silent (a run of another workflow type has none; a removed worktree is expected). Only a real copy error adds a note line.
- **Running a failing test alone.** The controller uses the runner's own way of running one file, under the `run-check` label of the step it is in. A failure counts as a timeout when the runner's output says so for that test. When the controller cannot tell, it treats the failure as not a timeout, so the test is carried.
- **Owner checks in the final report.** The timeline cuts long handbacks and `whisper handoff show` refuses a completed handoff, so the supervisor reads `<run folder>/last-review.md` (D10) to list them.
- **Rejects on an owner-check row.** When the requirement's wording calls for a Rejects cell, it names a wrong implementation that the row's agent-doable tests fail.
- **The handback script.** It counts tasks by the heading rule `task-brief` uses and prints Markdown sections in D9's order.
- **The format-gate ignore entry.** The path added is `.ai-whisper/plan-execution/`. The commit is recorded as a `Ruling:` line, not as a departure from the plan.
- **Disputes.** A fixer disputes a finding once. A finding the controller upholds is final for that round.
- **Tests and versions.** Tests live in the root `test/` folder; `test/plan-execution-skill.test.ts` and `test/wf-plan-execution-guidance.test.ts` pin the current version and wording and are updated. `ai-whisper-auto-run` moves from 0.8.0 to 0.8.1.

### Models

Two rows are added; nothing else in the table changes.

| Role | Tier | Claude Code example | Codex example |
| --- | --- | --- | --- |
| Acceptance reviewer | strongest | `opus` | GPT-6.3-Astra, high reasoning |
| Fixer (fix round, final fix wave, new full-suite failure) | strongest | `opus` | GPT-6.3-Astra, high reasoning |

The global rule in `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` now says a skill's model table is followed when it has one. `SKILL.md` adds one line saying the table applies even when a general instruction names a default model for subagents, so a controller does not have to rule on it (my call).

### Versions, tests and docs

- `ai-whisper-plan-execution` moves to 1.1.0, `ai-whisper-code-review` to 0.3.0, `writing-implementation-plans` to 0.2.0, `ai-whisper-auto-run` by a patch step (my call).
- `SKILL.md` of the plan-execution skill is already near its lint word budget. New material goes in reference files; `SKILL.md` gets the rule in a line or two and a link.
- Evals for the changed skills gain scenarios for the new behaviour (see the criteria). Live eval runs are the operator's, as before.
- `AGENTS.md`, both README copies and the changelog are updated where they describe these skills.

## Decision log

| # | Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | Which standard reviews use | keep two standards; align per-task reviews to the workflow's | The workflow's blocking standard is the reference | The owner: "The workflow's bar is the right one." The difference was an accident of the port |
| 2 | How strict per-task reviews are | the full standard on every task; a slightly looser one with rare cases passed on | Looser: rare-condition defects and nice-to-haves are carried | The owner: a task review is scoped by its brief and cannot check everything; aim for the fewest bugs without filling the task fix loop |
| 3 | Who rules on carried items | A: the final review inside execution rules on each; B: pass them to the workflow reviewer unjudged | A | The owner chose A. The workflow reviewer sees them as judged and can overrule |
| 4 | Tests red only under load | count as failed; count as validated if passing alone, with or without a guard | Validated when passing alone; also carried if the branch touched the test or the failure was not a timeout | The owner set the rule and chose this guard out of three |
| 5 | How the final review finds what reading misses | A: reviewers read more widely; B: an acceptance pass that exercises each criterion | B | The owner chose B. 16 findings in two runs had passing tests that could not catch the defect |
| 6 | Owner-only acceptance steps | A: the plan marks them; B: the reviewer decides case by case; A with B as the fallback | A with B's fallback | The owner accepted the recommendation. 16 finding rows in four runs were owner-only steps |
| 7 | Who writes fixes after code review | the controller inline; one fixer per finding; parallel fixers; one fixer with full context | One fixer with full context | The owner: a long run's controller context should not also hold the fixes |
| 8 | Who checks each finding first | the controller checks, the fixer fixes; the fixer checks and the controller rules on disputes | The fixer checks; the controller rules only on disputes | The owner chose it. Keeps the controller a coordinator |
| 9 | Where the workspace lives | A: in the worktree, copied to the run folder; B: outside the worktree; commit it to the branch | A | The owner chose A. B risks permission prompts an auto-run denies; committing puts execution logs in the repo's history |
| 10 | Model table against the global Opus rule | global rule wins; the table wins | The table wins | The owner had the global rule reworded on 18 December |
| 11 | Unsure whether a condition is rare | block; carry | Carry | My call. A carried item is always ruled on to the full standard |
| 12 | Carrying in a fix round | allowed; not allowed | Not allowed | My call. No later review inside execution would rule on it |
| 13 | Probes by per-task reviewers | none; one focused probe; re-run the suite | One focused probe, with ordinary-use behaviour as a valid reason | My call. Keeps task reviews cheap |
| 14 | Acceptance reviewers at once | in parallel; one at a time | One at a time | My call. Parallel builds and tests cause load failures |
| 15 | A task with no coverage rows | fail the script; warn loudly | Warn in stderr and in the brief's first line | My call. Some tasks legitimately have none |
| 16 | Handback numbers | written by the controller; printed by a script from the ledger | Script | My call. One handback under-reported by more than half |
| 17 | Format gate red on workspace files | rename workspace files; add the workspace to the formatter's ignore file | Ignore file, as a named preflight step | My call. Two controllers already did this by their own ruling |
| 18 | When the workspace is copied | at each handback; with the transcripts on halt, end and `log` | With the transcripts | My call. The host has no per-handback hook, and the worktree outlives the run |
| 19 | Foreground workflows | copy somewhere; copy nothing | Nothing | My call. There is no run folder and the worktree stays with the operator |
| 20 | Load rule for the workflow reviewer's own runs | leave as is; same rule as the builder | Same rule, listed under Non-blocking risks | My call. Otherwise the reviewer re-raises what the builder validated |
| 21 | Where owner checks show after the run | nowhere new; the supervisor's final report | The final report | My call. The owner agreed the final report lists what is left |
| 22 | How the workflow reviewer sees left items, rejected findings and unforeseen owner checks | the engine puts the builder's handback into the review request; the builder writes a report file that the SDD review request points at | The report file | My call. The engine change would alter how every workflow's review request is built; a file printed from the ledger changes one SDD template, and the reviewer shares the checkout |
| 23 | Where the owner-checks block is allowed | edit the shared review protocol; an SDD-only fragment | SDD-only fragment | My call. The shared protocol sits word for word in the Ralph, bugfix and quick-task templates and in SDD's spec and plan reviews, and only an SDD plan can mark an owner check |
| 24 | How the supervisor reads the last review | lift the timeline's cut; let `whisper handoff show` print completed replies; a full copy in the run folder | A full copy in the run folder | My call. The host already reads the full text when it rebuilds the timeline; the other two change behaviour outside this design |

## Acceptance criteria

Plan-execution skill:

1. One reference file in `ai-whisper-plan-execution` holds the blocking standard. A test asserts its list has the same items as "What counts as blocking" in `ai-whisper-code-review/SKILL.md`.
2. `task-reviewer-prompt.md` has the three outcomes of D2 with the five blocking cases, requires a triggering condition on every carried item, and no longer contains "Not everything is Critical" or the line rating broader coverage as Minor. A test pins this.
3. The reviewer prompt allows one focused probe and names ordinary-use behaviour that cannot be judged from the diff as a reason. It still forbids re-running the suite.
4. `references/final-review.md` tells the whole-branch reviewer to rule fix now or left, with a reason, on every carried item, and tells the controller to send back a review that leaves one unruled. The word "triage" is gone from that instruction.
5. `references/final-review.md` describes the acceptance pass as in D4: the three results per criterion, the scratch location, the operational stops, one reviewer at a time, and its findings joining the single fix wave. An acceptance-reviewer prompt file exists.
6. The skill states the validated-in-isolation rule of D5 with its four steps and its guard, and says such a gate is never reported as plain green.
7. The fix-round section describes D7: one fixer, a verdict for every finding before any change, the controller ruling on disputes only, nothing carried, the ledger record. A fixer prompt file exists and says disputing is a valid result. The skill no longer says "Fix inline" for a fix round when a subagent tool is present.
8. The Models table has the two new rows, and `SKILL.md` says the table applies over a general default-model instruction.
9. The preflight reference has the format-gate step of D9.
10. `task-brief`, given a fixture plan whose Coverage table writes the Task column as `3`, `Task 3`, `Tasks 2-3`, `Task 3, Task 5` and `**Task 3**`, includes each of those rows for task 3 and none for task 30 or 3b. A test asserts each form.
11. `task-brief`, given a plan with a Coverage table and a task that no row names, exits zero, prints a warning to stderr and writes the warning as the brief's first line. A test asserts it.
12. The handback script, given a fixture ledger, prints the counts and lists named in D9, and its task count equals the number of tasks in the fixture plan. It writes the same text to `<workspace>/report.md` under a heading that names the plan, the `HEAD` commit and the handback (first, or fix round K). A test asserts each list and the file, including an unforeseen owner check with its evidence and a rejected finding with its reason.
13. `evals/evals.json` gains scenarios, and a test asserts each is present: a rare-condition defect is carried and not sent to the fix loop; a test that cannot fail for its requirement is blocking although it rejects the row's named wrong implementation; the final review rules on each carried item; a test failing in the full run and passing alone is reported as validated in isolation and not as green; a fix round dispatches one fixer and the handback lists a rejected finding with its reason; an owner-check row appears under `Owner checks outstanding:` in the handback.
14. `shakespii lint` on the skill reports 0 errors and 0 warnings, and the skill still contains no `superpowers:` skill reference, `ai-cortex` or `local-docs`.

Other skills:

15. `ai-whisper-code-review/SKILL.md` describes the `Owner checks outstanding:` block and that it is used only when the review request allows it, the two checks the reviewer makes on each entry, the load rule for its own verification runs, and the execution report of D10: where its entries are used, that each is checked and can be overruled, and what the reviewer does when the report is missing or names another commit.
16. `writing-implementation-plans/SKILL.md` describes the `Owner check:` form of the Test cell, requires the row's task to deliver the agent-doable work, and adds the plan reviewer's "could an agent do this?" check. The skill still does not name ai-whisper.
17. `ai-whisper-auto-run/SKILL.md` says the final report lists owner checks outstanding and that they are read from `<run folder>/last-review.md`. It does not tell the supervisor to use `whisper handoff show` or the timeline for this.
18. `shakespii lint` on each of those three skills reports 0 errors and 0 warnings, and each skill's version is raised as stated.

Engine:

19. `EXECUTION_SYSTEM_PROMPT` contains the validated-in-isolation rule. A test pins the wording.
20. `WORKFLOW_REVIEW_PROTOCOL` is unchanged, byte for byte. A new exported fragment is part of `SDD_CODE_REVIEW` only, after `CODE_REVIEW_SKILL_GUIDANCE` and before `WORKFLOW_REVIEW_PROTOCOL`. It allows the optional `Owner checks outstanding:` block after `Findings:` and before the verdict line, and says the verdict line still comes before `Non-blocking risks:`, which stays last. Tests assert: the code-review phase's kickoff and `review` templates contain the fragment in that position and still contain the exported protocol whole; no template of any other workflow, and no other SDD template, contains `Owner checks outstanding:`.
21. `REVIEW_SYSTEM_PROMPT` in `relay-orchestrator-evaluator.ts` says that an `Owner checks outstanding:` block is not a finding and does not prevent an approval. A test pins the wording.
22. `PLAN_EXECUTION_FIX_ROUND_GUIDANCE` no longer tells the controller to fix findings itself. A test pins the new wording. No other workflow's templates change: in the byte-identity guard of `test/wf-plan-execution-guidance.test.ts` the changed set gains exactly `spec-driven-development/code-review/kickoff` and `spec-driven-development/code-review/step:review` (its `step:fix` is already there), so 44 of the 49 templates stay under the digest. The new digest is taken over those 44 on the commit before the registry is edited, and the guard must pass with it after the edit. The existing checks in `test/wf-code-review-guidance.test.ts` that each code-bearing template contains the exported protocol stay as they are and pass.
23. `rebuildTimeline` copies `<worktree>/.ai-whisper/plan-execution/` to `<run folder>/plan-execution/`. Tests assert: files are copied; a second run after the worktree is removed leaves the earlier copy in place; a copy error does not throw and adds a note line.

Report and review copy (added after the spec review; earlier numbers are kept):

27. The fragment of criterion 20 tells the reviewer where the execution report is: the workspace folder whose `plan-path` names `{planPath}`, file `report.md`. A test asserts that the rendered kickoff and the rendered repeat-review request of the SDD code-review phase both carry that sentence with the plan path filled in.
28. `ai-whisper-plan-execution` tells the controller to run the handback script as the last step before every handback, the first and each fix round's. `ai-whisper-code-review`'s evals gain a scenario, and a test asserts it is present: the report lists an unforeseen owner check that the plan does not mark, and the review puts it under `Owner checks outstanding:` after checking it, not under `Findings:`.
29. `rebuildTimeline` writes `<run folder>/last-review.md`. Tests assert: for a history whose last review reply is longer than 4,000 characters and has its `Owner checks outstanding:` block after character 4,000, the file holds the reply whole, block included, while the timeline still cuts it; with two review replies the file holds the newer; when the history cannot be read, an earlier file is left as it is and nothing is thrown.

Whole:

24. `pnpm test` passes in ai-whisper, and the repo's lint, format and typecheck gates pass.
25. `AGENTS.md`, both README copies and the changelog describe the new behaviour where they mention these skills.
26. The handback gives one line of text for the roadmap's workstream 4 row: that the refinements are built and what is still outstanding. The roadmap file is outside the repo, so the builder does not edit it; the operator applies the line.

## Verification

- `shakespii lint` on each of the four changed skill folders → 0 errors, 0 warnings.
- `shakespii test packages/cli/skills/ai-whisper-plan-execution` (no `--run`, no `--triggers`) → passes.
- `pnpm test` in ai-whisper → passes, with the repo's other CI gates.
- `grep -rn "superpowers:\|ai-cortex\|local-docs" packages/cli/skills/ai-whisper-plan-execution` → no match.

### Calibration gate

Unchanged from the 1.0.0 design. Live evals (`shakespii test … --run --triggers`) spend tokens and are the operator's to approve. A builder in an unattended workflow does not run them, says so in one line of its handback, and never reports them as passed.

### After the build

- The next real SDD runs are compared with the trial audit on the same measures: code findings at the workflow's first review per run (trial: 6.3), the share of them seen during execution (42%), fix-round findings (16 over eight runs), and owner-only items raised as findings (16).
- The comparison uses the workspace copy in the run folder, which is also the check that D8 works.
- Mirroring the changed skills into ai-skills and installing them are separate steps.

## Left to the builder

- The exact ledger line formats for the new line types, as long as the handback script reads them and they stay apart from `minor (deferred)` lines.
- The names of the new prompt, reference and script files, and of the new registry fragment. `report.md` and `last-review.md` are fixed here, because a template and a skill name them.
- How the controller finds "the failing test files" in a gate's output for common runners. If it cannot name them, D5 says the gate stays red.
- Where in `SKILL.md` words are cut to stay inside the lint budget.
- The suggested split, since this touches more than three files: (1) scripts and their tests (parser, empty-brief warning, handback script, ledger line types); (2) reviewer prompts and the blocking-standard reference (D1–D3); (3) final review: carried rulings and the acceptance pass (D3–D4); (4) the load rule in the skill, the execution gate and the code-review skill (D5); (5) owner checks across the three skills, the SDD review fragment and the execution report's place in the review (D6, D10); (6) fix rounds: fixer prompt, skill section, registry wording (D7); (7) workspace copy and last-review copy in the host (D8, D10); (8) versions, evals, docs, roadmap.
