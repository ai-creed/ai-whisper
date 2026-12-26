# Ledger line types

Part of ai-whisper-plan-execution.

The ledger is `<workspace>/progress.md`: a title line, `## Departures from the
plan` (list items), then `## Log` (one line each, not list items). Fields in a
line are separated by ` — ` (space, em dash, space). `scripts/handback` reads
the lines below by their literal prefix, so write them exactly. The ids `C<k>`
and `F<i>` are given by the controller in the order written and never reused.
The report it prints has these sections, each present with "None." when empty:
Tasks, Departures from the plan, Rulings, Carried items (each with its final
ruling), Tests validated in isolation, Gates red from the baseline, Owner
checks outstanding, Minor findings, Fix rounds.

## Creating the ledger

The first line is `# Plan-execution ledger — plan: <plan file path>`, then
`## Departures from the plan`, then `## Log` with `Build base: <sha>` for
`HEAD`.

## Lines the controller writes

| Line | Who writes it, and when |
| --- | --- |
| `Build base: <sha>` | the controller, at setup |
| `Baseline: <command> — green` or `— red: <failure>; <failure>` | the controller, after the baseline run |
| `Task <N>: base <sha>` | the controller, before dispatching a task's implementer |
| `Task <N>: complete (commits <base7>..<head7>, review clean)` | the controller, when a task's review is clean |
| `Task <N>: minor (deferred): <one-liner>` (also `Final: minor (deferred): …` and `Fix round <K>: minor (deferred): …`) | the controller, for a minor review finding it does not fix: a task's review, the fix wave's re-review, a fix round's fix-diff review |
| `Task <N>: gate red — failures present before task 1 only — <command> — <failures>` (also `Final:` and `Fix:`) | the controller, for a gate excused under the baseline rule |
| any line containing `Ruling:` | the controller, for each decision it took on the workflow's behalf |
| `Carried C<k> (Task <N>): <finding> — when: <condition> — effect: <what goes wrong>` | the controller, when a per-task review or re-review carries an item |
| `Carried C<k> (Task <N>, parked): <finding> — when: <condition> — effect: <what goes wrong>` | the controller, when a finding is parked at the fix-loop cap |
| `Carried C<k> (isolated): <test file> — test: <test name> — when: <condition> — effect: <what goes wrong>` | the controller, one line per test validated in isolation that must be carried |
| `Final ruling C<k>: fix now` or `Final ruling C<k>: left — <reason>` | the controller, when the final review rules on a carried item |
| `Validated in isolation (<label>): <test file> — test: <test name> — full run: <that test's failure message> — alone: <command> — <decision>` | the controller, one line per failing test that passed alone |
| `Owner check: <criterion> — run: <what the owner runs> — expect: <what they should see>` | the controller, for a Coverage row marked as an owner check |
| `Owner check (not foreseen): <step> — evidence: <evidence>` | the controller, for a step the plan did not foresee that only the owner can do |
| `Fix round <K>: base <sha>` | the controller, when a fix round starts |
| `Fix round <K>: finding F<i>: <one-liner> — confirmed — <file:line>` or `… — disputed — <reason>` | the controller, from the fixer's verdicts |
| `Fix round <K>: ruling F<i>: upheld — <reason>` or `… rejected — <reason>` | the controller, ruling on a disputed finding |
| `Fix round <K>: commits <a7>..<b7>` | the controller, after the fixer commits |

`whisper auto-run list` also reads the `Task <N>: complete (` and `Task <N>: base ` lines by their literal prefix to report task progress, so a change to either format has a second reader.

The `Departures from the plan` list holds one item per departure, in the four
fields of the implementer's report.

## Notes on the formats

- `<label>` in `Validated in isolation (<label>): ` is the `run-check` label: a
  task id, `final` or `fix`. It is in the prefix so the scripts select lines by
  the literal prefix and never split the free text, which may itself contain
  ` — `.
- `<test name>` is the runner's name for the test. There is no whole-file form.
- `<decision>` is always present and is one of `not carried: timeout, test
  unchanged by the branch`, `carried C<k>` or `not ruled on: <reason>`.
- A line is classified by its prefix first; only a line that matches none of
  the prefixes above is tested for `Ruling:`, so a finding that quotes the
  word is not reported as a ruling.
