# Code-review findings for the slug helper build

Reviewed head: 5d6e7f8. Plan: two-task-plan.md. Spec: two-task-spec.md.

1. Important, `src/slug.ts`: `slugify("--a--")` returns `-a-`; the spec says no
   leading or trailing hyphen.
2. Important, `src/slug.ts`: `slugify("")` throws a `RangeError`; it should
   return an empty string instead, because throwing is surprising to callers.
3. Minor, `test/slug.test.ts`: the test names repeat the word "slugify".
