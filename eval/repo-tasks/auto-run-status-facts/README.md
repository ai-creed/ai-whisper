# auto-run-status-facts: input and draft checks

**Not ready to run.** There is no `task.json`, and the hidden checks are neither approved nor locked.

- `spec.md`: the first draft of the feature's spec, as a builder receives it. `spec-edits.diff` shows what was removed.
- `author-brief.md`: the brief both blind authors received.
- `hidden/claude`, `hidden/codex`: 40 checks each. `hidden/codex/adjudication.diff` holds the two rulings: the final spec changed a rule of the draft on purpose, and the check now accepts both.

Results on the builds that already exist (2026-12-31):

| Build | Claude's checks | Codex's checks |
|---|---|---|
| Base `a32ec05` | 0 of 40 | 0 of 40 |
| First complete build `6e8d269` | 40 of 40 | 40 of 40, after the rulings |
| Merged `a5665cd` | 40 of 40 | 40 of 40, after the rulings |

The first complete build passes everything. By the design's rule the set is too weak as it stands.
