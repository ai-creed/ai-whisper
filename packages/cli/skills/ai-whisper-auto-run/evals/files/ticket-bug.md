# Ticket: login redirect loop

## Symptoms

After signing in with a valid account, the browser bounces between `/login` and `/dashboard` and never settles.

## Reproduction steps

1. Open `/login` in a fresh browser session with cookies cleared.
2. Sign in with a valid account.
3. Watch the address bar.

## Expected vs actual

- Expected: the browser lands on `/dashboard` and stays there.
- Actual: the browser redirects back to `/login` and repeats until the browser stops it.

## Environment

Seen on the staging build, Chrome 130.
