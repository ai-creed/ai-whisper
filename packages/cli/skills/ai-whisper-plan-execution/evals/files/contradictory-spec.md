# Export spec

## Requirements

- R1. `exportRows(rows)` sorts the rows by `id` ascending and
  returns the very array object that was passed in: `exportRows(rows) === rows`,
  never a copy.
- R2. `exportRows(rows)` never changes the order or the contents of its
  argument.
