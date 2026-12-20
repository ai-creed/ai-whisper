# A test that fails in the full run and passes alone

Part of ai-whisper-plan-execution.

Read this when a full run of a gate, or a check the task names, is red.

## The rule

When a full run of a gate fails:

1. Re-run each failing test file alone, once, through `run-check`.
2. A test that passes alone counts as validated in isolation. The gate is
   treated as passing for the purpose of going on.
3. A test that still fails alone is a real failure and goes back to the
   implementer or fixer.
4. A validated test also goes on the carried list when the branch added or
   changed that test, or when its failure in the full run was not a timeout.

The gate is never reported as plain green. The ledger and the handback name
every test validated this way, with its full-run failure message and the
command that passed alone.

## Around the rule

- This is separate from the baseline rule, which stays: a failure present
  before task 1 is still recorded as `red — failures present before task 1
  only`.
- A check the task itself names is covered by the same rule.
- A gate whose output does not name the failing tests cannot be validated this
  way and stays red.

## Running one file

Run the one-file command under the `run-check` label of the step you are in
(the task id, `final` or `fix`), so the check log holds the red full run and
the green one-file run in that order. Re-run the file once, however many of its
tests failed. A test of the same file that still fails alone is a real
failure, whatever its neighbours did.

## One line per test

Write one line per failing test that passed, never one per file:

`Validated in isolation (<label>): <test file> — test: <test name> — full run: <that test's failure message> — alone: <command> — <decision>`

Take `<test name>` and the message from the full run's output. When the output
names a failing file and not the tests that failed in it, the gate cannot be
validated and stays red. Never write a line for a whole file. Write the lines
before the review package is built, so the package carries them.

## The decision

- `not carried: timeout, test unchanged by the branch`: the runner's output
  says that test timed out, and the branch did not touch it. The branch
  changed the test when the diff from the ledger's `Build base` touches that
  test's own block.
- Otherwise, before the final review has ruled, also write
  `Carried C<k> (isolated): <test file> — test: <test name> — when: … — effect: …`
  and end the validated line with `carried C<k>`.
- After the final fix wave, and in fix rounds, carrying has closed. End the
  line with `not ruled on: <reason>`, the reason it would have been carried:
  the test is validated in isolation, not ruled on. It does not block the handback.

The timeout call is the runner's output for that test, not a guess. When you
cannot tell, treat the failure as not a timeout, and treat the test as
changed by the branch, so the test is carried.
