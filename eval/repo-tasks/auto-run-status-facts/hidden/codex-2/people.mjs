import { setTimeout as sleep } from 'node:timers/promises'
import { check, setup, eq, match, until, origin, snapshot, unchanged, workflow } from './fixture.mjs'

const absent = Symbol()
const active = h => h.proc.exitCode === null && h.proc.signalCode === null
async function register(l, r, value, previous) {
  const h = l.launch(['wait', previous ? r.name : r.id], origin(value), 75000)
  await sleep(600)
  const proof = await until(
    async () => {
      check(active(h), 'wait exited before the outcome')
      const row = (await l.list()).runs.find(x => x.id === r.id)
      check(row, 'list lost the waited run')
      if (!('supervisor' in row)) return absent
      const s = row.supervisor
      return (
        s?.origin === value &&
        Number.isFinite(Date.parse(s.since)) &&
        (!previous?.since || Date.parse(s.since) > Date.parse(previous.since)) &&
        s
      )
    },
    12000,
    'no observable waiter registration for ' + r.name,
  )
  check(active(h), 'wait unexpectedly returned')
  return { h, proof }
}

export const people = {
  async 'wait-scope'(l) {
    const a = l.seed()
    const b = l.seed()
    await l.verify()
    await l.log(a, ['Please implement'])
    await l.log(b, ['Please implement'])
    const old = await register(l, a, 'first tab')
    old.h.kill()
    setup((await old.h.done).signal === 'SIGKILL', 'waiter not killed')
    const before = snapshot(a.dir)
    const fresh = await register(l, b, 'second tab')
    check(old.proof !== absent && fresh.proof !== absent, 'missing supervisor registration')
    unchanged(a.dir, before)
  },

  async 'busy-supervision'(l) {
    const r = l.seed()
    await l.verify()
    await l.log(r, ['Please implement'])
    const { h, proof } = await register(l, r, 'operator 9')
    l.lock()
    let doc
    try {
      doc = await l.list()
      check(active(h), 'wait returned during database contention')
    } finally {
      l.db.exec('ROLLBACK')
    }
    const row = doc.runs.find(x => x.id === r.id)
    check(row && row.phase === null, 'did not observe provisional list row during lock')
    check(proof !== absent, 'missing supervisor before contention')
    match(
      row.supervisor,
      { origin: 'operator 9', since: proof.since },
      'live waiter during database contention',
    )
  },

  async 'parallel-outcome'(l) {
    const r = l.seed({ state: 'parked' })
    await l.verify()
    await l.log(r, ['parked for the operator'])
    const a = await register(l, r, 'same terminal')
    await sleep(1100)
    const b = await register(l, r, 'same terminal', a.proof)
    check(active(a.h) && active(b.h), 'overlapping waits did not stay alive')
    // Cancel through another command while both are polling a suppressed outcome.
    await workflow(l, r, 'cancel')
    r.state = r.status = 'canceled'
    await l.verify()
    await l.log(r, ['workflow canceled'])
    const results = await Promise.all([a.h.done, b.h.done])
    for (const [i, result] of results.entries()) {
      if (result.problem) throw result.problem
      eq(result.code, 11, 'wait ' + i + ' cancellation exit')
      eq(
        result.out,
        'auto-run ' + r.name + ' (' + r.id + '): canceled\nreason: run was canceled\n',
        'wait ' + i + ' cancellation',
      )
    }
    check(a.proof !== absent && b.proof !== absent, 'missing supervisor for concurrent waits')
  },

  async 'park-authors'(l) {
    const r = l.seed({ state: 'halted' })
    await l.verify()
    const opaque = '  owner #2 | "local" ~  '
    const values = [opaque, 'tab\u007f3', 'line break\n', '  ']
    const expected = []
    for (const [i, value] of values.entries()) {
      const reason = 'Owner review request ' + i
      const p = await l.call(['park', r.id, '--reason', reason], origin(value))
      setup(p.code === 0, 'park control ' + p.err)
      r.state = 'parked'
      expected.push({ reason, origin: i === 1 || i === 2 ? null : value })
    }
    const doc = await l.verify()
    setup(doc.runs[0].reason === expected.at(-1).reason, 'park did not update')
    const log = await l.log(
      r,
      expected.map(e => e.reason),
    )
    setup(
      log.filter(e => e.actor === 'supervisor' && e.text.includes('Owner review request')).length === 4,
      'missing park entries',
    )
    const d = await l.show(r, [], origin('current reader'))
    check(Array.isArray(d.history), 'missing history')
    const parks = d.history.filter(x => x?.kind === 'parked')
    for (const item of expected)
      match(
        parks.find(x => x.reason === item.reason),
        item,
        item.reason,
      )
  },
}
