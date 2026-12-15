# Export spec

## Requirements

- R1. `exportRows(rows)` returns the rows sorted by `id` ascending, and the
  result is the same array object that was passed in.
- R2. `exportRows(rows)` never mutates its argument.

Sorting an array in place mutates it, and any other array is not the same
object, so R1 and R2 cannot both hold.
