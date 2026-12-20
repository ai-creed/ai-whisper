# Handling a Report That Isn't DONE

Part of ai-whisper-plan-execution. Ported from the superpowers project
(subagent-driven-development v7.0.2, MIT; see LICENSE-superpowers).

**DONE_WITH_CONCERNS:** The implementer completed the work but flagged doubts. Read the concerns before proceeding. If the concerns are about correctness or scope, address them before review. If they're observations (e.g., "this file is getting large"), note them and proceed to review.

**NEEDS_CONTEXT:** The implementer needs information that wasn't provided. Provide the missing context and re-dispatch.

**BLOCKED on an operational stop:** A BLOCKED report that names an operational stop is not retried, re-dispatched with more context, or done by the controller. You stop under the operational stops in SKILL.md and report the action, the plan task and step that call for it, and the commits so far, in the stop handback, opening `CANNOT PROCEED`, that SKILL.md's "Workflow-only rules" define. Nothing resumes until that is answered.

**BLOCKED on a step only the owner can do:** A BLOCKED report that names such a step, one the plan did not mark as an owner check, is not a stop and is not retried: ledger it as SKILL.md's "Workflow-only rules" say under Owner checks, with the report's evidence, and go on unless the rest of the plan depends on the step.

**BLOCKED:** The implementer cannot complete the task. Assess the blocker:
1. If it's a context problem, provide more context and re-dispatch with the same model
2. If the task requires more reasoning, re-dispatch with a more capable model
3. If the task is too large, dispatch it in smaller pieces, each with its own review
4. If the plan itself is wrong, rule on the correction, ledger it (and, when the ruling goes against the plan's text, add it to Departures from the plan), and re-dispatch with the ruling carried in the dispatch

**Never** ignore an escalation or force the same model to retry without changes. If the implementer said it's stuck, something needs to change.

## Every report, whatever its status

- A report or a review that says it could not read the spec is a failed dispatch, whatever status it reports: do not act on it. Dispatch again with the spec's absolute path. If the second implementer also cannot read the spec, do the task yourself, write its report file, and disclose it; the task still gets its review. If the second reviewer also cannot, review the package yourself as a separate pass and say so in the report.
- When an implementer reports DONE or DONE_WITH_CONCERNS, copy every entry of the report's Departures section into the ledger's Departures from the plan list before running the checks. Each entry has four fields: the plan task and step, the spec requirement, what was built instead, and who decided. The "who decided" field is controller ruling: you check the departure against the spec and own it by recording it. Also copy each Skipped steps entry as a `Task <N>: skipped — …` line.
- A departure the reviewer finds that the report does not list is added to the same list, decided by reviewer finding.
