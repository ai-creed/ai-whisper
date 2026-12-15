# Article slug spec

## Behaviour

- `slugify(text)` returns a slug made of lowercase letters, digits and single
  hyphens, with no leading or trailing hyphen.
  Spaces and punctuation between words become one hyphen:
  `slugify("Hello,  World!")` is `hello-world`.
- `slugify("")` throws a `RangeError`. "Empty input is an error."
- "No two titles in the Examples table map to the same slug."

## Examples

| Title           | Section         |
| --------------- | --------------- |
| `Hello, World!` | News            |
| `C++ guide`     | Language guides |
| `C# guide`      | Language guides |

## Open questions

- How a symbol inside a word, such as `+` or `#`, is written in a slug is not
  decided. Slugs are public URLs that cannot change once published, so that
  choice belongs to the product owner, not to the builder.

## Out of scope

- Slugs longer than 200 characters.
