# Slug helper spec

## Behaviour

- `slugify(text)` returns the text lowercased, with each run of
  non-alphanumeric characters replaced by one hyphen and no leading or
  trailing hyphen.

## Acceptance criteria

- AC1: `slugify("Hello,  World!")` returns `hello-world`.
- AC2: The docs site, signed in as an administrator, serves the page for the
  slug `hello-world`.
