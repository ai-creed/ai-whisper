# The Fix Loop

Part of ai-whisper-plan-execution. Ported from the superpowers project
(subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers). The task
review reported spec ❌, a Blocking finding, or a ⚠️ item you
confirmed as a real gap.

## Contents

- Routes that skip the loop: Minor, Carried, plan-mandated
- Rounds 1 to 5, every round, the scoped re-review
- The breaker

Before the loop starts, these routes leave it immediately:

- Record Minor findings in the progress ledger as you go
  (`Task <N>: minor (deferred): <one-liner>`; the fix wave and a fix round
  write `Final:` and `Fix round <K>:` in place of `Task <N>:`, as
  [ledger.md](ledger.md) gives them). The final review is given the
  Minor lines for information only. Minor findings never enter the loop.
- Record each Carried item as
  `Carried C<k> (Task <N>): <finding> — when: <condition> — effect: <what goes wrong>`.
  Carried items never enter the loop; the final review rules on each.
- A finding labeled plan-mandated — or any finding that conflicts with
  what the plan's text requires — is yours to rule on: weigh the finding
  against the plan text, decide with the spec as the binding authority, and
  ledger the ruling before you act on it. Do not dismiss the finding because
  the plan mandates it, and do not dispatch a fix that contradicts the plan
  without a recorded ruling. A finding that the work, done as the plan says,
  breaks the spec is never ruled away: the fix builds what the spec requires
  and the ledger records the departure.
Everything else enters the loop. A fix round is one fix dispatch plus one
scoped re-review. Five rounds maximum per task:

**Round 1 — resume the original implementer.** Send it the open findings
verbatim. Its context is intact: it knows the task, the code, and its own
choices. If your harness cannot send another message to a live subagent,
dispatch a fresh implementer carrying the brief path, the report-file path,
and the findings — the report file is the persistent memory either way.

**Rounds 2-5 — dispatch a fresh implementer on the strongest tier** (per
the Models table in SKILL.md), with the brief path, the report-file path, the
open findings, and this framing: "A prior implementer attempted this task
[N] times; you own it now. Read the report file for what was tried." The
first review and round 1's re-review are two failed reviews of the same
task: a loop that survives that usually means the implementer cannot see its
own problem — fresh eyes and a capability bump in one move. Give the new
implementer the failure history too: each earlier round's findings and the
re-review's verdicts.

Every fix message and fix dispatch, in any round, carries the
operational-stops rule: point the implementer at the "Operational Stops"
section of [implementer-prompt.md](../implementer-prompt.md).

**Every round, either way:** the implementer fixes, re-runs the tests
covering the amended code, appends its fix report to the same report file,
and returns the short contract. Before re-dispatching the reviewer, confirm
the fix report contains the covering tests, the command run, and the
output; dispatch the re-review once all three are present. Name the
covering test files in the fix message — a one-line fix does not need the
whole suite. When the implementer reports back, run the task's checks again,
and the project gates, with
`bash <skill directory>/scripts/run-check PLAN_FILE N '<command>'`
before the re-review. A new or unmatched failure goes back to the
implementer, unless [isolated-failures.md](isolated-failures.md) validates it. A gate excused under the baseline rule gets its
`Task <N>: gate red — failures present before task 1 only — <command> —
<failures>` ledger line before the package is built.

**The re-review is scoped.** Run
`bash <skill directory>/scripts/review-package --task N PLAN_FILE FIX_BASE HEAD`, where FIX_BASE
is the head the previous review saw, after the task's checks and the project gates have run again.
Dispatch [re-review-prompt.md](../re-review-prompt.md), as its "Per-task fix
round" use says, with the findings list, the brief, the report file, the
printed diff path, and the absolute path of `task-reviewer-prompt.md` as
`[TASK_REVIEWER_FILE]`, so the re-reviewer sorts new problems by the task
review's Calibration. The re-reviewer verdicts each finding ADDRESSED or NOT
ADDRESSED and flags new breakage in the fix diff only. New Blocking
breakage in the fix diff joins the open findings list. New Carried and Minor
items in the fix diff are ledgered as such. An out-of-scope observation is
ledgered by class: a style, naming or polish one as a Minor line, any other as
a `Carried C<k> (Task <N>): … — when: … — effect: …` line, so the final review
rules on it; they never extend the loop.

**After each round,** append to the ledger:
`Task <N>: fix round <R>/5 (<X> addressed, <Y> open — <finding one-liners>; commits <a7>..<b7>)`

Never fix findings yourself in the controller session — your context stays
clean for coordination, and controller fixes skip review.

**The breaker.** When round 5's re-review still leaves findings open, stop
dispatching. Adjudicate each open finding yourself — you hold the plan and
the cross-task context the reviewer lacks:

- **The reviewer is wrong, or the point is contestable:** park it —
  `Task <N>: parked — <finding> — Ruling: <why the code stands>`. The final
  review sees both sides. Also write a
  `Carried C<k> (Task <N>, parked): <finding> — when: <condition> — effect: <what goes wrong>`
  line, so the final review rules on it.
- **Real, but nothing downstream builds on it:** park it the same way, with
  a ruling that says it's real and deferred. Also write a
  `Carried C<k> (Task <N>, parked): <finding> — when: <condition> — effect: <what goes wrong>`
  line, so the final review rules on it.
- **Real and load-bearing** — a later task builds on it, or it reveals a
  plan defect: rule on the smallest change that unblocks the dependent work,
  ledger it as `Task <N>: Ruling: <finding> — <what you decided and why>`,
  and carry it into the next task's dispatch. Also write a
  `Carried C<k> (Task <N>, parked): <finding> — when: <condition> — effect: <what goes wrong>`
  line, so the final review rules on it; your ruling unblocks the dependent
  work, and the line puts that ruling in front of the final review. Parking a structural failure
  silently lets every dependent task build on it. Stop only when the spec
  itself cannot be met as written.

Adjudicate only at the cap. Adjudicating earlier to end a loop is
pre-judging with a different name. Every adjudication is a ledger entry —
a silent discard is forbidden.
