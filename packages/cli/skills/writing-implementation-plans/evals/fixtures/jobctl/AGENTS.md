# jobctl — rules for agents

- Tests run with `npm test` (Node's built-in runner). There is no other test script.
- Any change to what a command prints must update the command table in `docs/cli.md` in the same change.
- Any new flag needs an end-to-end test in `cli.test.js` that runs the real `cli.js` as a child process. A unit test of a helper does not count.
- No new runtime dependencies.
