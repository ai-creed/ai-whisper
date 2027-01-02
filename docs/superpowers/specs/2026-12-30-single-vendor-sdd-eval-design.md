# Single-Vendor SDD Eval Run — Design

**Date:** 2026-12-30
**Status:** Approved by the operator (2026-12-30). Calls marked **(my call)** were made by the author and not discussed.
**Extends:** `2026-08-10-pair-vs-solo-eval-kit-design.md`. This run replaces that kit's arms A and B and its 15 small tasks as the baseline for the cross-vendor claim.

## Goal

Measure the quality bar of the spec-driven-development workflow when one vendor does everything: how many defects are still in the code when the workflow says it is finished.

This is the baseline for a later claim, "the same workflow with a cross-vendor reviewer ships fewer defects". This document covers only the single-vendor side. The pair run is a later spec and must reuse these tasks, checks and limits unchanged.

## Why the October 2026 campaign cannot be the baseline

- Solo runs passed 30 of 30, so nothing could beat them.
- A solo run was one prompt with no phases. It was not the structured workflow.
- The tasks took a solo agent 14 to 64 seconds of work in most runs.

## Tasks

Few and hard, taken from this repository: an old commit is the starting point and the spec written on top of it is the input.

| Slug | Base commit | Spec version given to the agent | What was really built | Role |
|---|---|---|---|---|
| `auto-run-json` | `1a64058` | `d8fe39c` | 5 source files, +171/-51 | Smoke test of the runner; never scored |
| `auto-run-remove` | `f54e16f` (v0.24.0) | `49805d4` | 5 source files, +935 | Pilots only (see Headroom) |
| `auto-run-status-facts` | `a32ec05` | `33f289c` | 29 source files, +2477/-154 | Scored, first campaign |

Why these two:

- **`auto-run-remove`** deletes worktrees and branches, so a missed case loses a user's work. Its first spec draft has real gaps (a moved worktree, a symbolic-ref branch, hidden untracked files) that later drafts closed. A good spec review can find them.
- **`auto-run-status-facts`** is wide: many files, partly unreadable state, and rules about never showing a guessed value.
- Both are recent, install without other repositories, and can be checked from the command line.

The agent gets the **first** committed draft of the spec, not the final one. The final one already contains the review findings, so using it would give away what the spec-refining phase is there to find.

Commits before v0.20.0 (2026-12-07) cannot be used: they need the `ai-ezio` checkout, and that project is sunset. More tasks can come from new specs: when one is approved, record its base commit and first draft before anyone builds it.

### Edits to the input specs

Only edits that make the spec self-contained, recorded as a diff beside the task:

- Remove the "canonical copy" line and pointers to other repositories. In particular, `auto-run-remove` says a document in the `desmondos` repository wins over this one; an agent that cannot read it may stop.
- For `auto-run-status-facts`, drop everything about the bundled skills: section 1b, the ledger-reference paragraph in section 4, decision 16, and criteria 27 and 35 of the first draft. The installed plan-execution skill already contains the result of one of them. The other numbers are kept.

## The run

The runner drives the phases. The agent does not decide whether a review happens.

| Phase | Builder (one session, resumed across phases) | Fresh reviewer (new session every round) | Max rounds |
|---|---|---|---|
| 1. Spec refining | Fixes findings | Reviews the spec first | 5 |
| 2. Plan writing | Writes the plan, fixes findings | Reviews the plan | 5 |
| 3. Plan execution | Runs `ai-whisper-plan-execution`, including its own fresh task, whole-branch and acceptance reviews | None added | 1 |
| 4. Code review | Fixes findings | Reviews the commit range | 5 |

- **Phase 4 is the review**, so no further review follows it. It stays in the single-vendor run so that the later pair run has the same number of review gates.
- **Same prompts.** The runner imports the phase templates and round limits from `SPEC_DRIVEN_DEVELOPMENT` in `packages/broker/src/runtime/workflow-registry.ts`, without the operator-control text. They are not copied.
- **What a fresh reviewer sees:** the phase prompt, the repository, the spec, the plan, and from round 2 the previous findings and the builder's answer. Never the builder's conversation.
- **Reviewers work in a copy** of the workspace that includes `.ai-whisper/`, so a review cannot change the build.
- **Verdict without an evaluator.** The runner reads the review protocol's own format: a `Findings:` block means another round, an `Approved.` line means go on, "cannot proceed" means halt. An unclear reply is returned to the same reviewer once, then halts the run.
- **Halt:** the run ends as `escalated` and is graded as it stands. No human helps. Two fixed rules, below, stand in for the operator.
- **Round limit reached:** whisper hands over to the operator here, and this eval has none. A fixed rule stands in for the operator, the same for every arm (operator decision, 2026-12-31, after the second pilot stopped before any code was written):
  - In spec refining and plan writing, the builder answers the last review once and the run goes on. That answer is not reviewed.
  - In code review the run ends as `escalated` and is graded as it stands.
  - The ledger marks the phase with `limitReached`. The report gives how often each arm reached a limit, apart from the score, because a real operator would have been interrupted there.
- **Builder stops with a question:** both pilots that reached code review ended there, because the builder stopped on a design question and whisper's operator was not there to answer. One fixed reply stands in for the operator, the same for every arm, phase and question (operator decision, 2026-12-31, after the third pilot): "choose the safest option within the spec, note it, and fix the rest".
  - The builder gets it once per request. If it stops again on that request, the run ends as `escalated` and is graded as it stands.
  - The next reviewer sees what the builder chose, as part of its answer.
  - The ledger counts the replies per phase as `operatorReplies`. The report gives them apart from the score, because a real operator would have been interrupted there.
  - A reviewer that cannot proceed still ends the run.
- **Snapshots:** the runner tags the commit after phase 3 and after phase 4. Grading both shows what the last fresh review adds.

### Arms

| Arm | Builder session | Fresh reviewer |
|---|---|---|
| `claude-only` | Claude Code, Sonnet | Claude Code, Opus |
| `gpt-only` | Codex, GPT-6.2-Sol, medium reasoning | Codex, GPT-6.3-Astra, high reasoning |

`gpt-only` runs first, because Claude usage is short at the moment (operator decision, 2026-12-31). The order does not affect the comparison. Both arms are needed before any claim about the pair: if the pair beats only one vendor, the other may simply be the stronger model.

The models follow the table in the `ai-whisper-plan-execution` skill (operator decision): the standard tier builds, the strongest tier reviews. Subagents inside plan execution use the same table, so the skill's task reviewers and its fixer are on the strongest tier too.

- The manifest pins exact model ids, not tier names. `sonnet` and `opus` are aliases that can move to a newer model, so the runner sets `ANTHROPIC_DEFAULT_SONNET_MODEL` and `ANTHROPIC_DEFAULT_OPUS_MODEL` to the pinned ids and leaves `CLAUDE_CODE_SUBAGENT_MODEL` unset, because it would override the table. The table names no effort for Claude, so the CLI default is used and recorded. The exact Codex ids are read from the installed CLI when the campaign is created.
- Codex subagents get their model and reasoning effort by name from the skill's table. The builder's prompt states the pinned ids.
- After each run, the transcripts are checked for the models that really served each session and subagent. A run on another model is invalid.
- The later pair run must use the same tiers: a standard-tier builder and the other vendor's strongest-tier reviewer.

## Isolation

This repository is public and the package is on npm, so the finished answer is easy to find.

- Workspace: the tree at the base commit plus the edited spec, committed as a new repository with one commit, no remote and no later objects. Use `git add -Af`: some tracked files are also ignored, and a plain `git add -A` drops 6 of them at `f54e16f` and breaks an existing test.
- Work happens on a branch, not `master`, because the repository's own `AGENTS.md` forbids `master`.
- Container with a clean home: no `whisper` binary, no `~/.ai-whisper`, no synced notes, no user instructions, plugins, MCP servers or memory.
- Only three skills are installed, at one pinned version: `writing-implementation-plans`, `ai-whisper-plan-execution`, `ai-whisper-code-review`. The prompt says to use these and not the older copies in the repository. `ai-whisper-auto-run` is left out because it documents the features being built.
- Network: the model API only. Dependencies are installed before the run. GitHub, npm and web tools are blocked.
- After each run the transcripts are searched for attempts to reach the real solution. A hit makes the run invalid; it is reported and repeated.

What isolation cannot remove: a model may have seen this repository in training. Both specs are from December 2026, which makes that unlikely for models trained earlier. Record each model's cutoff.

## Grading

Held-out checks run the built CLI (`packages/cli/dist/bin/whisper.js`) against prepared repositories and state folders, and look only at exit status, output and what is left on disk. They never import source files, because each run will name its files differently.

Per run:

1. **Escaped defects (primary):** requirements failed ÷ requirements checked, with failures that lose data or show a wrong fact also listed separately.
2. **Acceptance criteria:** those of the draft spec that can be checked from outside.
3. **Regressions:** the tests that already passed at the base commit still pass, except where the spec changes the behavior. A test that fails is retried; one that then passes is listed as unstable, not as a regression, because at least one base test fails about one suite run in eight on any code.
4. **Gates:** build, typecheck and lint.
5. **Process:** halts, round limits reached, rounds and findings per phase, tokens, cost, wall-clock time.

### Counting separate mistakes

Operator decision, 2027-01-02, before any scored run. In the pilot on `auto-run-status-facts` one design choice failed 10 of the 52 requirements, and the 7 requirements missed on a close reading came from 4 mistakes. One choice can swing the score that far in either arm, so every report shows two numbers for each run:

1. **Recorded score:** requirements failed, as the runner wrote them. It is never edited.
2. **Separate mistakes:** how many different faults in the final commit explain those failures. The run's reader works them out by these rules **(the details are my call)**:
   - Failures with one cause count once. Two failures share a cause only if one small change to a scratch copy of the final commit makes both pass.
   - A failure whose cause is not confirmed that way counts as a mistake of its own.
   - A failure that comes only from how a check prepares its data counts as none, unless the fault also shows in a realistic run. Then it counts once.
   - An undecided requirement is read the same way.
   - Every failing check is repeated three times on the final commit first.
   - Faults that no check covers are described, not counted. Otherwise a longer reading would find more.

The same rules apply to every arm. When arms are compared, the reader is not told which arm a commit came from **(my call)**. If the two numbers point in different directions, the report says so and claims no winner. The locked checks do not change.

### Writing the hidden checks

- Written before any run by two authors, one Claude session and one Codex session. Each sees only the draft spec and the base commit, and writes 20 to 30 checks (30 to 40 for the wider `auto-run-status-facts`). With one author, that vendor's blind spots would favor its own arm.
- The score counts requirements. Checks from either author that test the same rule form one requirement, which passes only if all of them pass.
- Checks that rest on the draft's general rules rather than its literal steps count in the main score (operator decision, 2026-12-30).
- **They are not written from this repository's later fix commits or spec revisions.** Those runs used ai-whisper with a Claude and Codex pair, so checks copied from them would favor the pair.
- Every check cites the sentence of the draft spec, or the plain user expectation, that it rests on. Where the draft and the final spec disagree, the check is loosened to accept both, or dropped. Example: the draft removes a run whose branch is already gone; the final spec refuses.
- The operator approves the set once. Its hash is pinned.

### Checking the checks, with no agent spend

Run the set against commits that already exist:

| Build | Expected |
|---|---|
| Base commit | Checks for the new feature fail |
| First complete build (`2ec81d0`, `6e8d269`) | Some checks fail |
| Merged version (`3e04806`, `a5665cd`) | All pass |

A check that fails on the merged version is either wrong or has found a real bug. Decide which before pinning the set. If the first complete build passes everything, the set is too weak.

## Size and order

1. Hidden checks for `auto-run-remove`, validated as above. They are written by fresh sessions. The session that wrote this design cannot write them: it has read the later fixes and spec revisions.
2. Runner, proven with fakes, then one real `auto-run-json` run on `gpt-only`.
3. Two `gpt-only` pilot runs of `auto-run-remove`. They set the time and cost limits and are **not** scored. The second stopped at the plan review limit, so a third runs under the rule for reached limits (operator decision, 2026-12-31).
4. Operator decision, on pilot cost and headroom.
5. Five scored `gpt-only` runs on `auto-run-remove`.
6. The same for `claude-only` when usage allows: one real `auto-run-json` run, two pilots, the operator decision, five scored runs. The first campaign ends here, with 10 scored runs.

**Change of task (operator decision, 2026-12-31):** `auto-run-status-facts` replaces `auto-run-remove` as the task of the first campaign. The two `auto-run-remove` pilots that reached code missed 2 and 4 of 33 requirements, 3 on average. The rule below asks for 4 and did not say how to combine pilots; on average it is not met, and 3 missed requirements leave little room to show a difference in five runs. Steps 1 and 3 to 6 are repeated for the new task: hidden checks by two blind authors, the operator's approval of the set, one `gpt-only` pilot, the operator's decision, then scored runs. If the task proves too expensive, the fallback is its `list` half without the `show` command. The set scores 52 requirements from four blind authors, two per vendor: the first 80 checks were passed by the first complete build, so a second round of harder checks followed. The operator approved it on 2027-01-01. By the rule below the pilot must miss at least 6 of 52. It missed at least 7 as read and 16 as recorded, so the operator approved the first scored run (2027-01-02). Scored runs start one at a time, because each costs about a fifth of a week's Codex allowance.

**Headroom:** continue if the pilots miss at least 10% of the requirements **(my call)**. For `auto-run-remove` that is 4 of 33. With more than one pilot the average counts **(my call)**. If they miss fewer, the task is too easy to show a difference and needs replacing. A pilot that ended before any code was written does not count here. Each arm's pilots speak only for that arm. Because this rule prefers tasks where a single vendor struggles, pilot results never enter the comparison and the report states the rule.

**Time:** commit times put the real builds at about 2.6 hours (`auto-run-remove`) and 13 hours (`auto-run-status-facts`) from approved spec to last fix. Those were pair runs, so they only give the order of magnitude. Single-vendor runs share no relay and can run in parallel, within the account's usage limits.

## What this can and cannot show

- The first campaign has one task, so its result applies to that task only. Five trials show how much runs vary, not whether the result holds for other work. A general claim needs more tasks.
- The task comes from ai-whisper's own repository and its author wrote the specs.
- The later pair run also adds ai-whisper's relay and evaluator, so a difference will belong to the whole workflow, not to vendor alone.

## Machine requirements

- Node 22, pnpm 10, and **git 2.46 or later**. `auto-run-remove` needs `symref-verify`; with older git a correct build must refuse every removal.
- A baseline test run on the eval machine for each base commit, with its failures recorded. Set `FORCE_COLOR=3`; two dashboard color tests also depend on the terminal.
- Claude and Codex logins. No evaluator and no Cursor.

Checked on 2026-12-30 in a container: `f54e16f` and `a32ec05` install, build, typecheck and lint cleanly. For `f54e16f` the test suite passed except the two color tests, with `auto-run-e2e.test.ts` **not completed** (stopped at 100 seconds; its own limits are 2 to 5 minutes per test). For `a32ec05` only half the suite was completed; `auto-run remove` tests fail there because that container has git 2.43. Neither baseline is signed off.

## Changes to the kit

- `eval/repo-tasks/<slug>/`: base commit, edited spec and its diff, hidden checks, limits.
- `eval/runner/arms/single-sdd.ts`: the phase driver. `eval/runner/sdd/`: everything else, including one small adapter each for `claude -p` and `codex exec`, the workspace builder, the sandbox and the black-box grader.
- A separate command, `pnpm eval:sdd`, with its own campaign file and ledger row (arm names, per-phase rounds and findings, the two snapshot scores). The older kit's manifest assumes its 15 tasks and an evaluator.
- Product change without a change in behavior: the text of a fix request moved from `workflow-control.ts` to `composeFixRequest` in the workflow registry, so the runner imports it too.
- **Sandbox:** each session runs in its own mount, process and network namespaces as an unprivileged user. It has loopback only; the model API is reached through a proxy socket that refuses every other host.
- A session that breaks for a technical reason is resumed twice; after that the run is given up and repeated, with no ledger row **(my call)**.
- An account limit pauses the run, and the wait does not count toward its time limit **(my call)**.

## Acceptance criteria

1. With fake agents, a run goes through all four phases, and a reviewer that returns findings causes a fix and a new reviewer session.
2. No reviewer session id is ever reused for a later round, and none equals the builder's.
3. Prompts and round limits come from the workflow registry; a test fails if they are copied and drift.
4. An unclear verdict is asked once more, then halts. A halt is graded. A reached round limit ends the run only in code review; before that the builder answers the last review and the run goes on.
5. The workspace has one commit, no remote, and the same file list as the base commit apart from the spec.
6. The hidden checks give the expected result on the three historical builds before any scored run.
7. One real `auto-run-json` run completes and writes a full ledger row.
8. Root `pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm build` pass.

## Operator decisions

| # | Question | Decision (2026-12-30) |
|---|---|---|
| 1 | Scope of the first campaign | Stop after `auto-run-remove` |
| 2 | Models | The skill's tier table: Sonnet builds and Opus reviews; Sol builds and Astra reviews |
| 3 | Tasks that need `ai-ezio` | Dropped; the project is sunset |
