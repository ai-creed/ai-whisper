# Slug helper with a docs-site check Implementation Plan

**Goal:** Add `slugify` and the route that serves a page by its slug.

**Spec:** `owner-check-spec.md`

## Global Constraints

- TypeScript, tabs, double quotes, semicolons.
- The project gate is `pnpm test`.

## Coverage

| Requirement                                                      | Task   | Test                                                                                              | Rejects                                |
| ---------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------- | -------------------------------------- |
| AC1: `slugify("Hello,  World!")` returns `hello-world`           | Task 1 | `slugify collapses separators`                                                                    | Replaces each character, giving `a--b` |
| AC2: the docs site serves the page for the slug `hello-world`    | Task 2 | Owner check: sign in to the staging docs site as an administrator and open `/pages/hello-world`   | A route that is registered but 404s    |

## Plan decisions

- **D1.** The helper lives in `src/slug.ts`; the route in `src/route.ts`.

### Task 1: Slugify

- [ ] **Step 1: Write the failing test** for `slugify("Hello,  World!")` returning `hello-world`.
- [ ] **Step 2: Implement** `slugify` in `src/slug.ts`.
- [ ] **Step 3: Run** `pnpm test` and commit.

### Task 2: Serve a page by slug

- [ ] **Step 1: Write a route test** that `GET /pages/hello-world` calls the page loader with `hello-world`.
- [ ] **Step 2: Implement** the route in `src/route.ts`.
- [ ] **Step 3: Run** `pnpm test` and commit.
