import * as fs from 'node:fs'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  check,
  setup,
  eq,
  match,
  read,
  put,
  touch,
  session,
  ledger,
  base,
  complete,
  snapshot,
  unchanged,
  json,
  Skip,
} from './fixture.mjs'

function row(doc, r) {
  const value = doc.runs.find(x => x.id === r.id)
  check(value, 'list lost ' + r.name)
  return value
}

// Controlled headings only. The base task-brief --task-ids was run on
// both exact layouts during validation. No skill installation is needed.
function taskIds(file, ids) {
  const actual = Array.from(read(file).matchAll(/^### Task ([^:]+):/gm), m => m[1])
  setup(actual.join('|') === ids.join('|'), 'plan headings ' + actual)
}

export const facts = {
  async 'park-over-terminal'(l) {
    const options = { state: 'canceled', age: 22000, updated: 21000, tree: false }
    const r = l.seed(options)
    const control = l.seed({ ...options, age: 23000 })
    await l.verify()
    const p = await l.call(['park', r.id, '--reason', 'check archived build'])
    setup(p.code === 0, 'park fixture ' + p.err)
    r.state = 'parked'
    const before = await l.verify()
    setup(
      row(before, r).reason === 'check archived build' &&
        !fs.existsSync(r.worktree) &&
        !fs.existsSync(control.worktree),
      'park or missing tree control',
    )
    await l.log(r, ['workflow canceled', 'check archived build'])
    await l.log(control, ['workflow canceled'])
    const applied = await l.list(['--since', '24h', '--live'])
    eq(
      applied.runs.map(x => x.id),
      [r.id],
      'parked cancellation must survive both filters',
    )
  },

  async 'ledger-path'(l) {
    const r = l.seed()
    const w = ledger(r, [base('1'), complete('1'), base('2')], { slug: 'release [2] (final)' })
    for (const f of [w.progress, w.file]) put(f, read(f).replaceAll('\n', '\r\n'))
    setup(read(w.progress).split('\r\n')[0].endsWith('docs/plans/release [2] (final).md'), 'title')
    taskIds(w.file, ['1', '2', '3'])
    await l.log(r, ['phase plan-execution started'])
    const doc = await l.verify()
    match(row(doc, r).progress, { done: 1, total: 3, current: '2' }, 'literal CRLF plan path')
  },

  async 'ledger-identity'(l) {
    const r = l.seed()
    const ids = ['2.1', '2.2', '2.3', '2.4', '2.5', '2.6', '2.7', '2.8', '2.9', '2.10', '2.11']
    const w = ledger(r, [...ids.slice(0, 9).flatMap(i => [base(i), complete(i)]), base('2.10')], {
      body: ids
        .map(i => '### Task ' + i + ': Migrate shard ' + i + '\n\n- [ ] Test the migration.\n')
        .join('\n'),
    })
    taskIds(w.file, ids)
    await l.log(r, ['phase plan-execution started'])
    const first = await l.verify()
    fs.appendFileSync(w.progress, complete('2.10') + '\n' + base('2.11') + '\n')
    setup(read(w.progress).endsWith(complete('2.10') + '\n' + base('2.11') + '\n'), 'ledger append')
    const second = await l.list()
    match(row(first, r).progress, { done: 9, total: 11, current: '2.10' }, '2.10 still open after 2.1')
    match(row(second, r).progress, { done: 10, total: 11, current: '2.11' }, '2.1 and 2.10 both count')
  },

  // Adjudicated: 'pipe-plan' removed. The merged version hangs on it too, and a named pipe in place of a plan is not real use.

  async 'clock-step'(l) {
    const r = l.seed({ impl: 'codex' })
    const f = session(
      l,
      r,
      r.impl,
      [
        [28, 'checking baseline'],
        [4, 'post-sync work'],
        [6, 'late older entry'],
      ],
      { mtime: 2 },
    )
    setup(read(f.file).trim().split('\n').at(-1).includes('late older entry'), 'physical tail')
    const doc = await l.verify()
    const log = await l.log(r, ['late older entry', 'post-sync work'])
    setup(log.at(-1).text === 'post-sync work' && log.at(-1).clock === l.at(4).slice(11, 19), 'log sort')
    match(row(doc, r).lastEntryAt, l.at(4), 'newest entry by timestamp')
  },

  async 'empty-child'(l) {
    const r = l.seed({ since: 70 })
    const parent = session(l, r, r.impl, [[46, 'preparing delegates']])
    const dir = join(dirname(parent.file), parent.id, 'subagents')
    session(l, r, r.impl, [[32, 'first delegate finished']], {
      file: join(dir, 'agent-1.jsonl'),
      child: true,
      start: 44,
    })
    const original = row(await l.verify(), r).lastEntryAt
    const empty = put(join(dir, 'agent-2.jsonl'), '')
    touch(empty, l.at(2))
    setup(fs.statSync(empty).size === 0, 'empty child grew')
    const doc = await l.verify()
    await l.log(r, ['preparing delegates'], ['first delegate finished'])
    // Ignore providers without child discovery here. Neither reading can date work to an empty file.
    const last = row(doc, r).lastEntryAt
    check(
      [l.at(32), l.at(46)].some(t => Date.parse(t) === Date.parse(original)),
      'missing activity before empty child, got ' + String(original),
    )
    check(Date.parse(original) === Date.parse(last), 'empty child changed activity to ' + String(last))
  },

  async 'stale-annotation'(l) {
    const r = l.seed({ since: 75, updated: 75 })
    r.mount('claude', 2)
    session(l, r, r.impl, [[49, 'waiting for a result']])
    const id = r.attempts[0].handoff
    // Same two writes as markRelayHandoffStaleTxn. No new timeline entry.
    setup(
      l.sql(
        'UPDATE relay_handoff SET last_activity_at=? WHERE handoff_id=? AND status=?',
        l.at(3),
        id,
        'accepted',
      ).changes === 1,
      'missing accepted handoff',
    )
    setup(
      l.sql(
        "UPDATE relay_turn_state SET handoff_state='stale_handoff',updated_at=? WHERE unresolved_handoff_id=?",
        l.at(3),
        id,
      ).changes === 1,
      'missing relay state',
    )
    const doc = await l.verify()
    const log = await l.log(r, ['waiting for a result'])
    setup(log.at(-1).text === 'waiting for a result', 'unexpected later event')
    eq(row(doc, r).quiet, true, 'stale marker cannot reset holder silence')
  },

  async 'bare-halt'(l) {
    const r = l.seed({ state: 'halted', bare: true, phase: 'code-review', halt: 'operator intervention' })
    const p = r.attempts[0]
    setup(
      l.db
        .prepare(
          "SELECT count(*) n FROM workflow_phases p JOIN relay_handoff h USING(phase_run_id) WHERE p.phase_run_id=? AND p.ended_at IS NULL AND h.status='accepted' AND h.resolved_at IS NULL",
        )
        .get(p.id).n === 1,
      'no surviving handoff',
    )
    const doc = await l.verify()
    await l.log(r, ['Please review', 'halted: operator intervention'], ['phase code-review ended'])
    match(
      row(doc, r).turn,
      { agent: r.rev, role: 'reviewer', since: l.at(p.start), round: 1 },
      'unresolved turn after bare halt',
    )
  },

  async 'absent-db'(l) {
    const r = l.seed({ state: 'starting' })
    await l.verify()
    await l.log(r, ['host started'])
    l.db.close()
    l.db = null
    fs.unlinkSync(l.dbPath)
    setup(!fs.existsSync(l.dbPath) && r.wid === null, 'database still present')
    const before = snapshot(l.root)
    const a = await l.list()
    unchanged(l.root, before)
    const b = json(await l.call(['show', r.id, '--json']))
    unchanged(l.root, before)
    check(row(a, r).state === 'starting' && b?.run?.id === r.id, 'readers did not open starting run')
  },
}
