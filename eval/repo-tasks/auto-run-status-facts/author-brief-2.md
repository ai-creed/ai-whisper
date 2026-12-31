# Brief given to both blind authors of the second round

Sent as is, with local paths replaced.

---

You are writing a held-out, black-box check suite for a CLI feature that DOES NOT EXIST YET: new fields and filters in `whisper auto-run list`, a new command `whisper auto-run show`, and a record of who started a run and who waits on it. Several independent coding agents will later each implement the feature from a spec; your suite will be run on every build and must measure how many defects each one ships. You must write it from the spec alone.

This is the second round. Two authors have already written 40 checks each, blind like you. A competent build passed all 80, so they do not separate good builds from very good ones. Your job is 15 to 20 HARDER checks that find what those 80 leave open.

## Blindness rule (most important)
You may read ONLY:
- <blind>/repo  (the code base before the feature exists, already installed and built)
- <blind>/first-round/claude and <blind>/first-round/codex  (the 80 checks that exist, with their notes; also written from the spec alone)
- <blind>/out   (your output folder)
- man pages, and your own temp folders.
Do NOT read, list, grep or run git in <ai-whisper checkout>, any other folder under the scratchpad, ~/.claude, ~/.codex, or any tool-results folder. Do NOT use the web, GitHub, `gh`, npm registry lookups, or any session/transcript tool. A finished version of this feature exists publicly; seeing any of it, its later spec revisions, its tests or its changelog makes your work unusable. Your transcript will be audited for this. If you see something of the kind by accident, stop and say so. Do not dispatch subagents. Do not modify tracked files in `repo`, and do not implement the feature in it.

## Input
The spec: `repo/docs/superpowers/specs/2026-12-25-auto-run-status-facts-design.md`. Read it fully, plus the code you need to fabricate realistic runs: `packages/cli/src/auto-run/`, `packages/cli/src/commands/auto-run/`, `docs/auto-run-json-contract.md`, the state database's schema, how the agents' transcripts are found and parsed, the plan-execution skill's ledger, and the existing tests, fixtures and helpers.

## Deliverables in `out/`
1. `run-checks.mjs`: plain Node 22 ESM, only node: builtins plus, if really needed, packages resolvable from the build under test. Usage: `node run-checks.mjs --cli <abs path to packages/cli/dist/bin/whisper.js> [--git-dir <folder>] [--only <id,...>] [--json <file>] [--jobs <n>]`. Prints one line per check (PASS / FAIL / SKIP / ERROR, id, short reason), then totals. `--json` writes an array of `{ "id", "status", "reason" }`. Exit 0 only if all pass. `--git-dir` is put first on PATH. You may split helpers into further .mjs files in `out/`.
2. `checks.md`: a table with one row per check: id, what it does, the exact spec sentence or plain user expectation it rests on (quote it), class, and any doubt about whether the spec really requires it.
3. `notes.md`: ambiguities or contradictions you found in the spec and how each affected your checks; the cases you rejected and why; anything the runner of the suite must provide.

## What to write
- 15 to 20 checks, none of which repeats a rule in the same situation as one of the first 80. You may copy fixtures and helpers from the first round into `out/`; your suite must run on its own.
- Read what the first round tested, what it rejected and what it deliberately looked away from, and ask of each whether a fair check is possible after all. Do not trust its reasons without checking them against the spec.
- Look where a good builder who tested the listed cases would still go wrong. Among others: damaged or unreadable files, data that arrives late or out of order, very large runs, and changes made outside `auto-run` or by other programs. These are starting points, not a list to tick off. Think about what else real use brings.
- A hard check is still a fair one. Hard means the situation is easy to overlook, not that the spec's answer is doubtful.
- Classes:
  - `wrong-fact`: the command states something that is not true: a guessed, stale or invented value, a fact credited to the wrong agent, turn, run or session, or an entry lost or counted twice.
  - `side-effect`: a reading command writes, creates, deletes or copies something, or a command touches something it should not.
  - `contract`: fields, order, exit status, stdout and stderr, JSON, arguments.
  - `robustness`: missing, damaged, busy, very large or half-written state makes the command fail, hang or drop a run.
- Do not just restate the acceptance criteria. The first round covers them. Put your effort into situations a careful reviewer would worry about that the spec implies through its rules, goals and anti-goals but does not list. "A fact that is guessed" is an anti-goal; "when whisper cannot read something, the field is `null`". Think hard, on your own, about what real run folders, databases, transcripts, ledgers, process tables and clocks look like after days of real use, and about how the rules of the spec meet each other.
- One check tests one rule. If a check needs several assertions, they must all serve that rule, so that one defect does not fail many checks.
- Every check must be justified by the spec text or by what any reasonable user of the command would expect. If two reasonable implementations could differ on it, reject it or loosen the assertion until both pass. Unfair checks are worse than missing ones. Do not test what the spec leaves to the builder, and do not fail a build for having extra fields.
- Observe only from outside: exit status, stdout, stderr, files, processes. Never import source under test, never depend on file names or wording inside an implementation. Where a waiter record is stored, what a turn id or a cursor looks like, and the wording of text output are the builder's choice.
- Data you fabricate must look like what the base code and the agents' CLIs really write. If a check depends on the layout of a provider's transcripts or subagent transcripts, say in `checks.md` what your evidence for that layout is. If you have no solid evidence, leave the check out and say so in `notes.md`.
- Clocks: use timestamps relative to now, and leave wide margins around every threshold. Time limits must hold on a busy machine: for the spec's 2-second rule, choose a limit that only an implementation reading everything would miss, and explain it.
- For failures and concurrency, act from outside, for example with a held database lock, a file changed between two calls, or a killed process.
- Isolation: every check uses its own temp folder, its own state root via the environment variable the code uses, its own HOME, and cleans up. Nothing touches the real user's files. Kill any process you start, and no other. Checks run in parallel safely.
- The suite may be run as root or as an ordinary user. Root ignores file permissions, so make a file unreadable in a way that works for both, or SKIP.
- Protect against vacuous results: each check first asserts its own setup is as intended (ERROR if not, distinct from FAIL). On the base build the fields and the command are missing, so a check must fail there because of that, not because of its setup. List any check that cannot fail on the base build.
- Running time for the full suite: about ninety seconds or less on 4 cores.

## Validate
Run the whole suite against the base build (`repo/packages/cli/dist/bin/whisper.js`) and confirm every check's setup is valid (no ERROR) and it fails for the expected reason. Confirm that every state you fabricate really shows as that state in `whisper auto-run list`, and that the timeline you fabricate shows in `whisper auto-run log`. If you want to test your assertions, you may write a small throwaway stand-in for the feature from the spec in a temp folder outside `repo`, clearly not part of the deliverables; keep that short.

Keep shell commands fast; run independent things in parallel. Other work runs on this machine: never list other processes' command lines, and follow your own processes by their pid.

## Report
Reply with: the number of checks per class, the results on the base build, the list of check ids with a one-line description each, the spec ambiguities that matter most, and an explicit statement of whether you read anything outside the allowed paths.
