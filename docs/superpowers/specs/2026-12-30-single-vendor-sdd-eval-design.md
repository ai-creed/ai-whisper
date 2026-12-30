# Single-Vendor SDD Eval Run — Design

**Date:** 2026-12-30
**Status:** Draft, waiting for operator review. Calls marked **(my call)** were made by the author and not discussed.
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
| `auto-run-remove` | `f54e16f` (v0.24.0) | `49805d4` | 5 source files, +935 | Scored, first |
| `auto-run-status-facts` | `a32ec05` | `33f289c` | 29 source files, +2477/-154 | Scored, second |

Why these two:

- **`auto-run-remove`** deletes worktrees and branches, so a missed case loses a user's work. Its first spec draft has real gaps (a moved worktree, a symbolic-ref branch, hidden untracked files) that later drafts closed. A good spec review can find them.
- **`auto-run-status-facts`** is wide: many files, partly unreadable state, and rules about never showing a guessed value.
- Both are recent, install without other repositories, and can be checked from the command line.

The agent gets the **first** committed draft of the spec, not the final one. The final one already contains the review findings, so using it would give away what the spec-refining phase is there to find.

Reserve tasks: `claude-permission-prompts` (`9513df7`) and `notice-path-p1` (`e2c4afb`). Neither installs today, because those commits need a sibling `ai-ezio` checkout. They are usable only if a matching checkout still exists.

### Edits to the input specs

Only edits that make the spec self-contained, recorded as a diff beside the task:

- Remove the "canonical copy" line and pointers to other repositories. In particular, `auto-run-remove` says a document in the `desmondos` repository wins over this one; an agent that cannot read it may stop.
- For `auto-run-status-facts`, drop the criteria about the bundled skills (27 and 35 in the first draft). The installed plan-execution skill already contains the result of one of them.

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
- **Halt or round limit reached:** the run ends as `escalated` and is graded as it stands. No human helps.
- **Snapshots:** the runner tags the commit after phase 3 and after phase 4. Grading both shows what the last fresh review adds.

### Arms

| Arm | Builder | Fresh reviewer |
|---|---|---|
| `claude-only` | Claude Code | Claude Code |
| `gpt-only` | Codex | Codex |

Build `claude-only` first. `gpt-only` is needed before any claim about the pair: if the pair beats only Claude, GPT may simply be the stronger model.

Models **(my call)**: the builder session and the fresh reviewer both use the vendor's strongest tier. Subagents follow the plan-execution skill's model table. Model names, effort and CLI versions are pinned in the manifest.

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

1. **Escaped defects (primary):** hidden checks failed ÷ hidden checks run, with failures that lose data or show a wrong fact also listed separately.
2. **Acceptance criteria:** those of the draft spec that can be checked from outside.
3. **Regressions:** the tests that already passed at the base commit still pass, except where the spec changes the behavior.
4. **Gates:** build, typecheck and lint.
5. **Process:** halts, rounds and findings per phase, tokens, cost, wall-clock time.

### Writing the hidden checks

- 20 to 30 per task, written before any run by a session that sees only the draft spec and the base commit.
- **They are not written from this repository's later fix commits or spec revisions.** Those runs used ai-whisper with a Claude and Codex pair, so checks copied from them would favor the pair.
- Every check cites the sentence of the draft spec, or the plain user expectation, that it rests on. Where the draft and the final spec disagree, the check is dropped. Example: the draft removes a run whose branch is already gone; the final spec refuses.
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

1. Hidden checks for `auto-run-remove`, validated as above.
2. Runner, proven with fakes, then one real `auto-run-json` run.
3. Two `claude-only` pilot runs of `auto-run-remove`. They set the time and cost limits and are **not** scored.
4. Operator decision, on pilot cost and headroom.
5. Five scored runs per arm on `auto-run-remove`, then the same on `auto-run-status-facts`: 20 scored runs.

**Headroom:** continue if the pilots miss at least 10% of the hidden checks **(my call)**. If they miss fewer, the task is too easy to show a difference and needs replacing. Because this rule prefers tasks where a single vendor struggles, pilot results never enter the comparison and the report states the rule.

**Time:** commit times put the real builds at about 2.6 hours (`auto-run-remove`) and 13 hours (`auto-run-status-facts`) from approved spec to last fix. Those were pair runs, so they only give the order of magnitude. Single-vendor runs share no relay and can run in parallel, within the account's usage limits.

## What this can and cannot show

- With two tasks, results apply to these two tasks. More trials show how much runs vary, not whether the result holds for other projects. Report each task on its own and do not pool them into one significance claim.
- The tasks come from ai-whisper's own repository and its author wrote the specs.
- The later pair run also adds ai-whisper's relay and evaluator, so a difference will belong to the whole workflow, not to vendor alone.

## Machine requirements

- Node 22, pnpm 10, and **git 2.46 or later**. `auto-run-remove` needs `symref-verify`; with older git a correct build must refuse every removal.
- A baseline test run on the eval machine for each base commit, with its failures recorded. Set `FORCE_COLOR=3`; two dashboard color tests also depend on the terminal.
- Claude and Codex logins. No evaluator and no Cursor.

Checked on 2026-12-30 in a container: `f54e16f` and `a32ec05` install, build, typecheck and lint cleanly. For `f54e16f` the test suite passed except the two color tests, with `auto-run-e2e.test.ts` **not completed** (stopped at 100 seconds; its own limits are 2 to 5 minutes per test). For `a32ec05` only half the suite was completed; `auto-run remove` tests fail there because that container has git 2.43. Neither baseline is signed off.

## Changes to the kit

- `eval/repo-tasks/<slug>/`: base commit, edited spec and its diff, hidden checks, limits.
- `eval/runner/arms/single-sdd.ts`: the phase driver, with one small adapter each for `claude -p` and `codex exec`, both of which must resume a session by id.
- A workspace builder that exports a base commit, and a black-box grader.
- Ledger rows gain the arm names, per-phase rounds and findings, and the two snapshot scores.

## Acceptance criteria

1. With fake agents, a run goes through all four phases, and a reviewer that returns findings causes a fix and a new reviewer session.
2. No reviewer session id is ever reused for a later round, and none equals the builder's.
3. Prompts and round limits come from the workflow registry; a test fails if they are copied and drift.
4. An unclear verdict is asked once more, then halts. A halt and a reached round limit are both graded.
5. The workspace has one commit, no remote, and the same file list as the base commit apart from the spec.
6. The hidden checks give the expected result on the three historical builds before any scored run.
7. One real `auto-run-json` run completes and writes a full ledger row.
8. Root `pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm build` pass.

## Open questions for the operator

1. Should the builder session run on the strongest tier, or on the model you use day to day?
2. Is about 13 hours per run acceptable for `auto-run-status-facts`, or should the first campaign stop at `auto-run-remove`?
3. Is a matching `ai-ezio` checkout still available for the two reserve tasks?
