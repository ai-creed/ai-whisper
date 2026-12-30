import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, inspect } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

export const has = p => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
export function check(ok, msg) { if (!ok) throw Error(msg); }
export const short = s => String(s).replace(/\s+/g, ' ').trim().slice(0, 210);
export function same(actual, expected, label) {
  if (isDeepStrictEqual(actual, expected)) return;
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    for (const k of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if (!Object.hasOwn(actual,k)) throw Error(`${label}: missing ${k}`);
      if (!Object.hasOwn(expected,k)) throw Error(`${label}: unexpected ${k}`);
      if (!isDeepStrictEqual(actual[k],expected[k])) same(actual[k],expected[k],label + ' ' + k);
    }
  }
  const show = x => short(inspect(x)).slice(0,75);
  throw Error(`${label}: expected ${show(expected)}, got ${show(actual)}`);
}
const mkdir = p => fs.mkdirSync(p, { recursive: true });
const groups = new Set();
function kill(pid) {
  if (!pid) return;
  try { process.kill(-pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  groups.delete(pid);
}
const roots = new Set();
function clean(path) {
  fs.rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  roots.delete(path);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => {
  for (const pid of groups) kill(pid);
  for (const path of roots) clean(path);
  process.exit(sig === 'SIGINT' ? 130 : 143);
});

export function envFor(dir, gitDir) {
  const home = join(dir, 'home');
  mkdir(home);
  const path = gitDir ? [gitDir, dirname(process.execPath), '/usr/bin', '/bin'].join(':')
    : process.env.PATH.split(':').filter(p => p.startsWith('/')).join(':');
  return {
    HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PATH: path, TMPDIR: dir, LC_ALL: 'C',
    AI_WHISPER_STATE_ROOT: join(dir, 'state'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Run Fixture', GIT_COMMITTER_NAME: 'Run Fixture',
    GIT_AUTHOR_EMAIL: 'run@example.invalid', GIT_COMMITTER_EMAIL: 'run@example.invalid',
    GIT_CEILING_DIRECTORIES: dir, NO_COLOR: '1'
  };
}
export function temp() {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'remove-check-')));
  roots.add(dir);
  return dir;
}
export function version(gitDir) {
  const cwd = temp();
  try {
    const r = gitResult(cwd, envFor(cwd, gitDir), ['--version']);
    check(r.status === 0, 'Cannot execute git: ' + (r.error ?? r.stderr));
    return r.stdout.trim();
  } finally { clean(cwd); }
}
function gitResult(cwd, env, args, input) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: 8000, input, killSignal: 'SIGKILL' });
  if (r.error) throw r.error;
  return r;
}
export function files(root, locksOnly = false) {
  const result = {};
  function walk(rel) {
    const p = join(root, rel), st = fs.lstatSync(p);
    if (st.isDirectory()) {
      if (!locksOnly) result[rel] = 'dir';
      for (const n of fs.readdirSync(p)) {
        if (!rel && n === '.git' && fs.lstatSync(join(p, n)).isDirectory()) continue;
        walk(join(rel, n));
      }
    } else if (!locksOnly || rel.endsWith('.lock')) {
      result[rel] = st.isSymbolicLink() ? 'link:' + fs.readlinkSync(p)
        : st.mode + ':' + fs.readFileSync(p, 'base64');
    }
  }
  if (has(root)) walk('');
  return result;
}
export function refs(f, repo) {
  return f.git(repo, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)').split('\n').filter(Boolean);
}
const sha = data => createHash('sha256').update(data).digest('hex');

export class Fixture {
  constructor(cli, gitDir) {
    this.cli = cli;
    this.dir = temp();
    this.env = envFor(this.dir, gitDir);
    this.state = this.env.AI_WHISPER_STATE_ROOT;
    this.runsDir = join(this.state, 'auto-runs');
    this.runs = [];
    this.repos = [];
    this.hosts = [];
    this.observed = [];
    this.testing = false;
  }
  init(format = 'sha1') {
    mkdir(this.runsDir);
    this.db = new DatabaseSync(join(this.state, 'state.db'));
    this.db.exec(`
      CREATE TABLE workflows(workflow_id TEXT PRIMARY KEY, status TEXT, halt_reason TEXT, updated_at TEXT);
      CREATE TABLE workflow_phases(workflow_id, phase_run_id, phase_index, phase_name, outcome, chain_id, started_at);
      CREATE TABLE relay_chains(chain_id, current_round);`);
    this.root = this.repo('project', format);
  }
  repo(name, format = 'sha1') {
    const root = join(this.dir, name);
    mkdir(root);
    this.git(root, 'init', '-q', '-b', 'main', '--object-format=' + format);
    this.repos.push(root);
    this.git(root, 'config', 'core.filesRefLockTimeout', '40');
    this.git(root, 'config', 'core.packedRefsTimeout', '60');
    fs.writeFileSync(join(root, 'spec.md'), 'Fix the example\n');
    fs.writeFileSync(join(root, '.gitignore'), '.worktrees/\ncache/\n');
    this.git(root, 'add', '.');
    this.git(root, 'commit', '-qm', 'base');
    return root;
  }
  raw(cwd, args, env = {}, input) { return gitResult(cwd, { ...this.env, ...env }, args, input); }
  git(cwd, ...args) {
    const r = this.raw(cwd, args);
    check(r.status === 0, 'git ' + args.join(' ') + ': ' + short(r.stderr || r.signal));
    return r.stdout.trim();
  }
  host() {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},60000)'],
      { cwd: this.dir, env: this.env, detached: true, stdio: 'ignore' });
    check(child.pid, 'could not launch host fixture');
    groups.add(child.pid);
    this.hosts.push(child);
    // A live pid with unreadable recorded start time is alive for list/wait.
    return { pid: child.pid, startTime: '' };
  }
  add(state = 'done', opts = {}) {
    const i = this.runs.length + 1;
    const name = opts.name ?? 'issue-' + i, branch = opts.branch ?? 'feat/' + name;
    const repo = opts.repo ?? this.root, wt = join(repo, '.worktrees', name);
    const base = this.git(repo, 'rev-parse', 'HEAD');
    this.git(repo, 'worktree', 'add', '-q', '-b', branch, wt, base);
    this.git(wt, 'commit', '-qm', 'unmerged ' + name, '--allow-empty');
    const tip = this.git(wt, 'rev-parse', 'HEAD'), ref = 'refs/heads/' + branch;
    same(this.git(wt, 'symbolic-ref', 'HEAD'), ref, 'initial branch');
    same(this.git(repo, 'rev-parse', ref), tip, 'initial tip');
    same(this.git(wt, 'status', '--porcelain', '-uall'), '', 'initial worktree');
    same(this.raw(repo, ['merge-base', '--is-ancestor', tip, base]).status, 1, 'unmerged');
    const createdAt = new Date(Date.now() - 7200000 + i * 1000).toISOString();
    const id = 'ar_' + createdAt.replace(/\D/g, '').slice(0, 14) + '_' + i.toString(16).padStart(8, '0');
    const dir = join(this.runsDir, id);
    mkdir(dir);
    const live = ['running','starting','halted','limit_wait','stalled'].includes(state);
    const host = opts.host ?? (live ? this.host() : null);
    const workflowId = opts.stopped || ['setup_failed','starting'].includes(state) ? null : 'workflow-' + i;
    const row = {
      runId: id, name, repoRoot: repo, worktree: wt, branch, baseCommit: base,
      specPath: 'spec.md', specSha256: sha(fs.readFileSync(join(wt, 'spec.md'))),
      implementer: 'claude', reviewer: 'codex', maxJudgementResumes: 2, setupCommand: null,
      workflowType: 'spec-driven-development', createdAt, host, workflowId,
      collabId: workflowId ? 'collab-' + i : null
    };
    const events = [];
    const at = state === 'stalled' ? createdAt : new Date().toISOString();
    const event = (type, fields) => events.push(JSON.stringify({ at, type, ...fields }));
    if (workflowId) {
      const status = ['done','canceled','halted'].includes(state) ? state : 'running';
      this.db.prepare('INSERT INTO workflows VALUES (?,?,?,?)').run(workflowId, status,
        status === 'halted' ? 'review required' : null, at);
      event('workflow_started', { workflowId });
      if (state === 'parked') event('parked', { condition: 'pair_lost|running|' + at + '|none', reason: 'waiting for operator' });
      if (state === 'limit_wait') event('limit_wait');
    }
    if (state === 'setup_failed' || opts.stopped) event('setup_failed', { detail: 'build failed' });
    if (opts.restart) event('restart');
    if (opts.stopped || opts.restart) event('stopped');
    fs.writeFileSync(join(dir, 'run.json'), JSON.stringify(row, null, 2) + '\n');
    fs.writeFileSync(join(dir, 'events.jsonl'), events.join('\n') + '\n');
    const log = join(dir, 'mount-claude.log');
    fs.writeFileSync(log, 'mount output\n');
    fs.utimesSync(log, new Date(at), new Date(at));
    const r = { id, name, repo, wt, branch, ref, tip, base, dir, state, host, at };
    this.runs.push(r);
    return r;
  }
  async cliCall(args, env = {}, cwd = this.dir) {
    return new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [this.cli, 'auto-run', ...args], {
        cwd, env: { ...this.env, ...env }, detached: true, stdio: ['ignore','pipe','pipe']
      });
      if (p.pid) groups.add(p.pid);
      let out = '', err = '', timedOut = false;
      const timer = setTimeout(() => { timedOut = true; kill(p.pid); }, 15000);
      p.stdout.setEncoding('utf8').on('data', s => { out += s; });
      p.stderr.setEncoding('utf8').on('data', s => { err += s; });
      p.on('error', reject);
      p.on('close', (code, signal) => {
        clearTimeout(timer);
        kill(p.pid);
        if (timedOut || signal) reject(Error(timedOut ? 'CLI timeout' : 'CLI signal ' + signal));
        else resolve({ code, out, err });
      });
    });
  }
  remove(r, { run = r.name, head = r.tip, flags = ['--json'], env, cwd } = {}) {
    check(this.testing, 'fixture not verified');
    return this.cliCall(['remove', run, ...(head === null ? [] : ['--expect-head', head]), ...flags], env, cwd);
  }
  async list(expected) {
    const result = await this.cliCall(['list','--json']);
    check(result.code === 0, 'list failed: ' + short(result.err));
    const data = JSON.parse(result.out);
    same(data.schemaVersion, 1, 'list schema');
    same(data.runs.map(x => x.id).sort(), expected.map(r => r.id).sort(), 'list ids');
    for (const r of expected) {
      const row = data.runs.find(x => x.id === r.id);
      for (const [k,v] of Object.entries({ name:r.name, state:r.state, worktree:r.wt,
        branch:r.branch, repoRoot:r.repo, baseCommit:r.base })) same(row[k], v, 'list ' + r.name + ' ' + k);
    }
    return data.runs;
  }
  snapshot() {
    return {
      records: files(this.runsDir),
      repos: this.repos.map(p => ({
        content: files(p), refs: refs(this,p), worktrees: this.git(p,'worktree','list','--porcelain'),
        locks: files(join(p,'.git'),true)
      })),
      indexes: this.runs.map(r => has(join(r.wt,'.git')) ? this.git(r.wt,'ls-files','--stage') : null)
    };
  }
  async ready() {
    check(this.runs.length, 'no fixtures');
    const rows = await this.list(this.runs);
    this.observed = rows.map(r => r.state);
    this.alive();
    this.before = this.snapshot();
    this.testing = true;
    return rows;
  }
  alive() {
    for (const child of this.hosts) {
      check(child.exitCode === null && child.signalCode === null, 'fixture host exited');
      process.kill(child.pid, 0);
    }
  }
  kept(before = this.before) {
    this.alive();
    const now = this.snapshot();
    for (const k of ['records', 'indexes']) same(now[k], before[k], 'changed ' + k);
    now.repos.forEach((repo,i) => {
      for (const k in repo) same(repo[k], before.repos[i][k], 'changed ' + k);
    });
  }
  async gone(r, before = this.before) {
    for (const path of [r.dir, r.wt]) check(!has(path), 'left ' + path);
    const idx = this.repos.findIndex(p => p === r.repo || r.repo.startsWith(p + '/'));
    check(idx >= 0, 'unexpected repository');
    for (const [i,p] of this.repos.entries()) {
      const prior = before.repos[i];
      same(refs(this,p), prior.refs.filter(x => i !== idx || !x.startsWith(r.ref + ' ')), 'remaining refs');
      same(files(join(p,'.git'),true), prior.locks, 'locks');
      const now = files(p);
      const removed = relative(p, r.wt) + '/';
      for (const [path, value] of Object.entries(prior.content)) {
        if (value !== 'dir' && !path.startsWith(removed))
          same(now[path],value,'unrelated file ' + path);
      }
      const remaining = this.git(p,'worktree','list','--porcelain').split('\n\n');
      const priorTrees = prior.worktrees.split('\n\n').filter(entry => entry.split('\n')[0] !== 'worktree ' + r.wt);
      same(remaining,priorTrees,'remaining worktrees');
    }
    same(this.raw(r.repo,['show-ref','--verify','--quiet',r.ref]).status, 1, 'branch still exists');
    const siblings = this.runs.filter(x => x !== r);
    const kept = Object.fromEntries(Object.entries(before.records).filter(([path]) => path.split('/')[0] !== r.id));
    if (siblings.length || has(this.runsDir)) same(files(this.runsDir), kept, 'other records');
    await this.list(siblings);
  }
  probe(mode,r,extra = {}) {
    const bin = join(this.dir,'shim');
    mkdir(bin);
    const log = join(this.dir,'probe.jsonl');
    const module = fileURLToPath(new URL('./git-probe.mjs', import.meta.url));
    const conf = { mode, log, path:this.env.PATH, wt:r.wt, ref:r.ref, repo:r.repo, tip:r.tip, base:r.base, ...extra };
    fs.writeFileSync(join(bin,'config.json'), JSON.stringify(conf));
    const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
    fs.writeFileSync(join(bin,'git'), '#!/bin/sh\nexec ' + [process.execPath,module,bin].map(quote).join(' ') + ' "$@"\n', { mode:0o755 });
    const env = { PATH:bin + ':' + this.env.PATH };
    const events = () => fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
    const smoke = this.raw(this.dir,['-c','color.ui=false','-C',r.repo,'worktree','list','--porcelain'],env);
    same(smoke.status,0,'probe: ' + smoke.stderr);
    check(smoke.stdout.includes('worktree ' + r.repo) && events().some(e => e.cmd === 'worktree' && e.op === 'list'), 'probe routing');
    return {env,events};
  }
  finish() {
    for (const h of this.hosts) kill(h.pid);
    this.db?.close();
    clean(this.dir);
  }
}
