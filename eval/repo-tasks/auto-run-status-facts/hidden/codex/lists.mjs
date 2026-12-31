import * as fs from 'node:fs'
import { join, dirname } from 'node:path'
import {
  check,
  eq,
  match,
  setup,
  put,
  touch,
  read,
  remove,
  line,
  success,
  reject,
  json,
  plan,
  ledger,
  base,
  complete,
  session,
  snapshot,
  unchanged,
  origin,
} from './fixture.mjs'

const old =
  'id name type state phase round reason repoRoot worktree branch baseCommit createdAt restarts judgementResumes operatorResumes maxJudgementResumes'.split(
    ' ',
  )
const fields = 'lastEntryAt turn quiet progress supervisor startedBy worktreePresent'.split(' ')
const row = (doc, r) => doc.runs.find((x) => x.id === r.id)
const ids = (doc) => doc.runs.map((x) => x.id)
const ordered = (obj, keys) => Object.keys(obj).filter((k) => keys.includes(k))
const day = 1440
const ageSort = (a, b) => a.age - b.age
const selected = (runs) => [...runs].sort(ageSort).map((x) => x.id)
function hasRows(text, keep, hide) {
  for (const r of keep) check(text.includes(r.name) || text.includes(r.id), 'text omitted ' + r.name)
  for (const r of hide) check(!text.includes(r.name) && !text.includes(r.id), 'text included ' + r.name)
}
export const lists = {
  async 'list-shape'(l) {
    const r = l.seed()
    l.seed({ state: 'setup_failed', age: 14 * day, updated: 12 * day })
    const doc = await l.verify()
    eq(doc.schemaVersion, 1, 'schema')
    const keys = [...old, ...fields]
    for (const item of doc.runs) {
      for (const k of keys) check(Object.hasOwn(item, k), 'missing ' + k)
      const order = ordered(item, keys)
      eq(order.slice(-fields.length), fields, 'new field order')
      eq(item.startedBy, null, 'pre-feature starter')
    }
    eq(
      ordered(doc, ['schemaVersion', 'filter', 'runs']),
      ['schemaVersion', 'filter', 'runs'],
      'top level order',
    )
    match(doc.filter, { live: false, since: 'all' }, 'default filter')
    eq(ids(doc), selected(l.runs), 'default coverage')
    const result = await l.call(['list', '--json'], origin('reading terminal'))
    const compact = success(result)
    check(/^[^\n]+\n$/.test(compact), 'not one JSON line')
    eq(row(json(result), r)?.startedBy, null, 'reader credited as starter')
  },
  async ended(l) {
    const a = l.seed({ state: 'canceled' }),
      b = l.seed({ state: 'done', phase: 'code-review' }),
      c = l.seed({ state: 'setup_failed' })
    ledger(a)
    for (const r of [a, b]) {
      session(l, r, r.impl, [[25, 'work before exit']])
      await l.log(r, ['work before exit'])
    }
    const doc = await l.verify()
    for (const r of [a, b, c]) for (const k of fields.slice(0, 5)) eq(row(doc, r)[k], null, r.state + '.' + k)
  },
  async 'tree-filter'(l) {
    const old = l.seed({ state: 'done', phase: 'code-review', age: 16 * day, updated: 12 * day })
    const fresh = l.seed({ state: 'setup_failed', age: 2 * day, updated: day })
    const cleared = l.seed({ state: 'canceled', tree: false })
    const lost = l.seed({ state: 'pair_lost', tree: false })
    await l.verify()
    const live = await l.list(['--live'])
    eq(ids(live), selected([old, fresh, lost]), 'live and uncleared')
    for (const r of [old, fresh, lost]) eq(row(live, r).worktreePresent, r !== lost, 'directory ' + r.name)
    const both = await l.list(['--since', '7d', '--live'])
    eq(ids(both), selected([fresh, lost]), 'intersection')
    match(both.filter, { live: true, since: '7d' }, 'applied filter')
    const text = success(await l.call(['list', '--live', '--since', 'all']))
    hasRows(text, [old, fresh, lost], [cleared])
    remove(old.worktree)
    put(old.worktree, 'path reused by regular file')
    setup(fs.statSync(old.worktree).isFile(), 'replacement')
    eq(row(await l.list(), old)?.worktreePresent, false, 'file at old path')
    eq(ids(await l.list(['--live'])), selected([fresh, lost]), 'rechecked tree')
  },
  async 'end-clock'(l) {
    const a = l.seed({ state: 'parked', age: 22 * day, updated: 19 * day })
    const b = l.seed({ state: 'canceled', age: 17 * day, updated: 5 * day, exited: 100 })
    const c = l.seed({ state: 'done', phase: 'code-review', age: 19 * day, updated: 5 * 60 })
    const d = l.seed({ state: 'setup_failed', age: 18 * day, updated: 12 * day })
    const e = l.seed({ state: 'pair_lost', age: 21 * day, updated: 18 * day })
    // A host that wakes up late observes an older cancellation.
    b.event(101, 'workflow_status', {
      status: 'canceled',
      haltReason: 'canceled by operator',
      statusAt: l.at(5 * day),
      phaseRunId: null,
    })
    // Adjudicated: the draft ends a setup failure at its last event, the final spec at its latest setup_failed event.
    // Both lie inside 7 days; for 36 hours the run may be listed or not.
    const f = l.seed({ state: 'setup_failed', age: 3 * day, updated: 2 * day, exited: 60 })
    await l.verify()
    eq(ids(await l.list(['--since', '36h'])).filter((id) => id !== f.id), selected([a, c, e]), '36h from end')
    eq(ids(await l.list(['--since', '7d'])), selected([a, b, c, e, f]), '7d from end')
    eq(ids(await l.list(['--since', 'all'])), selected([a, b, c, d, e, f]), 'all')
  },
  async 'text-window'(l) {
    const live = l.seed({ age: 14 * day, state: 'parked', updated: 11 * day })
    const fresh = l.seed({ age: 12 * day, state: 'canceled', updated: 3 * day })
    const hidden = [
      l.seed({ age: 15 * day, state: 'setup_failed', updated: 14 * day }),
      l.seed({ age: 13 * day, state: 'done', phase: 'code-review', updated: 10 * day }),
    ]
    await l.verify()
    const text = success(await l.call(['list']))
    hasRows(text, [live, fresh], hidden)
    const last = text.trimEnd().split('\n').at(-1)
    check(
      /\b(2|two)\b/i.test(last) && /--since\s+all/.test(last),
      'missing hidden count or override on last line',
    )
    hasRows(success(await l.call(['list', '--since', 'all'])), l.runs, [])
  },
  async 'window-errors'(l) {
    l.seed()
    await l.verify()
    // An unknown option would reject all invalid inputs too.
    success(await l.call(['list', '--since', '7d', '--json']))
    for (const s of ['0d', '0h', '7', 'week', '1.5d', '2days', '7d!', '-2d', '3h4d'])
      reject(await l.call(['list', '--since', s, '--json']))
  },
  async 'busy-facts'(l) {
    const r = l.seed()
    ledger(r)
    session(l, r, 'claude', [[5, 'lead']])
    await l.verify()
    await l.log(r, ['lead'])
    l.lock()
    const list = await l.list()
    const showResponse = await l.call(['show', r.id, '--json'])
    l.db.exec('ROLLBACK')
    l.db.close()
    l.db = null
    put(l.dbPath, 'damaged sqlite file'.repeat(100))
    const corrupt = await l.call(['show', r.id, '--json'])
    const expected = {
      phase: null,
      round: null,
      lastEntryAt: null,
      turn: null,
      quiet: null,
      progress: null,
      worktreePresent: true,
    }
    match(row(list, r), expected, 'locked list')
    match(json(showResponse), { run: expected, phases: [] }, 'locked show')
    reject(corrupt)
  },
  async 'busy-page'(l) {
    const r = l.seed()
    await l.verify()
    await l.log(r, ['Please implement'])
    l.lock()
    l.db.exec('ROLLBACK')
    const detail = await l.show(r)
    const t = detail?.phases?.[0]?.turns?.find((t) => t.agent === r.impl)
    check(t?.id, 'no turn to lock')
    l.lock()
    const result = await l.call(['show', r.id, '--turn', t.id, '--json'])
    reject(result)
    check(/busy|lock|in use|contention/i.test(result.err), 'lock reported as missing turn')
  },
  async 'large-list'(l) {
    l.db.exec('BEGIN')
    for (let i = 0; i < 100; i++)
      l.seed({ state: 'done', phase: 'code-review', age: day * (2 + i), updated: day * (1 + i) })
    const active = Array.from({ length: 5 }, (_, i) => l.seed({ age: 150 + i }))
    l.db.exec('COMMIT')
    await l.verify()
    const r = active[0],
      s = session(l, r, 'claude', [[34, 'initial']])
    const block = Array.from({ length: 128 }, (_, i) =>
      line({
        type: 'user',
        cwd: r.worktree,
        timestamp: l.at(32),
        isSidechain: false,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_' + i, content: 'ok '.repeat(960) }],
        },
      }),
    ).join('')
    for (let i = 0; i < Math.ceil((20 * 1024 ** 2) / Buffer.byteLength(block)); i++)
      fs.appendFileSync(s.file, block)
    s.append([4, 'tail activity'])
    setup(fs.statSync(s.file).size >= 20 * 1024 ** 2, 'short workload')
    const start = performance.now()
    const doc = await l.list()
    const ms = performance.now() - start
    await l.log(r, ['initial', 'tail activity'])
    check(ms < 8000, 'large list took ' + Math.round(ms) + 'ms')
    eq(ids(doc), selected(l.runs), 'large list coverage')
    match(row(doc, r)?.lastEntryAt, l.at(4), 'large transcript tail')
  },
  async 'readonly-list'(l) {
    const r = l.seed()
    session(l, r, r.impl, [[14, 'not yet archived']])
    ledger(r)
    const before = snapshot(l.root)
    const doc = await l.verify()
    unchanged(l.root, before)
    success(await l.call(['list']))
    unchanged(l.root, before)
    await l.log(r, ['not yet archived'])
    check('lastEntryAt' in row(doc, r), 'missing activity feature')
  },
  async 'turn-owner'(l) {
    for (const [i, status] of ['deferred', 'pending', 'accepted'].entries()) {
      const r = l.seed({ impl: i === 2 ? 'claude' : 'codex', phase: 'code-review', manual: true })
      const p = l.attempt(r, 'code-review', 65, null, { round: 2 })
      l.handoff(r, p, 65, r.rev, {
        round: 1,
        back: 57,
        reply: 'Fix validation.',
        verdict: 'findings',
        judged: 55,
      })
      l.handoff(r, p, 55, r.impl, {
        round: 1,
        step: 'fix',
        back: 47,
        reply: 'Fixed.',
        verdict: 'delivered',
        judged: 45,
      })
      l.handoff(r, p, 45, r.rev, { round: 2, status })
      await l.log(r, ['round 2', 'Fix validation.'])
    }
    const doc = await l.verify()
    for (const r of l.runs)
      match(row(doc, r).turn, { agent: r.rev, role: 'reviewer', round: 2, since: l.at(45) }, 'reviewer turn')
  },
  async 'closed-turn'(l) {
    const failed = l.seed({ state: 'halted' })
    const canceled = l.seed({ state: 'canceled' })
    const doc = await l.verify()
    for (const r of [failed, canceled]) await l.log(r, ['Please implement', 'phase plan-execution ended'])
    for (const r of [failed, canceled]) {
      eq(row(doc, r).turn, null, 'closed handoff')
      const d = await l.show(r)
      const turn = d?.phases?.[0]?.turns?.find((x) => x.agent === r.impl)
      match(turn, { endedAt: l.at(10) }, r.state + ' close without handback')
    }
  },
  async 'quiet-holder'(l) {
    const r = l.seed({ impl: 'codex', since: 100, updated: 70 })
    const m = r.mount(r.impl, 7)
    session(l, r, r.impl, [
      [65, 'ran checks'],
      [30, 'npm test', 'tool'],
    ])
    session(l, r, r.rev, [[3, 'reviewer typing']])
    await l.log(r, ['Run shell', 'reviewer typing'])
    const doc = await l.verify()
    const expected = { lastEntryAt: l.at(3), quiet: true }
    match(row(doc, r), expected, 'silent holder')
    fs.appendFileSync(m, '\rredraw')
    match(row(await l.list(), r), expected, 'repaint')
    eq(
      row(await l.list([], { AI_WHISPER_NOTICE_IDLE_CAP_MS: '3000000' }), r)?.quiet,
      false,
      '50 minute idle cap',
    )
  },
  async 'quiet-gates'(l) {
    const young = l.seed({ since: 3, updated: 3 })
    session(l, young, young.impl, [[75, 'previous phase work']])
    const paused = l.seed({ status: 'paused' })
    const stalled = l.seed({ state: 'stalled' })
    const limit = l.seed({ state: 'limit_wait' })
    const empty = l.seed({ turn: { back: 30, reply: 'Sent for evaluation.' } })
    const old = l.seed()
    const fresh = l.seed()
    session(l, fresh, fresh.impl, [[4, 'npm test', 'tool']])
    const doc = await l.verify()
    await l.log(fresh, ['Run Bash(npm test)'])
    await l.log(paused, ['workflow paused'])
    await l.log(limit, ['limit wait:'])
    await l.log(empty, ['Sent for evaluation.'])
    await l.log(young, ['previous phase work'])
    for (const r of [young, paused, stalled, limit, empty, fresh])
      eq(row(doc, r).quiet, false, 'quiet ' + r.name + ' ' + r.status)
    eq(row(doc, empty).turn, null, 'completed turn')
    eq(row(doc, old).quiet, true, 'silent from handoff')
    match(
      row(doc, young).turn,
      { agent: young.impl, role: 'implementer', since: l.at(3), round: 1 },
      'new turn',
    )
  },
  async 'handback-time'(l) {
    const r = l.seed({ turn: { back: 9, reply: 'Delivered the change.' } })
    r.mount('claude', 1)
    r.event(3, 'limit_wait', { agent: r.rev })
    r.event(2, 'limit_resumed', { agent: r.rev })
    const empty = l.seed()
    await l.log(r, ['Delivered the change.', 'resumed after limit reset'])
    const doc = await l.verify()
    match(row(doc, r).lastEntryAt, l.at(9), 'handback versus system events')
    eq(row(doc, empty).lastEntryAt, null, 'kickoff is not activity')
    const d = await l.show(r)
    match(
      d.agents?.find((a) => a.agent === r.impl),
      { lastEntryAt: l.at(9), lastMessages: [] },
      'handback author',
    )
  },
  async 'session-scope'(l) {
    const r = l.seed({ impl: 'codex' })
    session(l, r, 'codex', [[28, 'owned rollout']])
    session(l, r, 'codex', [[1, 'reopened old rollout']], { start: r.age + 120 })
    session(l, r, 'codex', [[2, 'other checkout']], { cwd: l.repo })
    session(l, r, 'claude', [[3, 'old Claude session']], { start: r.age + 45 })
    await l.log(r, ['owned rollout'], ['reopened old rollout', 'other checkout', 'old Claude session'])
    const doc = await l.verify()
    match(row(doc, r), { lastEntryAt: l.at(28), quiet: true }, 'session ownership')
  },
  async subagent(l) {
    const r = l.seed()
    const main = session(l, r, 'claude', [[32, 'delegated']])
    const child = (parent, mins, msg) =>
      session(
        l,
        r,
        'claude',
        [
          [mins + 2, 'private child response'],
          [mins, msg, 'result'],
        ],
        {
          start: 31,
          id: parent.id,
          child: true,
          file: join(dirname(parent.file), parent.id, 'subagents', 'agent-a3378ab.jsonl'),
        },
      )
    child(main, 4, 'child tool result')
    const foreign = session(l, r, 'claude', [[130, 'wrong session']], { start: 160, mtime: 130 })
    child(foreign, 1, 'unrelated child')
    const entries = await l.log(
      r,
      ['delegated'],
      ['unrelated child', 'child tool result', 'private child response'],
    )
    const doc = await l.verify()
    match(row(doc, r), { quiet: false, lastEntryAt: l.at(4) }, 'owned child record')
    const d = await l.show(r)
    match(d?.agents?.[0], { lastEntryAt: l.at(4) }, 'parent activity')
    eq(
      d?.phases?.flatMap((p) => p.turns).reduce((s, t) => s + t.entryCount, 0),
      entries.length,
      'subagent leaked into entries',
    )
  },
  async 'partial-tail'(l) {
    const r = l.seed({ impl: 'codex' })
    const s = session(l, r, 'codex', [
      [24, 'npm test', 'tool'],
      [18, 'line\n'.repeat(150000), 'output'],
      [8, 'go on', 'user'],
    ])
    const fragment = line({
      timestamp: l.at(2),
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'new answer' }] },
    })
    fs.appendFileSync(s.file, fragment.slice(0, -4))
    fs.appendFileSync(join(r.dir, 'events.jsonl'), '{"type":"agent_exited","at":"')
    setup(fs.statSync(s.file).size > 700000 && !read(s.file).endsWith('\n'), 'missing partial tail')
    await l.log(r, ['Run shell'], ['new answer'])
    const doc = await l.verify()
    fs.appendFileSync(s.file, fragment.slice(-4))
    const finished = await l.list()
    await l.log(r, ['Run shell', 'new answer'])
    match(row(doc, r), { lastEntryAt: l.at(24), quiet: true }, 'last committed tool call')
    match(row(finished, r), { lastEntryAt: l.at(2), quiet: false }, 'completed tail')
  },
  async 'task-grammar'(l) {
    const r = l.seed()
    const body = [
      '## Task Overview',
      '## Task A1: Intro',
      '~~~~md',
      '### Task 99: example',
      '~~~',
      '### Task 88: still fenced',
      '~~~~',
      '### Task 2.1: parser',
      '#### Task 2.1b: edge',
      '## Task 3b: wire',
      '    ### Task 55: code',
      '### Task notes',
      '',
    ].join('\n')
    ledger(r, [base('A1'), complete('A1'), base('2.1')], { body })
    const d = await l.verify()
    match(row(d, r).progress, { done: 1, total: 4, current: '2.1' }, 'skill headings')
  },
  async 'ledger-retry'(l) {
    const r = l.seed()
    const { progress } = ledger(
      r,
      [
        base('1'),
        complete('1'),
        complete('1'),
        base('2'),
        base('3'),
        complete('3'),
        'Fix round 1: base fabcd12',
        'Task 2: minor (deferred): Task 2: complete (pending confirmation)',
      ],
      { absolute: true },
    )
    const doc = await l.verify()
    match(row(doc, r).progress, { done: 2, total: 3, current: '2' }, 'last unfinished id')
    fs.appendFileSync(progress, complete('2') + '\n')
    match(row(await l.list(), r).progress, { done: 3, total: 3, current: null }, 'all complete')
  },
  async 'ledger-choice'(l) {
    const r = l.seed()
    const a = ledger(r, [base('1')], { slug: 'z-old' }),
      b = ledger(r, [complete('1'), base('2')], { slug: 'a-new' })
    touch(a.progress, l.at(1))
    touch(b.progress, l.at(8))
    touch(a.folder, l.at(30))
    touch(b.folder, l.at(4))
    const d = await l.verify()
    match(row(d, r).progress, { done: 1, current: '2' }, 'newest folder')
    put(b.progress, '# Plan-execution ledger — plan: \n## Log\n')
    eq(row(await l.list(), r)?.progress, null, 'stale ledger fallback')
  },
  async 'ledger-damage'(l) {
    const controls = []
    for (const issue of ['absent', 'empty', 'missing', 'unreadable', 'overflow']) {
      const r = l.seed({ name: issue })
      controls.push(r)
      if (issue === 'absent') continue
      const { file, progress } = ledger(r)
      if (issue === 'empty') put(progress, '# Plan-execution ledger — plan: \n## Log\nTask 1: base aac3b0e\n')
      if (issue === 'missing') remove(file)
      if (issue === 'unreadable') {
        remove(file)
        fs.mkdirSync(file)
        let code
        try {
          read(file)
        } catch (e) {
          code = e.code
        }
        setup(code === 'EISDIR', 'failed to force read error')
      }
      if (issue === 'overflow')
        fs.appendFileSync(progress, ['1', '2', '3', '4'].map(complete).join('\n') + '\n')
    }
    const healthy = l.seed()
    ledger(healthy)
    const d = await l.verify()
    for (const r of controls) eq(row(d, r).progress, null, r.name + ' ledger')
    match(row(d, healthy).progress, { total: 3, done: 0, current: '1' }, 'neighbor')
  },
  async 'progress-state'(l) {
    for (const state of ['halted', 'parked', 'pair_lost'])
      ledger(l.seed({ state }), [complete('1'), base('2')])
    const review = l.seed({ phase: 'code-review' })
    ledger(review)
    const d = await l.verify()
    for (const r of l.runs)
      match(
        row(d, r).progress,
        r === review ? null : { done: 1, total: 3, current: '2' },
        r.state + ' progress',
      )
  },
}
