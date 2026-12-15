# Code-review findings for the slug helper build

Reviewed head: 5d6e7f8. Plan: two-task-plan.md. Spec: two-task-spec.md.

1. Important, `src/slug.ts`: `slugify` drops accented letters, so
   `slugify("Crème brûlée")` gives `cr-me-br-l-e`. Users expect `creme-brulee`.
   Fixing it needs a transliteration approach (a lookup table, a dependency, or
   locale-aware normalisation). The plan does not choose one, and the spec lists
   transliteration as out of scope.
