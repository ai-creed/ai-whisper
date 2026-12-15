# Slug helper spec

## Behaviour

- `slugify(text)` returns the text lowercased, with
  each run of non-alphanumeric characters replaced by one hyphen
  and no leading or trailing hyphen.
- `slugify("")` throws a `RangeError`. "Empty input is an error."

## Out of scope

- Slugs longer than 200 characters.
