# Plan-writing skill — design

Status: approved 2026-12-12

Workstream 3 of the superpowers replacement roadmap
(`~/.ai-pref-nsync/local-docs/ai-ecosystem/plans/2026-12-11-superpowers-replacement-roadmap.md`).

## Goal and why

Build a general skill, `writing-implementation-plans`, that writes and reviews implementation plans. ai-whisper bundles it, so its workflows can count on it, and the shared skill set in ai-skills carries a copy, so people without ai-whisper can use it alongside `shaping-specs`. It replaces `superpowers:writing-plans`, which reaches ai-whisper agents today only through the plugin's session-start hook. The SDD plan-writing prompts name no skill at all.

- **Hard goal:** a better plan, with correct instructions, so that a builder who follows it strictly produces fewer bugs and fewer code-review findings.
- **Soft goal:** fewer rounds of fix-and-review.

The plan format is carried over from the plugin. The changes come from an audit of the last ten SDD runs that had a plan-writing phase (9–10 December 2026, five projects, Codex as reviewer).

### What the audit found

- **Plan review.** The first plan review was rejected in all ten runs, and three runs needed a second fix round. The 26 findings were:

  | Kind | Findings |
  | --- | --- |
  | Test too weak to prove the spec requirement | 8 |
  | Command, call or claim that does not match the code | 7 |
  | Logic flaw in the planned design | 4 |
  | Plan narrows or contradicts the spec | 4 |
  | Spec requirement with no task | 3 |

  No finding was about format, structure or length.

- **Code review.** The same runs produced 35 code-review findings. Traced back into the plans:

  | Origin | First review of the build | Later rounds | Total |
  | --- | --- | --- | --- |
  | The plan told the builder to do it | 11 | 3 | 14 |
  | The plan was silent on a requirement | 2 | 1 | 3 |
  | The builder departed from a correct plan | 3 | 1 | 4 |
  | Below the level a plan specifies | 1 | 10 | 11 |
  | Not traced | 3 | 0 | 3 |

  On the first code review, 13 of the 17 traced findings were already in the plan. Each of those plans had passed plan review.

- **The 14 plan mistakes** were of two kinds:
  - **A weak, narrowed or loosened test (8).** For example, the spec said "exactly what has been played" and the plan specified "0.4 s forgiven at the ends" with a test asserting it.
  - **An interface or procedure that cannot be right (6).** For example: jobs matched to videos by question text with no job id; a map keyed by item id across sources; a value computed outside the lock that guards it; a copy-then-delete migration with no word on other writers.

- **The 3 silent cases** included two project rules from `AGENTS.md` (an end-to-end test, a README update) that the plan never carried.

Limits of the audit: ten runs over two days, one reviewer model, the reviewers' findings were not independently checked, and classifications by subagents were spot-checked only.

## Non-goals

- Changing the plan format beyond the additions named here. Task structure, step granularity and the length rule stay.
- Findings raised on fix-round code. Those go to workstream 5 (fix-phase prompts) and are recorded in the roadmap.
- Rewriting `ai-whisper-plan-execution` (workstream 4) or removing its `superpowers:` references (workstream 7).
- Wiring any workflow other than SDD's plan-writing phase.
- A backward transition from plan writing to spec refining. The workflow engine is not changed.
- Migrating existing plans. Plans in the old format keep working.

## Behavior

### The skill

One skill, `packages/cli/skills/writing-implementation-plans/`, serving two roles:

- **Writer:** turns an approved spec into a plan, and revises the plan after a review.
- **Reviewer:** checks a plan against its spec and the code, and reports findings.

`SKILL.md` says which part each role follows. The reviewer never rewrites the plan. The checks live in one reference file that both roles read, so the two cannot drift apart.

The skill names no `superpowers:` skill and does not depend on ai-cortex or local-docs paths. It is general: nothing in it names ai-whisper, and it works with no workflow present.

### Where it lives

- **Owner:** ai-whisper, at `packages/cli/skills/writing-implementation-plans/`. Every ai-whisper install includes it, so a workflow prompt that names it can count on it. The installer installs every folder under that directory; the `ai-whisper-` prefix is not required.
- **Shared set:** `~/Dev/ai-skills/skills/writing-implementation-plans/` holds a mirror, the same way ai-skills mirrors `authoring-skills` and `using-shakespii` from their owning repo. Changes are made in ai-whisper and copied to the mirror; the mirror is never edited directly.

### Two modes

- **Inside a workflow.** A handoff prompt from an autonomous workflow names the skill. The prompt stays authoritative for what to deliver, the plan path and the handback format. No human replies.
- **In a session.** The skill also answers direct requests such as "write a plan for this spec" or "review this plan". The plan goes where the user's instruction file says, otherwise `docs/plans/YYYY-MM-DD-<feature>.md`.

The format and the checks are the same in both modes. One rule differs, described under "Gaps and conflicts".

### Plan format

Carried over from the plugin unchanged:

- Header: title, Goal, Architecture, Tech Stack, Spec path, Global Constraints, Review Focus.
- File structure mapped before tasks; task right-sizing; one action per step.
- Each task: Files, Interfaces (Consumes / Produces), checkbox steps in test-first order, commit step.
- "What a step contains": a step is done when the builder can write exactly one reasonable thing from it.
- The proportion rule: a plan longer than the code it describes has written the code.

Removed:

- The header line "REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development…". The workflow prompt already names the executor, and nothing in ai-whisper reads this line.
- The "Execution Handoff" section. It asks a person to choose an execution method. In a session, the writer states the plan's path and stops.
- The "Announce at start" line and the worktree note.

Added:

1. **Coverage table**, after Review Focus. One row per spec requirement and per acceptance criterion:

   | Requirement | Task | Test | Rejects |
   | --- | --- | --- | --- |

   - *Requirement* quotes or cites the spec, using its own numbering where it has one.
   - *Task* and *Test* name the task and the test that prove it.
   - One row per claim that can be tested on its own. A spec bullet that holds three requirements gets three rows.
   - *Rejects* is filled for every requirement that uses a quantifier or exactness word. Examples, not a complete list: "every", "each", "all", "both", "same", "exactly", "only", "never", "at least", "no more than", "nothing else". It names a wrong implementation the test would fail, for example "checks one Download link and skips the rest".
   - A requirement proved by something other than a test (a manual check, a documentation change) says so in the Test column.
   - A row with no task, or a quantifier row with nothing in Rejects, is a defect in the plan.

2. **Plan decisions**, after the coverage table. One entry per place where the spec was silent and the writer chose: what was chosen and why. If there are none, the section says so in one line.

3. **Global Constraints** also carries project rules. The writer reads the project's instruction files (`AGENTS.md`, `CLAUDE.md` or similar) and copies in every rule that touches the files or the behavior this plan changes, such as a required end-to-end test or a documentation policy. Each such rule gets a task or a step that satisfies it.

### The checks

One list of nine checks, in `references/checks.md`. The writer runs it before handing back. The reviewer runs it on the plan.

1. **Coverage.** Every spec requirement and acceptance criterion has a row, a task and a proof.
2. **No narrowing.** The plan adds no tolerance, limit, subset or reinterpretation the spec does not state. A test asserts what the spec says, in the spec's exact values.
3. **Quantifiers.** For each quantifier or exactness requirement, the named test fails for the wrong implementation in the Rejects column.
4. **Spec test lists.** When the spec lists test cases, each case appears in the plan one for one. They are never summarised as "tests for the above".
5. **Claims about the code.** Everything the plan asserts about the existing code is checked against the code: commands, flags, file paths, function signatures, schemas, and test setup such as global mocks that would make a "real" test hollow.
6. **Interfaces.** For each interface the plan defines:
   - Can it represent every state the spec distinguishes?
   - What identifies each thing, and can two different things share a key?
   - How long must that identity stay valid: across a refetch, a restart, a save and load? Added 2026-12-12 at the user's request after an eval run in which the writer identified items by object reference. Not measured by an eval run.
   - Who else reads or writes the same state while this code runs, and what happens then? This covers locks, other processes and crash points.
7. **Project rules.** Each applicable rule from the project's instruction files is in Global Constraints and has a task or step.
8. **Plan decisions.** Each entry fills something the spec left open. An entry that overrides the spec is a narrowing; an entry that settles a contradiction is a conflict.
9. **Carried-over self-review.** Step scan, type consistency across tasks, Review Focus, proportion.

### Gaps and conflicts

- **A gap** is something the spec does not say. The writer decides, in line with the spec's intent, and records it under Plan decisions. The reviewer judges each entry.
- **A conflict** is a stated requirement that cannot be met as written: the spec contradicts itself, or the code makes the requirement impossible, so the spec would have to change. The test is whether any plan could satisfy the spec's words. If one could, it is not a conflict.
  - Inside a workflow, the writer does not write a plan around it. It writes no plan file. Its handback opens with CANNOT PROCEED, names the requirement, and says what the evidence shows, in two sentences or more.
  - On a fix round, the writer leaves the plan on disk as it is and hands back the same way.
  - In a session, the writer asks the user.
- The writer never resolves a conflict by quietly choosing one reading. A conflict filed as a gap is a finding for the reviewer. The reviewer reports it as a finding and does not escalate; the writer then answers the fix round with CANNOT PROCEED.
- Borderline cases (my calls):
  - The spec assumes a command, flag or function the code lacks. If the plan can add it and still meet the requirement, that is a gap: the plan adds a task and records it. If it cannot, that is a conflict.
  - An acceptance criterion that cannot be checked as worded is a gap: the writer picks a check and records it.
  - A requirement that needs more work than the spec seems to expect is neither. The plan does the work.

How the hard block actually halts a run: the phase's evaluator is a model that judges each handback, and it escalates when "the implementer is explicitly blocked". The bugfix and quick-task phases already rely on this with the same CANNOT PROCEED wording. The block is therefore as reliable as it is in those phases, and not guaranteed by code. This spec does not change the evaluator (my call).

### Revising after a review

On a fix round the writer applies the findings, re-runs the checks on every part it changed, and updates the coverage table and Plan decisions to match. A fix that needs the spec to change is a conflict.

### Review

- The reviewer reads the spec, the plan and the code the plan touches, then runs the checks.
- Each coverage row is a claim to verify, not evidence. The reviewer opens the named test and decides for itself whether it proves the requirement.
- A blocking finding ties to a check or to the spec. Style and taste are not findings.
- A finding names the plan location, what is wrong and what the spec or the code says.
- Inside a workflow, the handoff's review protocol decides the output format. In a session, findings are terse and standalone, issues first.
- In a session, a request to review a plan with no spec named gets one question: where the spec is. The reviewer does not review against the code alone.

### Wiring

In `packages/broker/src/runtime/workflow-registry.ts`, the SDD `plan-writing` phase:

- A guidance constant in the style of the existing ones ("Use the writing-implementation-plans skill to…") is attached to the kickoff, `implement`, `review` and `fix` templates. In the writer's templates it follows the task text. In the `review` template it comes before `WORKFLOW_REVIEW_PROTOCOL`, as the code-review guidance does.
- The kickoff, `implement` and `fix` templates gain the conflict rule: hand back CANNOT PROCEED when the spec cannot be met as written, and never plan around it. The wording follows the bugfix and quick-task phases.
- The `review` template keeps `WORKFLOW_REVIEW_PROTOCOL`. Its opening sentence changes from reviewing "against the spec's acceptance criteria" to reviewing against the spec and the code the plan touches, so that it does not limit the reviewer to the acceptance criteria (my call).
- Every template keeps its existing rules: no asking for confirmation, and the minimum reply length, which also applies to a CANNOT PROCEED handback.

The skill is registered wherever bundled skills are listed for install and version pinning.

## Decision log

| # | Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | Format | Carry over with improvements; redesign | Carry over with improvements | User. The audit found no finding about format, structure or length. |
| 2 | Fix-round findings | Handle here; hand to workstream 5 | Workstream 5, noted in the roadmap | User. No plan covers code the builder invents during a fix. |
| 3 | How the reviewer gets the checks | One skill for both roles; two skills; writer skill plus checklist inline in the review prompt; leave review as is | One skill for both roles | User. Fewest things that can drift between writing and review. Leaving review alone was rejected because plan review passed all 14 plan mistakes. |
| 4 | Showing coverage | Table in the plan; notes on each task; no trace; a separate coverage file | Table in the plan | User. An uncovered requirement shows as an empty row and a weak test as a row that cannot say what it rejects. A separate file was rejected because the workflow hands over one plan path. |
| 5 | Spec cannot be followed as written | Always decide and record; always stop; split by kind; send back to spec refining | Split: fill gaps and record them, hard-block on conflicts | User: "Hard block if the spec cannot be met and required to be changed, otherwise the writer adapts to fill in the gap." Sending back was rejected because the workflow has no backward transition. |
| 6 | Use outside a workflow | Workflow only; both; a second personal skill | Both | User: the plan should be useful in general. A second skill was rejected by the roadmap's decision against a separate plan path. |
| 7 | Where it lives and its name | Bundled as `ai-whisper-plan-writing`; personal skill in ai-skills that ai-whisper's prompts name; bundled under a general name; source in ai-skills with a vendored copy | Bundled in ai-whisper under the general name `writing-implementation-plans`, mirrored in ai-skills | User, 2026-12-12: a workflow run must be able to count on the skill, and people without ai-whisper who try the shared skill set must be able to use it with `shaping-specs`. Replaces my earlier call of `ai-whisper-plan-writing`. The mirror follows ai-skills' existing practice (my call on the mechanism). |
| 8 | Contents of the check list | — | The nine checks above | My call, drawn from the audit's finding classes. Check 6 was first ranked weakest and moved up after the trace showed it behind 6 of the 14 plan mistakes. |
| 9 | Sub-skill header line and Execution Handoff | Keep and repoint; remove | Remove both | My call. The prompt names the executor, nothing in ai-whisper reads the line, and no human is present to choose a method. |
| 10 | Scope of wiring | SDD plan-writing only; every phase that produces a plan | SDD plan-writing only | My call, following the roadmap's wording. |
| 11 | Fix rounds on the plan | Leave to workstream 5; cover in this skill | Cover: re-run checks on changed parts, update the table | My call. Plan fixes sometimes added new defects in the audit, and the fix step belongs to this phase. |
| 12 | Evals | Replay real specs; small fixtures built from the audited mistakes | Small fixtures | My call. Real specs do not fit the 300-second eval limit. |
| 13 | Default plan path in a session | `docs/plans/…`; `docs/superpowers/plans/…` | `docs/plans/YYYY-MM-DD-<feature>.md` unless the user's instruction file says otherwise | My call. The skill should not carry the plugin's name. |
| 14 | Making the hard block certain | Rely on the evaluator's existing judgment; change the evaluator to match CANNOT PROCEED in code | Rely on the existing judgment | My call. The bugfix and quick-task phases already depend on it, and an evaluator change is outside this workstream. Raised by the builder check. |

## Acceptance criteria

1. `packages/cli/skills/writing-implementation-plans/` exists with `SKILL.md`, `references/checks.md`, `evals/evals.json` and `evals/triggers.json`.
2. `shakespii lint` on the skill reports 0 errors and 0 warnings.
3. No file in the skill contains `superpowers`, `ai-cortex`, `local-docs` or `ai-whisper`.
4. `SKILL.md` contains the plan format with the coverage table, the Plan decisions section and the project-rules addition to Global Constraints. It does not contain the "REQUIRED SUB-SKILL" line or an Execution Handoff section.
5. The check list exists once, in `references/checks.md`, and both the writing and the review procedures point to it.
6. The four SDD plan-writing templates (kickoff, `implement`, `review`, `fix`) name the skill. The kickoff, `implement` and `fix` templates state the CANNOT PROCEED rule for spec conflicts.
7. A test with a faked evaluator, in the style of `test/auto-run-fake-evaluator.test.ts`, shows that an escalate verdict on a plan-writing handback halts the run and sends nothing to review. The test does not prove what the real evaluator decides; the conflict eval in criterion 8 covers the writer's side.
8. Writer evals pass. Each plants one trap from the audit, with any code it needs in a fixture directory under `evals/fixtures/`, and states what the plan must contain as expectations a grader can judge:
   - a quantifier requirement gets a Rejects entry and a test that fails the wrong implementation;
   - an "exactly" requirement is tested with no added tolerance;
   - a spec's listed test cases appear one for one;
   - a command or flag the spec assumes but the code lacks is caught and not written into the plan as if it existed;
   - a project rule in `AGENTS.md` appears in Global Constraints with a task;
   - a gap is filled and listed under Plan decisions;
   - a conflict produces CANNOT PROCEED and no plan;
   - an interface where two things could share a key gets a key that separates them.
9. Reviewer evals pass. Each hands over a plan with one known defect and checks that the review reports it and does not rewrite the plan:
   - a coverage row whose test does not prove the requirement;
   - a requirement with no row;
   - a tolerance the spec does not state;
   - a claim about the code that is false;
   - shared state updated with no word on other writers;
   - a conflict filed as a Plan decision.
   One further case hands over a sound plan and checks that it is approved with no blocking finding.
10. `evals/triggers.json` holds at least 16 queries, about half of them negatives. Trigger accuracy is at or above the 0.8 gate. The negatives include general planning requests ("plan my week"), requests to execute a plan, and requests to write a spec.
11. Tests that pin bundled skill versions and prompt wording are updated, and `pnpm test` passes in ai-whisper.
12. The roadmap's workstream 3 status is updated.
13. `~/Dev/ai-skills/skills/writing-implementation-plans/` is identical to the ai-whisper copy (`diff -r` prints nothing), lints clean there, and ai-skills' README and docs list it as a mirror owned by ai-whisper.

## Verification

- `shakespii lint packages/cli/skills/writing-implementation-plans --json` exits 0.
- `shakespii test packages/cli/skills/writing-implementation-plans --run` passes. This spends tokens and runs on Sonnet; ask the user before running it, and before the trigger run.
- `pnpm test` in `~/Dev/ai-whisper` passes.
- `grep -rn -i -E "superpowers|ai-cortex|local-docs|ai-whisper" packages/cli/skills/writing-implementation-plans` prints nothing.
- **Trial**, after the build: over the next SDD runs, compare with the audit's baseline. The first plan review was rejected in 10 of 10 runs, and 13 of 17 traced first code-review findings were already in the plan. The skill is working if first code-review findings that trace to the plan become rare. More plan-review findings at first is an acceptable result, because the reviewer is now looking for more.

## Left to the builder

- The wording of `SKILL.md` and its description, within the shakespii anatomy and lint rules.
- How the coverage table handles a spec with no numbered requirements, for example by section heading plus a short quote.
- The fixtures for the evals: small, paraphrased, with no project names, each fitting one eval run.
- The skill's starting version, and finding every place that lists or pins bundled skills. Start from `test/skill-version.test.ts`, `test/check-skill-version-bump.test.ts`, `test/cli-skills-build.test.ts`, `test/skill-install*.test.ts` and `test/readme-smoke.test.ts`, and check for a README table.
- The Review Focus rules and the other carried-over format text are copied into the skill in full. The skill cannot point at the plugin's file.
- A suggested split of the build, each part approved before it starts: (1) the skill directory with its evals; (2) the registry wiring and its tests; (3) version pins, install lists and the roadmap; (4) the mirror in ai-skills, after the evals pass.
- This spec replaces the authoring-skills interview. Its behavior is fixed; only wording is open.
- Whether the guidance constant is one string for all four templates or one per role.
- The build itself follows the user's standing rules: describe the approach and wait for approval, split work that touches more than three files, build through authoring-skills, test first where code changes, and no `Co-Authored-By` trailer.
