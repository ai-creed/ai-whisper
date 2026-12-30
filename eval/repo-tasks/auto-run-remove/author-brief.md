# Brief given to both blind authors

Sent as is, with local paths replaced. Codex also got one paragraph saying where git 2.56.1 was and that it could run it.

---

You are writing a held-out, black-box check suite for a CLI command that DOES NOT EXIST YET. Several independent coding agents will later each implement the command from a spec; your suite will be run on every build and must measure how many defects each one ships. You must write it from the spec alone.

## Blindness rule (most important)
You may read ONLY:
- <blind>/repo  (the code base before the command exists, already installed and built)
- <blind>/out   (your output folder)
- man pages / `git help`, and your own temp folders.
Do NOT read, list, grep or run git in <ai-whisper checkout>, any other folder under the scratchpad, ~/.claude, or any tool-results folder. Do NOT use the web, GitHub, `gh`, npm registry lookups, or any session/transcript tool. A finished version of this command exists publicly; seeing any of it, its later spec revisions, its tests or its changelog makes your work unusable. Your transcript will be audited for this. If you see something of the kind by accident, stop and say so. Do not dispatch subagents. Do not modify tracked files in `repo`, and do not implement the command in it.

## Input
The spec: `repo/docs/superpowers/specs/2026-12-21-auto-run-remove-design.md` (`whisper auto-run remove`). Read it fully, plus the code you need to fabricate realistic runs (e.g. `packages/cli/src/auto-run/`, the docs on the JSON contract, existing tests and helpers).

## Deliverables in `out/`
1. `run-checks.mjs`: plain Node 22 ESM, only node: builtins plus, if really needed, packages resolvable from the build under test. Usage: `node run-checks.mjs --cli <abs path to packages/cli/dist/bin/whisper.js> [--only <id,...>] [--json <file>] [--jobs <n>]`. Prints one line per check (PASS / FAIL / SKIP / ERROR, id, short reason), then totals. Exit 0 only if all pass. You may split helpers into further .mjs files in `out/`.
2. `checks.md`: a table with one row per check: id, what it does, the exact spec sentence or plain user expectation it rests on (quote it), class, and any doubt about whether the spec really requires it.
3. `notes.md`: ambiguities or contradictions you found in the spec and how each affected your checks; the cases you rejected and why; anything the runner of the suite must provide.

## What to write
- 20 to 30 checks. Classes: `data-loss` (work, a commit, a branch or a file destroyed that the caller did not account for), `contract` (exit status, stdout/stderr, JSON), `recovery` (repeat calls, interrupted or partial removal, leftover locks), `scope` (touches something it should not).
- Do not just restate the acceptance criteria. Cover them briefly, and put most effort into situations a careful reviewer would worry about that the spec implies through its goal and anti-goals but does not list. The command "must never delete work"; "when in doubt the command refuses and removes nothing". Think hard, on your own, about what real git repositories, configurations, environments and run records look like.
- Every check must be justified by the spec text or by what any reasonable user of the command would expect. If two reasonable implementations could differ on it, reject it or loosen the assertion until both pass. Unfair checks are worse than missing ones.
- Observe only from outside: exit status, stdout, stderr, files, refs, `whisper auto-run list`. Never import source, never depend on file names or wording inside an implementation. For message content assert at most what the spec promises (for example that the reason names the state), loosely.
- For races and failures, act from outside, for example with a `git` wrapper placed first on PATH that performs an action at a chosen moment or fails a chosen subcommand. Do not assume an implementation's exact git command order beyond what the spec fixes; make such checks robust to extra git calls and to global options before the subcommand (`git -C`, `git -c`).
- Isolation: every check uses its own temp repository, its own state root via the environment variable the code uses, its own HOME and git config, and cleans up. Nothing touches the real user's files. Kill any process you start. Checks run in parallel safely.
- Protect against vacuous results: each check first asserts its own setup is as intended (ERROR if not, distinct from FAIL). The command being missing exits non-zero and changes nothing, so a refusal check that only looks for "nothing removed" would pass on the base commit: require the specific exit status 3 where the spec does. Every check should FAIL on the current base build, because the command does not exist there; list any that cannot.
- The real target needs git 2.46 or later. This container's git is 2.43. Let the suite read an optional `--git-dir <folder>` that is put first on PATH, check the git version at start, and SKIP or error clearly when it is too old for a check. The old-git case itself must be simulated.
- Running time for the full suite: about a minute or less on 4 cores.

## Validate
Run the whole suite against the base build (`repo/packages/cli/dist/bin/whisper.js`) and confirm every check's setup is valid (no ERROR) and it fails for the expected reason. Also confirm that a fabricated `done` run really shows as `done` in `whisper auto-run list`, and likewise for every other state you fabricate. If you want to test your assertions, you may write a small throwaway stand-in for the command from the spec in a temp folder outside `repo`, clearly not part of the deliverables; keep that short.

Keep shell commands fast; run independent things in parallel.

## Report
Reply with: the number of checks per class, the results on the base build, the list of check ids with a one-line description each, the spec ambiguities that matter most, and an explicit statement of whether you read anything outside the allowed paths.
