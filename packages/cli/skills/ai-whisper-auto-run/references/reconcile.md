# Reconcile

Part of ai-whisper-auto-run.

### 6. Reconcile

At the start of a session in a repo with auto-runs, and every time you wake
for any reason, run once:

```bash
whisper auto-run list --since 7d
```

The flag is there because older ended runs are not this session's concern, and
a live run always shows however old it is, so a run parked ten days ago is
still listed.

`list` shows the runs of every repo on the machine. Scope it to the repo you
are working in: the git top-level of the folder the session started in. A run
is yours when its worktree path is inside that repo. Act only on yours, unless
the operator has explicitly asked for more ("all runs", or a run or repo by
name). For any other repo's run, start no `wait` and do not restart, resume
or park it; another session may be supervising it. At most, mention it in one
line.

For each unfinished run of yours that is not `parked`, make sure a `wait` is in the
background; start one if not. For parked runs start nothing. Mention parked
runs you inherited (ones you did not park) once, one line each, the first time
you report. This holds for a run parked on a halt and for a run parked after
its two restarts alike: no `wait`, no repeat wakeup. A run stops being parked
only when the operator acts on it: `resume` (parked on a halt), their own
`restart` (parked after two restarts; you never restart it) or `stop`. After a
`resume` or a `restart` it shows as unfinished and not `parked`, so start a
new backgrounded `wait` for it. After `stop` it is `canceled`, not resumable.
Do not poll `list` in a loop; it is for reconciling, not waiting.

### 5. Pass on an operator decision

When the operator answers about a parked run, pass it on:

```bash
whisper auto-run resume <run> --by operator --message "<the operator's decision>"
```

It needs no `--reason` and does not count against the cap. `resume` only
works on a run parked on a halt. For a run parked as canceled, as
setup_failed, or after its two restarts, the operator's options are
`whisper auto-run stop <run>`, a fresh `whisper auto-run start`, or (after two
restarts) their own `restart`. Use `--by operator`
only to pass on a decision the operator actually gave in this conversation.
Never use it to get past the judgement cap or to skip writing a reason; if you
made the call yourself, it is a judgement resume or a park. After it, start a
new backgrounded `wait`.
