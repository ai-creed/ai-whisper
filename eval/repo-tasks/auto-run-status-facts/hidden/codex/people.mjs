import * as fs from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  check,
  setup,
  eq,
  match,
  success,
  json,
  read,
  put,
  origin,
  until,
  snapshot,
  unchanged,
  Skip,
} from './fixture.mjs'

async function start(l, name, value, probe = false) {
  const args = ['start', '--spec', 'docs/spec.md', '--name', name, '--workspace', l.repo, '--json']
  if (!probe) args.push('--setup', 'exit 7')
  const launch = await l.call(args, value === undefined ? {} : origin(value))
  const info = json(launch)
  setup(
    info.name === name && /^ar_\d{14}_[a-f0-9]+$/.test(info.id) && fs.statSync(info.worktree).isDirectory(),
    'start fixture',
  )
  // Host is short lived. Both the failed setup and the exiting agent cause teardown.
  const dir = join(l.state, 'auto-runs', info.id)
  const events = join(dir, 'events.jsonl')
  const finished = () =>
    fs.existsSync(events) && read(events).includes('"host_exited"') && fs.existsSync(join(dir, 'timeline.md'))
  try {
    await until(finished, 35000, 'host did not finish teardown')
  } catch (error) {
    // Only a real start in this otherwise empty private repository can reach this fallback.
    await l.call(['stop', info.id])
    await until(finished, 20000, 'host did not stop')
    throw error
  }
  const row = (await l.list([], origin('different reader'))).runs.find((x) => x.id === info.id)
  setup(row?.state === 'setup_failed', 'failed launch control')
  return row
}
async function waiter(l, r, value, expected = value) {
  const start = Date.now()
  const h = l.launch(['wait', r.name], origin(value), 60000)
  await sleep(500)
  const first = await until(
    async () => {
      check(h.proc.exitCode === null && h.proc.signalCode === null, 'healthy wait exited')
      const row = (await l.list()).runs.find((x) => x.id === r.id)
      check(row, 'list dropped waited run')
      if (!('supervisor' in row)) return { absent: true }
      return row.supervisor && row.supervisor.origin === expected && row.supervisor
    },
    9000,
    'waiter did not become supervisor',
  )
  if (first.absent && !first.since) return { h, first: null }
  const time = Date.parse(first.since)
  check(
    typeof first.since === 'string' &&
      first.since.includes('T') &&
      time >= start - 1000 &&
      time <= Date.now() + 1000,
    'since outside wait registration',
  )
  return { h, first: { since: first.since, origin: expected } }
}
async function kill(h) {
  setup(h.proc.exitCode === null && h.proc.signalCode === null, 'waiter already gone')
  h.kill()
  setup((await h.done).signal === 'SIGKILL', 'kill did not reach waiter')
}
export const people = {
  async 'event-origin'(l) {
    const a = l.seed({ state: 'halted' }),
      b = l.seed({ state: 'halted' })
    const lost = l.seed({ state: 'pair_lost' })
    await l.verify()
    // Force an early restart failure, before the host can attempt to bind a new pair.
    put(l.env.AUTO_RUN_TRUST_CLAUDE_JSON, '{"projects":')
    success(await l.call(['restart', lost.id], origin('recovery #3')))
    await until(
      () =>
        read(join(lost.dir, 'events.jsonl')).includes('"restart_failed"') &&
        fs.existsSync(join(lost.dir, 'timeline.md')),
      20000,
      'restart did not finish',
    )
    await l.log(lost, ['restart failed'])
    // The base resume command needs the daemon registration. The transition itself is local.
    for (const [i, r] of [a, b].entries()) {
      l.insert('broker_daemon', {
        collab_id: r.cid,
        host: '127.0.0.1',
        port: 32001 + i,
        pid: process.pid,
        started_at: l.at(100),
        last_heartbeat_at: l.at(0),
      })
      success(await l.call(['park', r.id, '--reason', 'owner needed'], origin('park #' + i)))
      success(
        await l.call(
          [
            'resume',
            r.id,
            '--by',
            i ? 'operator' : 'supervisor',
            '--message',
            'Continue ' + i,
            '--reason',
            'within scope',
          ],
          origin('resume #' + i),
        ),
      )
      r.status = r.state = 'running'
      await l.log(r, ['owner needed', 'Continue ' + i])
    }
    await l.verify(a, b)
    const restart = await l.show(lost, [], origin('reader'))
    check(Array.isArray(restart.history), 'missing history')
    match(
      restart.history.find((e) => e.kind === 'restart'),
      { origin: 'recovery #3' },
      'restart writer',
    )
    for (const [i, r] of [a, b].entries()) {
      const d = await l.show(r, [], origin('reader'))
      check(Array.isArray(d?.history), 'history absent')
      match(
        d.history.filter((x) => x.kind !== 'halt'),
        [
          {
            kind: i ? 'operator_resume' : 'judgement_resume',
            message: 'Continue ' + i,
            origin: 'resume #' + i,
            ...(i ? {} : { reason: 'within scope', number: 1 }),
          },
          { kind: 'parked', reason: 'owner needed', origin: 'park #' + i },
        ],
        'writer identity',
      )
    }
  },
  async starter(l) {
    l.gitInit()
    const values = [
      '  ' + 'Terminal #7 / "opaque" ~'.padEnd(196, '!') + '  ',
      'x'.repeat(201),
      'desk\t7',
      'écran',
      '',
      undefined,
    ]
    setup(values[0].length === 200, 'boundary input')
    const rows = []
    for (const [i, value] of values.entries()) rows.push(await start(l, 'run-' + i, value))
    rows.forEach((row, i) => match(row.startedBy, { origin: i === 0 ? values[i] : null }, 'startedBy ' + i))
  },
  async 'agent-env'(l) {
    l.gitInit()
    const file = join(l.root, 'seen')
    // Only the probe can run. Exit immediately before the pair can bind.
    const cmd = put(
      join(l.root, 'probe'),
      '#!/bin/sh\nprintf "%s\\n" "${AI_WHISPER_ORIGIN+present}" > "' + file + '"\nexit 7\n',
    )
    fs.chmodSync(cmd, 0o755)
    setup(!fs.existsSync(file), 'stale probe')
    await start(l, 'probe-run', 'outer terminal', true)
    if (!fs.existsSync(file)) {
      const entry = fs.readdirSync(join(l.state, 'auto-runs'))[0]
      const dir = join(l.state, 'auto-runs', entry)
      const log = join(dir, 'mount-claude.log')
      const diagnostic = (fs.existsSync(log) ? read(log) : read(join(dir, 'events.jsonl'))).slice(-220)
      if (/pty|spawn-helper|operation not permitted|ENOSYS/i.test(diagnostic))
        throw new Skip('PTY unavailable ' + diagnostic)
      throw new Error('agent did not execute ' + diagnostic)
    }
    eq(read(file), '\n', 'agent inherited AI_WHISPER_ORIGIN')
  },
  async 'wait-stack'(l) {
    const r = l.seed(),
      other = l.seed()
    await l.verify()
    const a = await waiter(l, r, 'terminal A')
    await sleep(1100)
    const b = await waiter(l, r, 'terminal\tB', null)
    const otherRow = (await l.list()).runs.find((x) => x.id === other.id)
    await kill(b.h)
    const fallback = (await l.list()).runs.find((x) => x.id === r.id)
    const response = await l.call(['show', r.id, '--json'])
    check(a.h.proc.exitCode === null, 'earlier waiter evicted')
    const mark = new Date().toISOString()
    setup(
      l.sql(
        "UPDATE workflows SET status='halted',halt_reason='needs review',updated_at=? WHERE workflow_id=?",
        mark,
        r.wid,
      ).changes === 1,
      'halt transition',
    )
    const result = await a.h.done
    eq(result.code, 10, 'wait halt exit')
    eq(result.out, 'auto-run ' + r.name + ' (' + r.id + '): halted\nreason: needs review\n', 'wait result')
    r.status = r.state = 'halted'
    const after = await l.verify()
    check(a.first && b.first, 'list missing supervisor')
    check(Date.parse(b.first.since) > Date.parse(a.first.since), 'reused waiter registration time')
    eq(otherRow?.supervisor, null, 'wrong run')
    match(fallback?.supervisor, a.first, 'previous waiter after kill')
    match(json(response)?.run?.supervisor, a.first, 'show previous waiter')
    eq(after.runs.find((x) => x.id === r.id)?.supervisor, null, 'wait outcome left a supervisor')
  },
  async 'wait-death'(l) {
    const r = l.seed()
    await l.verify()
    const { h, first } = await waiter(l, r, 'kill test')
    await kill(h)
    const live = snapshot(r.dir)
    const row = (await l.list()).runs.find((x) => x.id === r.id)
    check(first, 'list missing supervisor')
    eq(row?.supervisor, null, 'list credited dead waiter')
    unchanged(r.dir, live)
    eq((await l.show(r))?.run?.supervisor, null, 'show credited dead waiter')
    unchanged(r.dir, live)
  },
  async 'remove-wait'(l) {
    const head = l.gitInit()
    const r = l.seed({ head, tree: false })
    l.git('worktree', 'add', '-qb', r.record.branch, r.worktree, head)
    setup(l.git('-C', r.worktree, 'rev-parse', 'HEAD') === head, 'bad worktree')
    await l.verify()
    const { h, first } = await waiter(l, r, 'cleanup')
    await kill(h)
    const now = new Date().toISOString()
    l.sql("UPDATE workflows SET status='canceled',updated_at=? WHERE workflow_id=?", now, r.wid)
    l.sql("UPDATE workflow_phases SET ended_at=?,outcome='superseded' WHERE workflow_id=?", now, r.wid)
    r.record = { ...JSON.parse(read(join(r.dir, 'run.json'))), host: { pid: l.exitedPid, startTime: '1' } }
    put(join(r.dir, 'run.json'), JSON.stringify(r.record) + '\n')
    r.status = r.state = 'canceled'
    await l.verify()
    success(await l.call(['remove', r.id, '--expect-head', head, '--json']))
    check(!fs.existsSync(r.dir), 'remove left the run folder')
    check(first, 'missing live supervisor before removal')
  },
}
