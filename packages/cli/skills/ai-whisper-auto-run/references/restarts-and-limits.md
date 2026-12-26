# Restarts and usage limits

Part of ai-whisper-auto-run.

**Restarting a lost or stalled pair.** Restart is mechanical and does not
count against the judgement cap, but a run gets at most two restarts. Count
them first: every restart the run has had appears as an `[ai-whisper] restart`
line in `whisper auto-run log <run>`, and the restart command itself prints
the new count (`Restarted auto-run <name> (restart <k>).`). Fewer than two so
far:

```bash
whisper auto-run restart <run>
```

then start a new backgrounded `whisper auto-run wait <run>` and tell the
operator in one line. Two already: do not restart; park the run with a reason
saying the pair was lost or stalled again after two restarts. If `restart`
refuses (for example because the run's collab is no longer active), park the
run and put the refusal in your `--reason`.

A `pair_lost` detail of the form `halted: <reason>` means the workflow had
already halted before the pair was lost. Restart it all the same: the restart
leaves that halt in place, and the next `wait` after the restart reports it as
`halted` with the same reason. Judge it then (section 3). The exception is a
run that was in a limit wait: the restart resumes it.

**Usage limits are the host's job.** When an agent hits a provider usage
limit, the run's host pauses the workflow, waits for the reset and resumes it;
the agent continues by itself. While it waits,
`whisper auto-run list --since 7d` shows the run as `limit_wait`, the timeline
shows `[ai-whisper] limit wait: …`, and `wait` keeps waiting: it does not
report the wait as a halt, a stall or a lost pair. Do nothing during a limit wait: do not resume, restart or park the run,
and keep its backgrounded `wait`. `resume` refuses a run in a limit wait.

A `wait` can report `halted` for a halt the host is about to take as a limit
halt. If a run that `wait` reported as halted now lists as `limit_wait` in
`whisper auto-run list --since 7d`, do nothing to it and start a new backgrounded
`whisper auto-run wait <run>`.

The one limit outcome that comes to you is the expiry: when the waits add up
to 24 hours with no progress, the host halts the workflow and `wait` returns
`halted` with the reason `usage limit did not clear within 24 hours` (the
timeline shows `limit wait expired after 24 hours`). If the workflow was
already halted when the 24 hours ran out, the earlier halt reason stays, and
the timeline's `limit wait expired after 24 hours` line identifies it.
Judge that halt like any other (section 3); a resume restarts the phase with
a fresh handoff.
