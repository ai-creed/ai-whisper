import * as fs from 'node:fs'
import { join, basename, resolve } from 'node:path'
import { check, setup, eq, match, session, put, read, json, workflow } from './fixture.mjs'

function agent(d, name) {
  check(Array.isArray(d?.agents), 'missing agents')
  const a = d.agents.find(x => x?.agent === name)
  check(a, 'no agent ' + name)
  return a
}
function own(d, r) {
  check(Array.isArray(d?.phases), 'missing phases')
  const turns = d.phases.flatMap(p => p?.turns ?? []).filter(t => t?.agent === r.impl)
  check(
    turns.length === 1 && typeof turns[0].id === 'string' && turns[0].id.length,
    'expected one identifiable implementer turn',
  )
  return turns[0]
}
function history(d) {
  check(Array.isArray(d?.history) && d.history.every(h => h && typeof h.kind === 'string'), 'bad history')
  return d.history
}
function entries(page) {
  check(
    Array.isArray(page?.entries) && page.entries.every(e => e && typeof e.text === 'string'),
    'bad page',
  )
  return page.entries
}

export const details = {
  async 'retired-copies'(l) {
    const r = l.seed({ state: 'canceled', updated: 25 })
    const good = session(l, r, 'claude', [[31, 'owned before cancel']])
    const foreign = session(l, r, 'claude', [[14, 'private follow-up']], { start: 18 })
    await l.verify()
    await l.log(r, ['owned before cancel'], ['private follow-up'])
    // Reproduce the legacy loose-match archive tested by auto-run-transcripts.test.ts.
    const copy = f => join(r.dir, 'transcripts', 'claude-' + basename(f.file))
    setup(read(copy(good)) === read(good.file), 'log did not archive the eligible file')
    put(copy(foreign), read(foreign.file))
    for (const s of [good, foreign]) fs.unlinkSync(s.file)
    await l.log(r, ['owned before cancel'], ['private follow-up'])
    setup(fs.existsSync(copy(foreign)) && !fs.existsSync(good.file), 'archive controls')
    const a = agent(await l.show(r), 'claude')
    match(a.lastMessages, [{ text: 'owned before cancel', at: l.at(31) }], 'eligible archived messages')
  },

  async 'nonfile-log'(l) {
    const r = l.seed()
    const path = r.mount('claude', 6)
    const peer = r.mount('codex', 5)
    await l.verify()
    fs.unlinkSync(path)
    fs.mkdirSync(path)
    put(join(path, 'old-output'), 'detached bytes')
    setup(fs.statSync(path).isDirectory() && fs.statSync(peer).isFile(), 'damaged mount setup')
    await l.verify()
    await l.log(r, ['Please implement'])
    const d = await l.show(r)
    match(
      agent(d, 'claude'),
      { sessionLog: null, lastOutputAt: null },
      'a directory has no terminal bytes',
    )
    const other = agent(d, 'codex')
    check(
      typeof other.sessionLog === 'string' && resolve(other.sessionLog) === peer,
      'lost healthy peer log',
    )
  },

  async 'prephase-halts'(l) {
    const why = 'implementer is not bound'
    const r = l.seed({ state: 'halted', phase: null, updated: 12, halt: why })
    r.event(83, 'workflow_status', {
      status: 'halted',
      phaseRunId: null,
      statusAt: l.at(85),
      haltReason: why,
    })
    l.outbox(r, 60, 'resumed')
    r.event(59, 'workflow_status', {
      status: 'running',
      phaseRunId: null,
      statusAt: l.at(60),
      haltReason: null,
    })
    // The second failure has not been polled yet. Only the workflow row knows it.
    await l.verify()
    const log = await l.log(r, ['workflow resumed'], ['phase plan-execution'])
    const halts = log.filter(e => e.text === 'halted: ' + why)
    setup(
      halts.length === 2 && halts.every((h, i) => h.clock === l.at([85, 12][i]).slice(11, 19)),
      'missing distinct pre-kickoff halts',
    )
    const h = history(await l.show(r)).filter(x => x.kind === 'halt')
    match(
      h,
      [
        { reason: why, at: l.at(12) },
        { reason: why, at: l.at(85) },
      ],
      'pre-phase halts around external resume',
    )
  },

  async 'limit-expiry'(l) {
    const why = 'usage limit did not clear within 24 hours'
    const r = l.seed({ state: 'halted', age: 1800, since: 1700, updated: 20, halt: why })
    const agent = r.impl
    r.event(1600, 'limit_wait', {
      agent,
      workflowWas: 'running',
      detail: 'usage limit',
      resetAt: l.at(1561),
    })
    l.outbox(r, 1599.99, 'paused')
    l.outbox(r, 1560.01, 'resumed')
    r.event(1560, 'limit_resumed', { agent })
    r.event(1558, 'limit_nudge', { agent })
    r.event(1557, 'limit_agent_continued', { agent })
    r.event(1460.01, 'limit_wait', {
      agent,
      workflowWas: 'running',
      detail: 'weekly limit',
      resetAt: l.at(1),
    })
    l.outbox(r, 1460, 'paused')
    r.event(19.99, 'limit_wait_expired', { agent, reason: why })
    await l.verify()
    const log = await l.log(r, [
      'limit nudge',
      'resumed after limit reset',
      'limit wait expired',
      'halted: ' + why,
    ])
    setup(log.filter(e => e.text.startsWith('limit wait:')).length === 2, 'need two limit spans')
    const h = history(await l.show(r)).filter(x => x.kind.startsWith('limit_'))
    match(
      h,
      [
        { kind: 'limit_wait_expired', at: l.at(19.99) },
        { kind: 'limit_wait', at: l.at(1460.01) },
        { kind: 'limit_resumed', at: l.at(1560) },
        { kind: 'limit_wait', at: l.at(1600) },
      ],
      'usage state changes',
    )
  },

  async 'older-insert'(l) {
    const r = l.seed({ since: 80 })
    const original = [70, 60, 50, 40, 30, 20, 10].map(t => [t, 'checkpoint ' + t])
    session(l, r, r.impl, original)
    const peer = session(l, r, r.rev, [[73, 'review begins']])
    await l.verify()
    const log = await l.log(r, ['review begins', ...original.map(x => x[1])])
    const firstShow = await l.call(['show', r.id, '--json'])
    // Save page 1 before the delayed flush. Still exercise the mutation
    // and log oracle when the pre-feature build has no show command.
    let first, id
    if (firstShow.code === 0) {
      id = own(json(firstShow), r).id
      first = await l.page(r, id, '--limit', '2')
    }
    peer.append([55, 'delayed peer write'])
    const after = await l.log(r, ['delayed peer write', 'checkpoint 50', 'checkpoint 60'])
    const pos = after.findIndex(e => e.text === 'delayed peer write')
    setup(
      after.length === log.length + 1 &&
        after[pos - 1]?.text === 'checkpoint 60' &&
        after[pos + 1]?.text === 'checkpoint 50',
      'backfill not inside unread range',
    )
    if (!first) json(firstShow)
    const head = entries(first)
    check(
      head.length > 0 &&
        head.length <= 2 &&
        typeof first.nextCursor === 'string' &&
        first.nextCursor.length,
      'missing head or continuation',
    )
    const expected = log
      .filter(e => [r.impl, r.rev].includes(e.actor))
      .reverse()
      .map(e => e.text)
    eq(
      head.map(e => e.text),
      expected.slice(0, head.length),
      'unexpected first page',
    )
    const seen = []
    let token = first.nextCursor
    for (let n = 0; token !== null; n++) {
      check(n < after.length && typeof token === 'string' && token.length, 'cursor failed to finish')
      const page = await l.page(r, id, '--before', token, '--limit', '20')
      for (const e of entries(page)) if (e.kind === 'message') seen.push(e.text)
      token = page.nextCursor
    }
    // Both snapshots and live views are fine. The original suffix must survive in both.
    eq(
      seen.filter(t => t !== 'delayed peer write'),
      expected.slice(head.length),
      'older original messages',
    )
  },

  async 'outside-resume'(l) {
    const r = l.seed({
      status: 'paused',
      turn: { status: 'pending', request: 'Implement the pending change.' },
    })
    await l.verify()
    const note = 'Owner changed the input fixture'
    await l.log(r, ['Implement the pending change.', 'workflow paused'], [note])
    const previous = await l.call(['show', r.id, '--json'])
    await workflow(l, r, 'resume', '--message', note)
    r.status = 'running'
    await l.verify()
    const log = await l.log(r, [note, 'workflow resumed'])
    const request = log.filter(e => e.text.includes('Implement the pending change.'))
    setup(
      request.length === 1 &&
        request[0].text.includes(note) &&
        request[0].clock === l.at(40).slice(11, 19),
      'resume did not rewrite the original request',
    )
    const id = own(json(previous), r).id
    const updated = entries(await l.page(r, id, '--limit', '500'))
    eq(
      updated.filter(e => e.kind === 'block').map(e => e.text),
      [request[0].text],
      'opening the original turn after an external edit',
    )
  },

  async 'page-prose'(l) {
    const r = l.seed({ impl: 'codex', since: 75 })
    const rows = Array.from({ length: 16 }, (_, i) => [
      65 - i * 3,
      'Detailed audit ' +
        i +
        '\n' +
        ('line ' + i + ' with some context and results\n').repeat(200) +
        'end ' +
        i,
    ])
    session(l, r, r.impl, rows)
    await l.verify()
    const log = await l.log(r, ['Detailed audit 15', 'end 0'])
    const oracle = log.filter(e => e.actor === r.impl).map(e => e.text)
    setup(
      oracle.join('').length > 90000 &&
        oracle.length === rows.length &&
        oracle.every((s, i) => s === rows[i][1] && s.length > 4000),
      'long-message control',
    )
    const id = own(await l.show(r), r).id
    const texts = []
    let flags = []
    for (let n = 0; ; n++) {
      check(n < log.length, 'nonterminating long page')
      const page = await l.page(r, id, '--limit', '500', ...flags)
      texts.push(
        ...entries(page)
          .filter(e => e.actor === r.impl && e.kind === 'message')
          .map(e => e.text),
      )
      if (page.nextCursor === null) break
      check(typeof page.nextCursor === 'string', 'invalid long page cursor')
      flags = ['--before', page.nextCursor]
    }
    eq(texts.length, oracle.length, 'long messages')
    oracle
      .reverse()
      .forEach((s, i) =>
        check(
          texts[i] === s,
          'message ' + i + ' changed (' + texts[i].length + ' of ' + s.length + ' characters)',
        ),
      )
  },
}
