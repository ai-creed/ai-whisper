import { join, isAbsolute } from 'node:path'
import * as fs from 'node:fs'
import {
  setup,
  check,
  eq,
  match,
  session,
  ledger,
  plan,
  read,
  remove,
  json,
  reject,
  success,
  unchanged,
  snapshot,
  origin,
} from './fixture.mjs'

function turns(d) {
  check(Array.isArray(d?.phases), 'phases missing')
  const list = d.phases.flatMap((p) => p.turns)
  check(
    list.every(
      (t) => typeof t?.id === 'string' && t.id && Number.isInteger(t.entryCount) && t.entryCount >= 0,
    ),
    'bad turn id/count',
  )
  return list
}
function owned(d, agent) {
  const turn = turns(d).find((t) => t.agent === agent)
  check(turn, 'missing ' + agent + ' turn')
  return turn
}
function summaryText(actual, full, n, label) {
  // A cut may reserve a few characters for an ellipsis.
  check(
    typeof actual === 'string' && actual.length <= n && actual.startsWith(full.slice(0, n - 3)),
    label + ' did not retain the message up to its cut',
  )
}
const key = (e) => JSON.stringify([e.clock, e.actor, e.text])
function sameLog(entries, log) {
  const actual = entries
    .map((e) => {
      check(typeof e.at === 'string' && Number.isFinite(Date.parse(e.at)), 'invalid entry timestamp')
      check(['block', 'message', 'tool', 'event'].includes(e.kind), 'bad kind ' + e.kind)
      return key({ ...e, clock: new Date(e.at).toISOString().slice(11, 19) })
    })
    .sort()
  const expected = log.map(key).sort()
  eq(actual.length, expected.length, 'entry count vs log')
  expected.forEach((v, i) => eq(actual[i], v, 'log entry ' + i))
}
async function smallPage(l, r, t) {
  const page = await l.page(r, t.id, '--limit', '500')
  match(page, { turnId: t.id, schemaVersion: 1, nextCursor: null }, 'small page')
  check(Array.isArray(page.entries), 'missing entries')
  eq(page.entries.length, t.entryCount, 'turn total')
  return page.entries
}

export const details = {
  async 'show-contract'(l) {
    const r = l.seed({ impl: 'codex' })
    const file = r.mount(r.impl, 2)
    setup(!fs.existsSync(join(r.dir, 'mount-claude.log')), 'second log exists')
    const doc = await l.verify()
    const plain = await l.show(r.name)
    const pretty = await l.call(['show', r.id, '--json', '--pretty'])
    const detail = json(pretty)
    check(/\n\t"/.test(pretty.out), 'missing tab indentation')
    for (const d of [plain, detail]) {
      eq(d?.schemaVersion, 1, 'show version')
      const fields =
        'id name type state phase round reason repoRoot worktree branch baseCommit createdAt restarts judgementResumes operatorResumes maxJudgementResumes lastEntryAt turn quiet progress supervisor startedBy worktreePresent'.split(
          ' ',
        )
      for (const k of fields) {
        check(d.run && Object.hasOwn(d.run, k), 'show.run missing ' + k)
        if (Object.hasOwn(doc.runs[0], k)) {
          const v = doc.runs[0][k]
          const known = {
            turn: ['agent', 'role', 'round', 'since'],
            progress: ['done', 'total', 'current'],
            supervisor: ['origin', 'since'],
            startedBy: ['origin'],
          }[k]
          match(
            d.run[k],
            v && known ? Object.fromEntries(known.map((key) => [key, v[key]])) : v,
            'show.run.' + k,
          )
        }
      }
      match(
        d.agents,
        [
          { agent: 'codex', role: 'implementer', lastOutputAt: l.at(2) },
          { agent: 'claude', role: 'reviewer', sessionLog: null, lastOutputAt: null },
        ],
        'agents',
      )
      const path = d.agents[0].sessionLog
      check(
        typeof path === 'string' &&
          isAbsolute(path) &&
          fs.existsSync(path) &&
          fs.realpathSync(path) === fs.realpathSync(file),
        'sessionLog must locate the existing raw stream',
      )
      check(
        !Object.hasOwn(d, 'entries') && turns(d).every((t) => !Object.hasOwn(t, 'entries')),
        'overview embedded entries',
      )
      match(d.history, [], 'empty history')
    }
  },
  async 'pair-epoch'(l) {
    const unbound = l.seed({ state: 'starting' })
    const dead = l.seed({ state: 'pair_lost', exitedAgent: false, reused: true })
    const current = l.seed()
    current.event(83, 'agent_exited', { agent: current.impl })
    current.event(82, 'host_exited', { exit: 'agent_exited' })
    current.event(75, 'restart', { resume: true, workflowWas: 'running', reason: 'pair lost' })
    current.event(74, 'host_started', { pid: process.pid })
    current.event(73, 'pair_bound', { collabId: current.cid })
    current.event(72, 'restart_resumed', { workflowId: current.wid })
    current.event(1, 'agent_exited', { agent: current.rev })
    await l.verify()
    await l.log(current, ['claude exited', 'codex exited', 'restart'])
    for (const r of [current, unbound, dead]) {
      const d = await l.show(r)
      match(
        d?.agents,
        [
          { agent: r.impl, alive: r === current, exitedAt: null },
          { agent: r.rev, alive: false, exitedAt: r === current ? l.at(1) : null },
        ],
        r.name + ' latest pair',
      )
    }
  },
  async 'message-window'(l) {
    const r = l.seed({ impl: 'codex', turn: { back: 5, reply: 'Handback only' } })
    const long = 'Plan with tests. ' + 'abcde '.repeat(145).trim()
    session(l, r, r.impl, [
      [31, 'out of view'],
      [29, 'older'],
      [23, 'next'],
      [18, long],
      [15, 'pnpm test', 'tool'],
      [14, 'test result', 'output'],
      [12, 'instruction', 'user'],
    ])
    session(l, r, r.rev, [[7, 'other voice']])
    await l.verify()
    await l.log(
      r,
      ['out of view', 'Run shell', 'Handback only', 'other voice', long],
      ['test result', 'instruction'],
    )
    const d = await l.show(r)
    const m = d?.agents?.find((x) => x.agent === r.impl)?.lastMessages
    match(
      m,
      [{ at: l.at(18) }, { at: l.at(23), text: 'next' }, { at: l.at(29), text: 'older' }],
      'message window',
    )
    summaryText(m[0].text, long, 600, 'preview')
  },
  async 'phase-retry'(l) {
    const r = l.seed({ manual: true })
    const first = l.attempt(r, plan, 90, 68, { reason: 'needs approval' })
    l.handoff(r, first, 90, r.impl, { failed: 68 })
    l.outbox(r, 59, 'resumed')
    r.event(58, 'operator_resume', { message: 'Proceed' })
    const next = l.attempt(r, plan, 55)
    l.handoff(r, next, 55, r.impl, { back: 12, reply: 'Handback text' })
    const long = 'Rechecked the index ' + 'abcde '.repeat(70).trim()
    session(l, r, r.impl, [
      [85, 'ls', 'tool'],
      [63, 'outside both attempts'],
      [51, 'early'],
      [31, long],
      [26, 'pnpm test', 'tool'],
      [7, 'after handback'],
    ])
    session(l, r, r.rev, [[24, 'not the holder']])
    await l.verify()
    const log = await l.log(r, ['outside both attempts', 'Handback text', 'after handback', long])
    setup(log.filter((e) => e.text === 'phase plan-execution started').length === 2, 'retry not logged')
    const d = await l.show(r)
    match(
      d.phases,
      [
        { name: plan, startedAt: l.at(55), endedAt: null, outcome: null },
        { name: plan, startedAt: l.at(90), endedAt: l.at(68), outcome: 'escalated' },
      ],
      'phase attempts',
    )
    const own = d.phases.map((p) => p.turns?.filter((t) => t.agent === r.impl))
    match(
      own,
      [
        [{ startedAt: l.at(55), endedAt: l.at(12) }],
        [{ startedAt: l.at(90), endedAt: l.at(68), summary: null }],
      ],
      'retry turns',
    )
    summaryText(own[0][0].summary, long, 300, 'retry summary')
    check(own[0][0].id !== own[1][0].id, 'attempts share id')
    const gap = d.phases[1].turns[0]
    eq(gap?.agent, 'ai-whisper', 'between attempts belongs to earlier phase')
    check(
      (await smallPage(l, r, gap)).some((x) => x.text === 'outside both attempts'),
      'inter-phase message misplaced',
    )
  },
  async 'boundary-entries'(l) {
    const r = l.seed({ phase: 'plan-writing', manual: true })
    const p = l.attempt(r, 'plan-writing', 80, null, { round: 2 })
    l.handoff(r, p, 80, r.impl, {
      round: 1,
      back: 45,
      reply: 'Ready for review',
      request: 'Write a plan',
      verdict: 'delivered',
      judged: 45,
    })
    l.handoff(r, p, 45, r.rev, { request: 'Inspect the plan' })
    session(l, r, r.impl, [
      [80, 'same as start'],
      [56, 'inside first'],
      [45, 'same as reply'],
    ])
    session(l, r, r.rev, [
      [45, 'same as next start'],
      [36, 'inside next'],
    ])
    await l.verify()
    const log = await l.log(r, [
      'same as start',
      'same as reply',
      'Ready for review',
      'verdict: delivered',
      'Inspect the plan',
    ])
    const d = await l.show(r)
    const list = turns(d)
    eq(
      list.map((t) => t.agent),
      [r.rev, 'ai-whisper', r.impl, 'ai-whisper'],
      'turn order and gaps',
    )
    const [newest, gap, old, early] = list
    for (const t of [gap, early]) match(t, { role: null, round: null, summary: null }, 'gap metadata')
    match(gap, { startedAt: l.at(45), endedAt: l.at(45) }, 'tie gap')
    match(early, { startedAt: r.events[0].at, endedAt: l.at(80) }, 'pre-phase gap')
    const batches = []
    for (const t of list) batches.push(await smallPage(l, r, t))
    sameLog(batches.flat(), log)
    const [review, between, impl, before] = batches
    for (const [set, strings] of [
      [review, ['Inspect the plan', 'inside next']],
      [impl, ['Write a plan', 'inside first', 'Ready for review']],
      // Adjudicated: the draft gives a message at the very time of a handoff or handback to the gap, the final spec to
      // the turn whose handoff precedes it in the log. Either neighbour is accepted.
      [[...between, ...review], ['same as reply', 'same as next start']],
      [[...before, ...impl], ['same as start']],
      [between, ['verdict: delivered']],
      [before, ['host started', 'phase plan-writing started']],
    ]) {
      for (const s of strings)
        check(
          set.some((e) => e.text === s),
          'wrong owner of ' + s,
        )
    }
    match(
      impl.find((e) => e.text === 'Ready for review'),
      { kind: 'block', actor: r.impl, at: l.at(45) },
      'handback',
    )
    match(
      review.find((e) => e.text === 'Inspect the plan'),
      { kind: 'block', actor: 'ai-whisper', at: l.at(45) },
      'request',
    )
  },
  async 'mixed-copies'(l) {
    const r = l.seed({ since: 99 })
    const first = session(l, r, 'claude', [[86, 'archived message']])
    r.event(80, 'host_exited', { exit: 'error' })
    r.event(60, 'restart', { resume: true, workflowWas: 'running', reason: 'pair lost' })
    r.event(59, 'host_started', { pid: process.pid })
    r.event(58, 'pair_bound', { collabId: r.cid })
    r.event(57, 'restart_resumed', { workflowId: r.wid })
    const later = session(l, r, 'claude', [[35, 'second session']], { start: 58.5 })
    await l.verify()
    await l.log(r, ['archived message', 'second session'])
    remove(first.file)
    later.append([6, 'fresh line'])
    setup(!fs.existsSync(first.file) && read(later.file).includes('fresh line'), 'bad rotation')
    // Do not refresh the stale second copy until show has completed.
    const response = await l.call(['show', r.id, '--json'])
    const entries = []
    if (response.code === 0)
      for (const t of turns(json(response))) entries.push(...(await smallPage(l, r, t)))
    const expected = await l.log(r, ['archived message', 'second session', 'fresh line'])
    success(response)
    sameLog(entries, expected)
  },
  async 'no-phase'(l) {
    const r = l.seed({ state: 'setup_failed' })
    await l.verify()
    const log = await l.log(r, ['setup failed', 'host exited'])
    setup(log.length === 3, 'no-phase log size')
    const d = await l.show(r)
    match(
      d.phases,
      [
        {
          name: null,
          startedAt: null,
          endedAt: null,
          outcome: null,
          turns: [
            {
              agent: 'ai-whisper',
              role: null,
              round: null,
              summary: null,
              entryCount: log.length,
              startedAt: r.events[0].at,
              endedAt: r.events.at(-1).at,
            },
          ],
        },
      ],
      'synthetic phase',
    )
    sameLog(await smallPage(l, r, turns(d)[0]), log)
  },
  async 'page-append'(l) {
    const r = l.seed({ turn: { request: 'Read this plan\n' + 'x'.repeat(4200) } })
    const rows = Array.from({ length: 111 }, (_, i) => [
      33 - Math.floor(i / 24),
      'entry #' + String(i).padStart(3, '0'),
    ])
    const s = session(l, r, r.impl, rows)
    await l.verify()
    const log = await l.log(r, ['entry #000', 'entry #110', '(cut; run whisper handoff show'])
    setup(log.filter((e) => e.actor === r.impl).length === 111, 'bad page input')
    const initial = await l.call(['show', r.id, '--json'])
    if (initial.code !== 0) {
      s.append([2, 'appended later'])
      await l.log(r, ['entry #000', 'entry #110', 'appended later'])
    }
    const t = owned(json(initial), r.impl)
    const head = await l.page(r, t.id)
    check(Array.isArray(head?.entries) && head.entries.length === 50, 'default page size')
    s.append([2, 'appended later'])
    const updated = owned(await l.show(r), r.impl)
    eq(updated.id, t.id, 'turn id after append')
    eq(updated.entryCount, t.entryCount + 1, 'turn growth')
    let page = head
    const seen = [],
      tokens = new Set()
    for (;;) {
      match(page, { schemaVersion: 1, turnId: t.id }, 'page')
      check(Array.isArray(page.entries) && page.entries.length > 0, 'empty continuation')
      if (page !== head) check(page.entries.length <= 13, 'limit ignored')
      seen.push(...page.entries)
      if (page.nextCursor === null) break
      const cursor = page.nextCursor
      check(
        typeof cursor === 'string' && cursor && !tokens.has(cursor) && tokens.size < 130,
        'invalid or cycling cursor',
      )
      tokens.add(cursor)
      page = await l.page(r, t.id, '--before', cursor, '--limit', '13')
    }
    eq(seen.length, t.entryCount, 'original count')
    check(!seen.some((e) => e.text === 'appended later'), 'cursor crossed into new data')
    // Every timeline entry has a distinct text here, including the two handoff records.
    const ordered = log.filter((e) => e.actor === r.impl).reverse()
    check(
      seen.every((e, i) => i === 0 || Date.parse(e.at) <= Date.parse(seen[i - 1].at)),
      'not newest first',
    )
    const actual = seen.filter((e) => e.actor === r.impl)
    sameLog(actual, ordered)
    for (let i = 0; i < actual.length; i++) {
      const index = rows.findIndex((rec) => rec[1] === actual[i].text)
      match(actual[i], { kind: 'message', at: l.at(rows[index][0]) }, 'reverse entry ' + i)
    }
    const blocks = seen.filter((e) => e.kind === 'block')
    eq(blocks.length, 1, 'request block')
    eq(blocks[0].text, log.find((e) => e.text.startsWith('Read this plan')).text, 'timeline cut')
  },
  async 'page-errors'(l) {
    const r = l.seed()
    session(l, r, r.impl, [
      [14, 'one'],
      [8, 'two'],
    ])
    await l.verify()
    await l.log(r, ['one', 'two'])
    const id = owned(await l.show(r), r.impl).id
    const valid = await l.page(r, id, '--limit', '1')
    check(typeof valid.nextCursor === 'string', 'valid control lacks cursor')
    for (const flags of [
      ['--limit', '10'],
      ['--before', valid.nextCursor],
      ['--turn', 'no such turn!'],
      ['--turn', id, '--limit', '0'],
      ['--turn', id, '--limit', '501'],
      ['--turn', id, '--before', 'not issued @@@' + r.id + '?'],
    ])
      reject(await l.call(['show', r.id, '--json', ...flags]))
    reject(await l.call(['show', 'missing-run', '--json']))
  },
  async history(l) {
    const r = l.seed({ manual: true })
    const a = l.attempt(r, plan, 105, 87, { reason: 'pair lost' })
    l.handoff(r, a, 105, r.impl, { failed: 87 })
    r.event(96, 'host_exited', { exit: 'agent_exited' })
    r.event(91, 'restart', { resume: true, workflowWas: 'running', reason: 'pair lost' })
    r.event(90, 'host_started', { pid: process.pid })
    r.event(89, 'pair_bound', { collabId: r.cid })
    l.outbox(r, 86, 'resumed')
    r.event(85, 'restart_resumed', { workflowId: r.wid })
    const expected = [{ kind: 'restart', at: l.at(91), origin: null }]
    for (const [i, t] of [80, 55].entries()) {
      const reason = 'blocked ' + (i + 1)
      const p = l.attempt(r, plan, t, t - 8, { reason })
      l.handoff(r, p, t, r.impl, { failed: t - 8 })
      r.event(t - 9, 'workflow_status', {
        status: 'halted',
        statusAt: l.at(t - 8),
        haltReason: reason,
        phaseRunId: p.id,
      })
      l.outbox(r, t - 11, 'resumed')
      const msg = { reason: 'approved scope ' + i, message: 'retry ' + i }
      r.event(t - 12, 'judgement_resume', { haltReason: reason, ...msg })
      r.event(t - 13, 'workflow_status', {
        status: 'running',
        statusAt: l.at(t - 11),
        haltReason: null,
        phaseRunId: null,
      })
      expected.push(
        { kind: 'halt', at: l.at(t - 8), reason },
        { kind: 'judgement_resume', at: l.at(t - 12), number: i + 1, ...msg, origin: null },
      )
    }
    l.handoff(r, l.attempt(r, plan, 35), 35, r.impl)
    for (const [kind, t] of [
      ['limit_wait', 21],
      ['limit_resumed', 10],
    ]) {
      r.event(t, kind, { agent: r.impl })
      expected.push({ kind, at: l.at(t) })
    }
    await l.verify()
    const log = await l.log(r, ['halted: pair lost', 'retry 0', 'retry 1', 'resumed after limit reset'])
    setup(
      log.filter((e) => e.actor === 'ai-whisper' && e.text.startsWith('halted:')).length === 3,
      'halt oracle',
    )
    const d = await l.show(r, [], origin('new reader'))
    match(d.history, expected.reverse(), 'deduplicated history')
  },
  async 'readonly-show'(l) {
    const r = l.seed()
    ledger(r)
    const s = session(l, r, r.impl, [[33, 'archived']])
    await l.verify()
    await l.log(r, ['archived'])
    s.append([3, 'new line'])
    const before = snapshot(l.root)
    const response = await l.call(['show', r.id, '--json'])
    unchanged(l.root, before)
    if (response.code !== 0) await l.log(r, ['archived', 'new line'])
    const d = json(response)
    success(await l.call(['show', r.id]))
    unchanged(l.root, before)
    await l.page(r, owned(d, r.impl).id)
    unchanged(l.root, before)
    await l.log(r, ['archived', 'new line'])
  },
}
