# Token store spec

## Requirements

- Session tokens are stored hashed with SHA-256. A stored value never equals the
  token itself.
- `findSession(token)` hashes the token and looks the hash up.
- `dropSession(token)` removes the session and returns `true`, or returns
  `false` when there was none.
- `countSessions()` returns the number of stored sessions.
