// Adapted from the supplied first-round Codex harness. All build interaction is by subprocess or file.
import * as fs from 'node:fs'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { DatabaseSync } from 'node:sqlite'

export class Fail extends Error {}
export class Skip extends Error {}
export function setup(ok, msg) {
  if (!ok) throw new Error(msg)
}
export function check(ok, msg) {
  if (!ok) throw new Fail(msg)
}
export function short(x) {
  return String(JSON.stringify(x)).slice(0, 135)
}
export function eq(value, want, what) {
  check(isDeepStrictEqual(value, want), what + ' expected ' + short(want) + ', got ' + short(value))
}
export function match(obj, expected, path = 'value') {
  if (Array.isArray(expected)) {
    check(Array.isArray(obj), path + ' missing array')
    eq(obj.length, expected.length, path + '.length')
    expected.forEach((item, i) => match(obj[i], item, path + '[' + i + ']'))
  } else if (expected && typeof expected === 'object') {
    check(
      obj && typeof obj === 'object' && !Array.isArray(obj),
      path + ' expected object, got ' + short(obj),
    )
    for (const [key, v] of Object.entries(expected)) match(obj[key], v, path + '.' + key)
  } else if (typeof expected === 'string' && /^\d{4}-\d\d-\d\dT.*Z$/.test(expected)) {
    check(
      typeof obj === 'string' && /^\d{4}-\d\d-\d\dT/.test(obj) && Date.parse(obj) === Date.parse(expected),
      path + ' expected ' + expected + ' got ' + short(obj),
    )
  } else eq(obj, expected, path)
}
export const mkdir = p => fs.mkdirSync(p, { recursive: true })
export const read = p => fs.readFileSync(p, 'utf8')
export function put(p, body) {
  mkdir(dirname(p))
  fs.writeFileSync(p, body)
  setup(read(p) === body, 'fixture write ' + p)
  return p
}
export function touch(p, iso) {
  fs.utimesSync(p, new Date(iso), new Date(iso))
  setup(Math.abs(fs.statSync(p).mtimeMs - Date.parse(iso)) < 2, 'mtime setup ' + p)
}
export const line = obj => JSON.stringify(obj) + '\n'
export const hash = value => createHash('sha256').update(value).digest('hex')
const hex = (n = 8) => randomBytes(n).toString('hex')
export function snapshot(dir) {
  const files = {}
  function visit(p) {
    const s = fs.lstatSync(p, { bigint: true })
    const k = p.slice(dir.length)
    if (s.isDirectory()) {
      files[k] = ['dir', String(s.mtimeNs), String(s.ino)]
      for (const n of fs.readdirSync(p)) visit(join(p, n))
    } else
      files[k] = [
        String(s.ctimeNs),
        String(s.mtimeNs),
        String(s.ino),
        s.isFile() ? hash(fs.readFileSync(p)) : 'link',
      ]
  }
  visit(dir)
  return files
}
export function unchanged(root, before) {
  const after = snapshot(root)
  for (const p of new Set([...Object.keys(before), ...Object.keys(after)]))
    check(isDeepStrictEqual(before[p], after[p]), 'command changed ' + (p || 'root directory'))
}

export function success(r) {
  check(r.code === 0, r.label + ' exit ' + (r.signal || r.code) + ' ' + r.err.slice(0, 160))
  return r.out
}
export function json(r) {
  const s = success(r)
  try {
    return JSON.parse(s)
  } catch {
    throw new Fail(r.label + ' invalid JSON ' + short(s))
  }
}
export const origin = str => ({ AI_WHISPER_ORIGIN: str })
export const plan = 'plan-execution'
export const phases = ['spec-refining', 'plan-writing', plan, 'code-review']
export class Lab {
  constructor(opts) {
    this.cli = opts.cli
    this.root = fs.realpathSync(fs.mkdtempSync('/tmp/ws-round2-'))
    this.home = join(this.root, 'h')
    this.repo = join(this.root, 'r')
    this.state = join(this.root, 's')
    this.dbPath = join(this.state, 'state.db')
    const tmp = join(this.root, 't')
    for (const dir of [this.home, this.repo, this.state, tmp]) mkdir(dir)
    this.env = {
      PATH: [opts['git-dir'], process.env.PATH].filter(Boolean).join(':'),
      HOME: this.home,
      USER: 'tester',
      AI_WHISPER_NO_UPDATE_CHECK: '1',
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
      TZ: 'UTC',
      LANG: 'C.UTF-8',
      AI_WHISPER_STATE_ROOT: this.state,
      AI_WHISPER_NOTICE_STRICT: '1',
      AUTO_RUN_TRUST_CLAUDE_JSON: join(this.root, 'trust/claude.json'),
      AUTO_RUN_TRUST_CODEX_TOML: join(this.root, 'trust/codex.toml'),
      AI_WHISPER_CLAUDE_CMD: join(this.root, 'probe'),
      AI_WHISPER_CODEX_CMD: join(this.root, 'probe'),
      GIT_CONFIG_NOSYSTEM: '1',
    }
    this.now = Math.floor(Date.now() / 1000) * 1000
    this.at = mins => new Date(this.now - Math.round(mins * 60000)).toISOString()
    this.children = new Set()
    this.runs = []
  }
  launch(args, env = {}, timeout = 25000, cliPrefix = ['auto-run']) {
    const label = args.slice(0, 4).join(' ')
    const proc = spawn(process.execPath, [this.cli, ...cliPrefix, ...args], {
      cwd: this.repo,
      env: { ...this.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '',
      err = '',
      problem
    const kill = () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
    }
    const timer = setTimeout(() => {
      problem = new Fail(label + ' timed out')
      kill()
    }, timeout)
    const handle = { proc, kill }
    this.children.add(handle)
    handle.done = new Promise(resolve => {
      proc.once('error', error => {
        problem = error
      })
      proc.stdout.setEncoding('utf8').on('data', s => {
        out += s
      })
      proc.stderr.setEncoding('utf8').on('data', s => {
        err += s
      })
      proc.once('close', (code, signal) => {
        clearTimeout(timer)
        this.children.delete(handle)
        resolve({ label, code, signal, out, err, problem, pid: proc.pid })
      })
    })
    return handle
  }
  async call(...args) {
    const r = await this.launch(...args).done
    if (r.problem) throw r.problem
    return r
  }
  async init() {
    // No collab exists. This makes the CLI install its complete state schema in a private DB.
    setup(fs.readdirSync(this.state).length === 0, 'state root not empty')
    const r = await this.call(['collab', 'stop'], {}, 20000, [])
    this.exitedPid = r.pid
    setup(fs.existsSync(this.dbPath) && r.pid, 'no schema ' + r.err)
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=DELETE;')
    setup(this.db.prepare('SELECT count(*) AS n FROM workflows').get().n === 0, 'expected clean DB')
  }
  sql(statement, ...args) {
    return this.db.prepare(statement).run(...args)
  }
  insert(table, fields) {
    const names = Object.keys(fields)
    const result = this.sql(
      'INSERT INTO ' +
        table +
        ' (' +
        names.join(',') +
        ') VALUES (' +
        names.map(() => '?').join(',') +
        ')',
      ...Object.values(fields),
    )
    setup(result.changes === 1, 'no new ' + table)
  }
  lock() {
    this.db.exec('BEGIN EXCLUSIVE')
    const probe = new DatabaseSync(this.dbPath, { readOnly: true })
    let locked = false
    try {
      probe.prepare('SELECT * FROM workflows').all()
    } catch (e) {
      locked = e.errcode === 5 || /locked|busy/i.test(e.message)
    } finally {
      probe.close()
    }
    setup(locked, 'exclusive lock did not block probe')
  }
  async close() {
    const jobs = [...this.children]
    jobs.forEach(j => j.kill())
    await Promise.all(jobs.map(j => j.done))
    try {
      this.db?.close()
    } finally {
      fs.rmSync(this.root, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 })
    }
  }
  async list(flags = [], env = {}) {
    const doc = json(await this.call(['list', '--json', ...flags], env))
    check(Array.isArray(doc?.runs), 'missing runs array')
    check(
      doc.runs.every(x => x && typeof x === 'object'),
      'malformed run',
    )
    return doc
  }
  async show(r, flags = [], env = {}) {
    const doc = json(await this.call(['show', typeof r === 'string' ? r : r.id, '--json', ...flags], env))
    check(doc && typeof doc === 'object' && !Array.isArray(doc), 'show did not return an object')
    return doc
  }
  async page(r, id, ...flags) {
    check(typeof id === 'string' && id.length > 0, 'missing turn id')
    return this.show(r, ['--turn', id, ...flags])
  }
  async verify(...targets) {
    // Legacy surface only. Never use the new fields as evidence of setup.
    const runs = targets.length ? targets : this.runs
    setup(runs.length > 0, 'no controls')
    for (const r of runs) {
      setup(JSON.parse(read(join(r.dir, 'run.json'))).runId === r.id, 'record not written')
      if (r.record.workflowId) {
        const w = this.db.prepare('SELECT * FROM workflows WHERE workflow_id=?').get(r.record.workflowId)
        setup(w?.status === r.status, 'bad workflow ' + r.name)
        if (r.phase)
          setup(
            this.db
              .prepare('SELECT count(*) n FROM workflow_phases WHERE workflow_id=? AND phase_name=?')
              .get(r.record.workflowId, r.phase).n > 0,
            'missing phase',
          )
      }
    }
    const doc = await this.list()
    for (const r of runs) {
      const row = doc.runs.find(x => x.id === r.id)
      check(row, 'list lost seeded ' + r.name)
      setup(
        row.state === r.state && row.phase === r.phase,
        'control ' +
          r.name +
          ' expected ' +
          r.state +
          '/' +
          r.phase +
          ' got ' +
          row.state +
          '/' +
          row.phase,
      )
    }
    return doc
  }
  seed(o = {}) {
    const { at } = this
    const n = this.runs.length
    const name = o.name ?? 'topic-' + n
    const age = o.age ?? 120 + n
    const createdAt = at(age)
    const state = o.state ?? 'running'
    const status =
      o.status ?? { parked: 'halted', halted: 'halted', canceled: 'canceled' }[state] ?? 'running'
    const workflow = state !== 'starting'
    const phase = workflow && o.phase !== null ? (o.phase ?? plan) : null
    const updated = o.updated ?? 10
    const halt =
      o.halt ??
      (status === 'halted' ? 'review blocked' : status === 'canceled' ? 'canceled by operator' : null)
    const dead = state === 'canceled'
    // The CLI that initialized the DB has exited. A live host with an empty
    // recorded start time exercises the documented lenient liveness rule.
    const host = { pid: dead ? this.exitedPid : process.pid, startTime: dead ? '1' : '' }
    const id = 'ar_' + createdAt.slice(0, 19).replace(/\D/g, '') + '_' + hex(4)
    const dir = join(this.state, 'auto-runs', id)
    const worktree = join(this.repo, '.worktrees', name)
    const impl = o.impl ?? 'claude',
      rev = impl === 'claude' ? 'codex' : 'claude'
    const cid = workflow ? 'collab_' + hex() : null,
      wid = workflow ? 'wf_' + hex() : null
    const record = {
      runId: id,
      name,
      repoRoot: this.repo,
      worktree,
      branch: 'feat/' + name,
      baseCommit: hex(20),
      specPath: 'docs/spec.md',
      specSha256: hash('# Greeting\n'),
      implementer: impl,
      reviewer: rev,
      maxJudgementResumes: 2,
      setupCommand: null,
      createdAt,
      host,
      collabId: cid,
      workflowId: wid,
      workflowType: 'spec-driven-development',
    }
    const r = {
      name,
      id,
      dir,
      record,
      state,
      status,
      phase,
      worktree,
      impl,
      rev,
      cid,
      wid,
      age,
      events: [],
      attempts: [],
    }
    this.runs.push(r)
    put(join(dir, 'run.json'), JSON.stringify(record, null, 2) + '\n')
    if (o.tree !== false) mkdir(worktree)
    r.event = (mins, type, data = {}) => {
      const event = { at: at(mins), type, ...data }
      r.events.push(event)
      r.events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      put(join(dir, 'events.jsonl'), r.events.map(line).join(''))
      return event
    }
    r.mount = (agent, mins) => {
      const file = put(join(dir, 'mount-' + agent + '.log'), '\x1b[2K\rWorking …\n')
      touch(file, at(mins))
      return file
    }
    r.event(age - 0.1, 'host_started', { pid: host.pid })
    if (workflow) {
      r.event(age - 1, 'pair_bound', { collabId: cid })
      r.event(age - 2, 'workflow_started', { workflowId: wid })
      this.insert('collab', {
        collab_id: cid,
        workspace_root: worktree,
        workspace_id: hash(worktree).slice(0, 16),
        display_name: name,
        status: dead ? 'stopped' : 'active',
        created_at: createdAt,
        updated_at: at(updated),
        orchestrator_enabled: 1,
      })
      for (const agent of [impl, rev])
        this.insert('session_binding', {
          collab_id: cid,
          agent_type: agent,
          binding_state: 'bound',
          active_session_id: 'session_' + hex(),
          binding_source: 'adopted',
          updated_at: at(age - 1),
        })
      this.insert('workflows', {
        workflow_id: wid,
        collab_id: cid,
        workflow_type: record.workflowType,
        spec_path: record.specPath,
        role_bindings: JSON.stringify({ implementer: impl, reviewer: rev }),
        status,
        current_phase_index: Math.max(0, phases.indexOf(phase)),
        halt_reason: halt,
        created_at: at(age - 2),
        updated_at: at(updated),
      })
      this.outbox(r, age - 2, 'created')
      if (status === 'paused') this.outbox(r, updated, 'paused')
      if (status === 'canceled') this.outbox(r, updated, 'canceled')
    }
    if (phase) {
      const end = !o.bare && ['halted', 'canceled'].includes(status) ? updated : null
      const p = this.attempt(r, phase, o.since ?? Math.max(40, updated + 5), end, {
        reason: o.bare ? null : halt,
        round: o.round ?? 1,
      })
      const target = ['code-review', 'spec-refining'].includes(phase) ? rev : impl
      const closed = status === 'halted' && !o.bare ? { failed: updated } : {}
      this.handoff(r, p, p.start, target, { ...closed, ...o.turn })
      if (status === 'halted')
        r.event(updated - 0.02, 'workflow_status', {
          status,
          haltReason: halt,
          statusAt: at(updated),
          phaseRunId: o.bare ? null : p.id,
        })
    }
    if (state === 'parked')
      r.event(updated - 1, 'parked', {
        reason: 'needs operator',
        outcome: 'halted',
        condition: 'halted|halted|' + at(updated) + '|' + host.pid,
      })
    if (dead) r.event(updated - 0.2, 'host_exited', { exit: state })
    return r
  }
  outbox(r, t, action) {
    this.insert('workflow_event_outbox', {
      collab_id: r.cid,
      event_name: 'workflow.' + action,
      payload_json: JSON.stringify({ workflowId: r.wid }),
      created_at: this.at(t),
    })
  }
  attempt(r, name, start, end = null, o = {}) {
    const id = 'wfp_' + hex(),
      chain = 'chain_' + hex()
    const outcome = end === null ? null : r.status === 'canceled' ? 'superseded' : 'escalated'
    const p = { id, chain, start, end, name, round: o.round ?? 1, outcome }
    r.attempts.push(p)
    this.insert('workflow_phases', {
      phase_run_id: id,
      workflow_id: r.wid,
      phase_name: name,
      phase_index: phases.indexOf(name),
      chain_id: chain,
      started_at: this.at(start),
      ended_at: end === null ? null : this.at(end),
      outcome,
    })
    this.insert('relay_chains', {
      chain_id: chain,
      collab_id: r.cid,
      status: outcome === 'superseded' ? 'abandoned' : (outcome ?? 'active'),
      current_round: p.round,
      max_rounds: p.name === plan ? 1 : 5,
      terminal_reason: o.reason ?? null,
      created_at: this.at(start),
      updated_at: this.at(end ?? start),
    })
    return p
  }
  handoff(r, p, start, target, o = {}) {
    const id = 'handoff_' + hex()
    const sender = target === r.impl ? r.rev : r.impl
    const status = o.status ?? (o.failed != null ? 'failed' : 'accepted')
    const end = o.failed
    const text = o.request ?? 'Please ' + (target === r.rev ? 'review' : 'implement') + ' the greeting.'
    const at = this.at
    this.insert('relay_handoff', {
      handoff_id: id,
      collab_id: r.cid,
      workflow_id: r.wid,
      phase_run_id: p.id,
      chain_id: p.chain,
      round_number: o.round ?? p.round,
      handoff_step: o.step ?? (target === r.rev ? 'review' : p.name === plan ? 'execute' : 'implement'),
      sender_agent: sender,
      target_agent: target,
      status,
      request_text: text,
      root_request_text: text,
      parent_handoff_id: null,
      orchestrator_status: 'idle',
      created_at: at(start),
      accepted_at: ['pending', 'deferred'].includes(status) ? null : at(start - 0.05),
      deferred_at: status === 'deferred' ? at(start - 0.05) : null,
      resolved_at: end == null ? null : at(end),
      last_activity_at: at(end ?? (status === 'pending' ? start : start - 0.05)),
      handback_text: null,
      evaluator_verdict: null,
      evaluator_evaluated_at: null,
    })
    p.handoff = id
    const open = p.end === null && end == null
    this.sql('DELETE FROM relay_turn_state WHERE collab_id=?', r.cid)
    this.insert('relay_turn_state', {
      collab_id: r.cid,
      turn_owner: open ? target : p.end === null ? sender : 'none',
      waiting_agent: open ? sender : null,
      unresolved_handoff_id: open ? id : null,
      handoff_state: open ? status : 'idle',
      updated_at: at(p.end ?? end ?? start),
      orchestrator_enabled: 1,
      current_round: p.round,
      max_rounds: p.name === plan ? 1 : 5,
      chain_status: p.outcome === 'superseded' ? 'abandoned' : (p.outcome ?? 'active'),
    })
    if (p.end !== null)
      this.sql('UPDATE relay_chains SET terminal_handoff_id=? WHERE chain_id=?', id, p.chain)
    return id
  }
  async log(r, markers = [], absent = []) {
    const result = await this.call(['log', r.id])
    setup(result.code === 0, 'log failed ' + result.err.slice(0, 160))
    const raw = result.out
    setup(!raw.includes("workflow's history could not be read"), 'timeline missing DB')
    for (const s of markers) setup(raw.includes(s), 'baseline log missing ' + short(s))
    for (const s of absent) setup(!raw.includes(s), 'unexpected baseline log entry ' + short(s))
    // The base log has one header per entry and four-space-indented continuations.
    const entries = []
    for (const row of raw.split('\n')) {
      const m = /^(\d\d:\d\d:\d\d) \[([^ \]]+)(?: → [^\]]+)?\] (.*)$/.exec(row)
      if (m) entries.push({ clock: m[1], actor: m[2], text: m[3] })
      else if (row.startsWith('    ') && entries.length) entries.at(-1).text += '\n' + row.slice(4)
    }
    setup(entries.length && entries.some(e => e.text === 'host started'), 'bad log control')
    for (const p of r.attempts)
      setup(
        entries.some(e => e.text === 'phase ' + p.name + ' started'),
        'phase missing in log',
      )
    return entries
  }
}

export function session(l, r, agent, records, opt = {}) {
  const id = opt.id ?? randomUUID(),
    cwd = opt.cwd ?? r.worktree,
    start = l.at(opt.start ?? r.age - 0.5)
  const claude = agent === 'claude'
  const file =
    opt.file ??
    (claude
      ? join(l.home, '.claude/projects', cwd.replace(/[^A-Za-z0-9-]/g, '-'), id + '.jsonl')
      : join(
          l.home,
          '.codex/sessions',
          start.slice(0, 10).replaceAll('-', '/'),
          'rollout-' + start.slice(0, 19).replaceAll(':', '-') + '-' + id + '.jsonl',
        ))
  const head = claude
    ? {
        type: 'user',
        timestamp: start,
        cwd,
        sessionId: id,
        isSidechain: !!opt.child,
        message: { role: 'user', content: 'Please add the greeting.' },
      }
    : {
        timestamp: start,
        type: 'session_meta',
        payload: { id, timestamp: start, cwd, source: 'cli', ...opt.meta },
      }
  function encode([t, text]) {
    const timestamp = l.at(t)
    if (claude)
      return line({
        type: 'assistant',
        cwd,
        timestamp,
        sessionId: id,
        isSidechain: !!opt.child,
        message: { id: 'msg_' + hex(), role: 'assistant', content: [{ type: 'text', text }] },
      })
    return line({
      timestamp,
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
    })
  }
  const content = line(head) + records.map(encode).join('')
  put(file, content)
  touch(file, l.at(opt.mtime ?? records.at(-1)?.[0] ?? opt.start ?? r.age - 0.5))
  return { file, id, append: (...rows) => fs.appendFileSync(file, rows.map(encode).join('')) }
}
export const complete = id => 'Task ' + id + ': complete (commits ab12cde..fabcd12, review clean)'
export const base = id => 'Task ' + id + ': base ' + 'ab12cde'.repeat(5) + 'abcdef'.slice(0, 5)
export function ledger(r, log = [base('1')], o = {}) {
  const slug = o.slug ?? 'greeting'
  const name = 'docs/plans/' + slug + '.md'
  const file = join(r.worktree, name)
  const folder = join(r.worktree, '.ai-whisper/plan-execution', slug)
  const path = o.absolute ? file : name
  const planBody =
    '# Greeting implementation plan\n\n' +
    (o.body ??
      ['1', '2', '3'].map(i => '### Task ' + i + ': Step ' + i + '\n\n- [ ] Run tests.\n').join('\n'))
  put(file, planBody)
  put(join(folder, 'plan-path'), name + '\n')
  const progress = put(
    join(folder, 'progress.md'),
    [
      '# Plan-execution ledger — plan: ' + path,
      '',
      '## Departures from the plan',
      '',
      '## Log',
      'Build base: ' + r.record.baseCommit,
      ...log,
      '',
    ].join('\n'),
  )
  return { file, folder, progress }
}
export async function until(probe, ms, msg) {
  const end = Date.now() + ms
  do {
    const value = await probe()
    if (value) return value
    await sleep(180)
  } while (Date.now() < end)
  throw new Fail(msg)
}

// These commands perform their transitions locally. The registration is for
// connectToWorkspaceBroker's lookup. There is no daemon, socket or live pair.
export async function workflow(l, r, verb, ...args) {
  l.insert('broker_daemon', {
    collab_id: r.cid,
    host: '127.0.0.1',
    port: 32007,
    pid: process.pid,
    started_at: l.at(110),
    last_heartbeat_at: new Date().toISOString(),
  })
  const response = await l.call(
    ['workflow', verb, r.wid, '--workspace', r.worktree, ...args],
    {},
    25000,
    [],
  )
  setup(response.code === 0, 'workflow ' + verb + ' control ' + response.err)
}
