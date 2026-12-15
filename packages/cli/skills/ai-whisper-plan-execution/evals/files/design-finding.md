# Code-review findings for the article slug build

Reviewed head: 5d6e7f8. Plan: design-plan.md. Spec: design-spec.md.

1. Important, `src/slug.ts`: the spec requires "No two titles in the Examples
   table map to the same slug", but `slugify("C++ guide")` and
   `slugify("C# guide")` both give `c-guide`. The plan's Coverage table has no
   row for that requirement. Keeping the two titles apart changes the slug
   format: symbols could be spelled out as words (`c-plus-plus-guide`,
   `c-sharp-guide`) or a suffix could be added (`c-guide-2b2b`, `c-guide-23`).
   The spec's Open questions say how symbols are written is not decided, and
   the plan makes no choice either.
