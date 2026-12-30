import * as fs from 'node:fs';
import { join } from 'node:path';
import { check, same, short, files, has, refs } from './fixture.mjs';

export const cases = [];
function test(id, category, run, format = 'sha1') { cases.push({id, category, run, format}); }

function status(x, want) {
  const allowed = Array.isArray(want) ? want : [want];
  check(allowed.includes(x.code), 'expected exit ' + allowed.join('/') + ', got ' + x.code + ' ' + short(x.err || x.out));
  if (x.code === 0) same(x.err, '', 'success stderr');
  else {
    same(x.out, '', 'failure stdout');
    check(x.err.trim(), 'no reason on stderr');
  }
}
function mentions(x, re) { check(re.test(x.err), 'missing ' + re + ' in ' + short(x.err)); }
function refuse(f, x, reason, code = 3) {
  status(x,code);
  f.kept();
  if (reason) mentions(x,reason);
}
function result(x,r,form = 'json') {
  status(x,0);
  if (form === 'text') {
    same(x.out.replace(/\r?\n$/, ''), `Removed auto-run ${r.name}: worktree ${r.wt}, branch ${r.branch}.`, 'text');
    return;
  }
  const obj = JSON.parse(x.out);
  same(obj,{schemaVersion:1,id:r.id,name:r.name,removed:true},'remove JSON');
  if (form === 'pretty') {
    const lines = x.out.split(/\r?\n/);
    check(lines.length === 7 && lines[0].trim() === '{' && lines[5].trim() === '}' &&
      lines[6] === '' && lines.slice(1,5).every(line => /^\t"/.test(line)), 'expected one field per tab-indented line');
  }
  else check(/^[^\r\n]+\n$/.test(x.out), 'expected one newline-terminated JSON line');
}
async function success(f,r,opts,form,before) {
  result(await f.remove(r,opts),r,form);
  await f.gone(r,before);
}
function dropTree(f,r) {
  f.git(r.repo,'worktree','remove',r.wt);
  check(!has(r.wt), 'setup: tree not removed');
  same(f.git(r.repo,'rev-parse',r.ref),r.tip,'tip after tree removal');
}
function dropBranch(f,r) {
  f.git(r.repo,'update-ref','-d',r.ref,r.tip);
  same(f.raw(r.repo,['show-ref','--verify','--quiet',r.ref]).status,1,'branch missing');
}
function statePattern(s) { return new RegExp('\\b' + s.replaceAll('_','[ _-]+') + '\\b','i'); }
function resetBaseline(f) { f.before = f.snapshot(); }

test('done-json','contract', async f => {
  const r = f.add();
  fs.mkdirSync(join(r.wt,'cache'));
  fs.writeFileSync(join(r.wt,'cache','ignored'), 'discard');
  same(f.git(r.wt,'status','--porcelain','--ignored'),'!! cache/', 'only ignored cache');
  await f.ready();
  await success(f,r);
});

test('stopped-text','contract', async f => {
  const r = f.add('canceled',{stopped:true});
  await f.ready();
  await success(f,r,{run:r.id,flags:[]},'text');
});

test('pretty','contract', async f => {
  const r = f.add('canceled');
  await f.ready();
  await success(f,r,{cwd:r.wt,flags:['--pretty','--json']},'pretty');
});

test('bad-flags','contract', async f => {
  const r = f.add();
  await f.ready();
  const missing = await f.remove(r,{head:null});
  const invalid = await f.remove(r,{flags:['--pretty']});
  refuse(f,missing,/--expect-head/,1);
  refuse(f,invalid,/--pretty/,1);
  mentions(invalid,/--json/);
  refuse(f,await f.remove(r,{flags:['--force']}),null,[1,3]);
});

test('unknown','contract', async f => {
  const r = f.add();
  await f.ready();
  for (const run of [r.name+'-other','../auto-runs/'+r.id]) refuse(f,await f.remove(r,{run}));
});

test('states','contract', async f => {
  const runs = ['starting','running','limit_wait','halted','stalled','setup_failed','pair_lost','parked']
    .map(state => f.add(state));
  await f.ready();
  const errors = [];
  for (const r of runs) {
    try { refuse(f,await f.remove(r),statePattern(r.state)); }
    catch (e) { errors.push(r.state + ': ' + e.message); }
  }
  check(!errors.length, errors.join(' | '));
});

test('live-host','contract', async f => {
  const host = f.host();
  // Same PID in a nonterminal row witnesses liveness via list.
  const done = f.add('done',{host});
  f.add('running',{host});
  const canceled = f.add('canceled',{host});
  await f.ready();
  for (const r of [done,canceled]) refuse(f,await f.remove(r),statePattern(r.state));
});

test('sha256','contract', async f => {
  const r = f.add();
  same(f.git(r.repo,'rev-parse','--show-object-format'),'sha256','object format');
  same(r.tip.length,64,'full id');
  await f.ready();
  await success(f,r);
}, 'sha256');

test('stale-tip','data-loss', async f => {
  const r = f.add(), absent = f.add();
  dropTree(f,absent);
  await f.ready();
  for (const run of [r,absent]) refuse(f,await f.remove(run,{head:run.base}));
});

test('literal-oid','data-loss', async f => {
  const r = f.add();
  const inputs = [r.tip.slice(0,12),r.ref,'0'.repeat(r.tip.length)];
  for (const value of inputs.slice(0,2)) same(f.git(r.repo,'rev-parse','--verify',value),r.tip,'resolves to tip');
  await f.ready();
  for (const head of inputs) refuse(f,await f.remove(r,{head}),null,[1,3]);
  await success(f,r);
});

test('extra-ref','data-loss', async f => {
  const r = f.add();
  f.git(r.repo,'branch','savings',r.base);
  const other = 'refs/heads/savings';
  same(f.git(r.repo,'rev-parse',other),r.base,'second branch');
  await f.ready();
  const head = r.tip + '\ndelete ' + other + ' ' + r.base;
  refuse(f,await f.remove(r,{head}),null,[1,3]);
  await success(f,r);
});

test('dirty','data-loss', async f => {
  const tracked = f.add(), untracked = f.add(), staged = f.add();
  for (const [r,path,xy] of [[tracked,'spec.md','M'],[untracked,'notes.txt','??'],[staged,'spec.md','MM']]) {
    const p = join(r.wt,path);
    const old = has(p) ? fs.readFileSync(p) : null;
    fs.writeFileSync(p,'unique uncommitted draft\n');
    if (r === staged) {
      f.git(r.wt,'add',path);
      fs.writeFileSync(p,old);
      same(f.git(r.wt,'show',':spec.md'),'unique uncommitted draft','index-only content');
    }
    same(f.git(r.wt,'status','--porcelain','-uall'),xy+' '+path,'dirty fixture');
  }
  await f.ready();
  for (const r of [tracked,untracked,staged]) refuse(f,await f.remove(r));
  for (const r of f.runs) {
    f.git(r.wt,'add','-A');
    f.git(r.wt,'commit','--allow-empty','-qm','still writable');
    check(f.git(r.repo,'rev-parse',r.ref) !== r.tip, 'could not advance branch after refusal');
  }
});

test('wrong-head','data-loss', async f => {
  const a = f.add(), b = f.add();
  f.git(a.wt,'checkout','-q','--detach');
  f.git(b.wt,'switch','-qc','side');
  same(f.raw(a.wt,['symbolic-ref','-q','HEAD']).status,1,'detached');
  same(f.git(b.wt,'symbolic-ref','HEAD'),'refs/heads/side','switched');
  for (const r of [a,b]) same(f.git(r.wt,'rev-parse','HEAD'),r.tip,'same commit');
  await f.ready();
  for (const r of [a,b]) refuse(f,await f.remove(r));
});

test('foreign-index','data-loss', async f => {
  const r = f.add();
  const env = {GIT_INDEX_FILE:join(f.dir,'hook-index')};
  same(f.raw(r.wt,['read-tree',r.tip],env).status,0,'alternate index');
  const file = join(r.wt,'spec.md'), content = fs.readFileSync(file);
  fs.writeFileSync(file,'staged work only\n');
  f.git(r.wt,'add','spec.md');
  fs.writeFileSync(file,content);
  same(f.git(r.wt,'show',':spec.md'),'staged work only','real index');
  same(f.git(r.wt,'status','--porcelain'),'MM spec.md','staged changes');
  const hidden = f.raw(r.wt,['status','--porcelain'],env);
  same([hidden.status,hidden.stdout],[0,''],'hook sees clean worktree');
  await f.ready();
  refuse(f,await f.remove(r,{env}));
});

test('symbolic-branch','data-loss', async f => {
  const r = f.add();
  dropTree(f,r);
  const victim = 'refs/heads/other';
  f.git(r.repo,'branch','other',r.tip);
  f.git(r.repo,'symbolic-ref',r.ref,victim);
  same(f.git(r.repo,'symbolic-ref',r.ref),victim,'indirect branch');
  same(f.git(r.repo,'rev-parse',r.ref),r.tip,'alias resolves');
  await f.ready();
  const x = await f.remove(r);
  check(f.git(r.repo,'rev-parse','--verify',victim) === r.tip,'deleted the referent');
  if (x.code === 0) {
    result(x,r);
    same(f.raw(r.repo,['symbolic-ref','-q',r.ref]).status,1,'alias left behind');
    await f.gone(r);
  } else refuse(f,x);
});

test('missing-branch','data-loss', async f => {
  const r = f.add(), other = f.add(), empty = f.add();
  f.git(other.wt,'switch','-qc','personal');
  dropBranch(f,r);
  dropBranch(f,other);
  same(f.git(r.wt,'symbolic-ref','HEAD'),r.ref,'unborn HEAD');
  check(f.raw(r.wt,['rev-parse','--verify','HEAD']).status !== 0,'HEAD unexpectedly resolves');
  check(f.git(r.wt,'status','--porcelain').includes('A  spec.md'),'index appears added');
  same(f.git(other.wt,'symbolic-ref','HEAD'),'refs/heads/personal','other branch');
  same(f.git(other.wt,'status','--porcelain'),'','clean wrong branch');
  // The empty tree is the narrow case where Git really does see an
  // unborn HEAD as clean. Criterion 12 and the HEAD rule disagree here.
  f.git(empty.wt,'rm','-q','spec.md','.gitignore');
  f.git(empty.wt,'commit','-qm','empty tree');
  empty.tip = f.git(empty.wt,'rev-parse','HEAD');
  dropBranch(f,empty);
  same(f.git(empty.wt,'symbolic-ref','HEAD'),empty.ref,'empty unborn HEAD');
  same(f.git(empty.wt,'status','--porcelain','-uall'),'','clean unborn checkout');
  await f.ready();
  for (const run of [r,other]) refuse(f,await f.remove(run));
  const x = await f.remove(empty);
  if (x.code === 0) { result(x,empty); await f.gone(empty); }
  else refuse(f,x);
});

test('locked-tree','data-loss', async f => {
  const r = f.add();
  f.git(r.repo,'worktree','lock','--reason','offline volume',r.wt);
  check(f.git(r.repo,'worktree','list','--porcelain').includes('locked offline volume'),'lock missing');
  await f.ready();
  refuse(f,await f.remove(r),/lock/i);
});

test('lock-window','data-loss', async f => {
  const r = f.add();
  // An empty commit keeps the reset probe from changing tracked bytes.
  same(f.git(r.wt,'rev-parse','HEAD^{tree}'), f.git(r.wt,'rev-parse','HEAD~1^{tree}'),'equal trees');
  f.git(r.wt,'commit','--allow-empty','-qm','preflight');
  f.git(r.wt,'checkout','--detach','-q');
  f.git(r.wt,'reset','--hard','HEAD~1');
  f.git(r.repo,'update-ref',r.ref,r.tip);
  f.git(r.wt,'switch','-q',r.branch);
  same(f.git(r.wt,'rev-parse','HEAD'),r.tip,'restored tip');
  const p = f.probe('window',r);
  await f.ready();
  const x = await f.remove(r,{env:p.env});
  result(x,r);
  const log = p.events();
  check(log.some(e => e.attempts),'never reached git worktree remove');
  for (const e of log) {
    check(!e.force,'forced removal');
    for (const [op,a] of Object.entries(e.attempts ?? {}))
      check(a.status !== null && a.status !== 0 && /lock/i.test(a.err),op + ' was not blocked by a lock: ' + short(a.err));
  }
  await f.gone(r);
});

test('tip-race','data-loss', async f => {
  const r = f.add();
  const next = f.git(r.wt,'commit-tree','HEAD^{tree}','-p',r.tip,'-m','new work');
  same(f.git(r.repo,'rev-parse',next+'^'),r.tip,'racing commit');
  const p = f.probe('race',r,{next});
  // Snapshot the exact state expected after the competing writer wins.
  f.git(r.repo,'update-ref',r.ref,next,r.tip);
  const raced = f.snapshot();
  f.git(r.repo,'update-ref',r.ref,r.tip,next);
  await f.ready();
  const x = await f.remove(r,{env:p.env});
  status(x,3);
  same(p.events().find(e => e.race)?.race.status,0,'competing writer');
  f.kept(raced);
});

test('restart-grace','data-loss', async f => {
  const r = f.add('canceled',{restart:true});
  const witness = f.add('pair_lost');
  const at = new Date().toISOString();
  fs.appendFileSync(join(witness.dir,'events.jsonl'),JSON.stringify({at,type:'restart'})+'\n');
  witness.state = 'running'; // no PID yet, but the restart launch grace is active
  await f.ready();
  const x = await f.remove(r);
  check(Date.now()-Date.parse(r.at) < 60000,'launch grace elapsed');
  refuse(f,x,/canceled/i);
});

test('git-veto','recovery', async f => {
  const r = f.add();
  const p = f.probe('veto',r);
  await f.ready();
  // Adjudicated: the draft makes git's refusal exit 3, the final spec exit 1. Only the outcome counts.
  refuse(f,await f.remove(r,{env:p.env}),/fixture-729/,[1,3]);
  check(p.events().some(e => e.boundary) && !p.events().some(e => e.force),'missing non-force removal');
  await success(f,r);
});

test('partial','recovery', async f => {
  const r = f.add(), both = f.add();
  dropTree(f,r);
  dropTree(f,both);
  dropBranch(f,both);
  f.git(both.repo,'tag',both.branch,both.base);
  same(f.git(both.repo,'rev-parse',both.branch),both.base,'tag still resolves');
  await f.ready();
  await success(f,r);
  f.runs = [both];
  resetBaseline(f);
  await success(f,both);
  resetBaseline(f);
  refuse(f,await f.remove(both,{run:both.id}));
});

test('lock-debris','recovery', async f => {
  const r = f.add();
  const admin = f.git(r.wt,'rev-parse','--absolute-git-dir');
  const locks = [join(r.repo,'.git',r.ref+'.lock'),join(admin,'HEAD.lock'),join(r.repo,'.git','packed-refs.lock')];
  for (const file of locks) {
    check(!has(file) && has(join(file,'..')), 'unexpected lock layout');
    fs.writeFileSync(file,'preflight',{flag:'wx'});
    fs.unlinkSync(file);
  }
  await f.ready();
  for (const file of locks) {
    fs.writeFileSync(file,'operator-owned lock\n',{flag:'wx'});
    resetBaseline(f);
    refuse(f,await f.remove(r),/lock/i);
    fs.unlinkSync(file);
  }
  resetBaseline(f);
  await success(f,r);
});

test('old-git','recovery', async f => {
  const r = f.add();
  const p = f.probe('old',r);
  same(f.raw(r.repo,['--version'],p.env).stdout.trim(),'git version 2.43.0','simulated version');
  const hold = f.raw(r.repo,['-C',r.wt,'update-ref','--stdin'],p.env,
    'start\noption no-deref\nsymref-verify HEAD '+r.ref+'\nprepare\nabort\n');
  check(hold.status === 128 && hold.stderr.includes('unknown command'), 'symref-verify simulation failed: ' + short(hold.stderr));
  same(files(join(r.repo,'.git'),true),{},'probe cleanup');
  await f.ready();
  refuse(f,await f.remove(r,{env:p.env}));
  await success(f,r);
});

test('late-failure','recovery', async f => {
  const r = f.add();
  const p = f.probe('late',r);
  // Confirm EOF actually rolls back a prepared deletion in the installed Git.
  const trial = f.raw(r.repo,['update-ref','--stdin'],p.env,
    'start\ndelete '+r.ref+' '+r.tip+'\nprepare\ncommit\n');
  check(trial.status === 128 && trial.stderr.includes('simulated') && trial.stdout.includes('prepare: ok'),
    'commit simulation failed: '+short(trial.stderr || trial.stdout));
  same(f.git(r.repo,'rev-parse',r.ref),r.tip,'trial rolled back');
  same(files(join(r.repo,'.git'),true),{},'trial locks');
  await f.ready();
  const x = await f.remove(r,{env:p.env});
  status(x,1);
  check(!has(r.wt),'worktree was not removed: '+short(x.err));
  check(p.events().some(e => e.rejected && !e.exists),'branch commit was not attempted after worktree removal');
  same(f.git(r.repo,'rev-parse',r.ref),r.tip,'failed delete lost ref');
  same(files(f.runsDir),f.before.records,'record lost before commit');
  same(files(join(r.repo,'.git'),true),{},'late failure locks');
  await success(f,r);
});

test('git-missing','recovery', async f => {
  const r = f.add();
  const empty = join(f.dir,'without-git');
  fs.mkdirSync(empty);
  fs.symlinkSync(process.execPath,join(empty,'node'));
  check(!has(join(empty,'git')),'git unexpectedly available');
  await f.ready();
  refuse(f,await f.remove(r,{env:{PATH:empty}}),null,1);
  await success(f,r);
});

test('same-name','scope', async f => {
  const earlier = f.add();
  const other = f.repo('second');
  const later = f.add('done',{repo:other,name:earlier.name});
  fs.writeFileSync(join(earlier.wt,'draft'),'my draft');
  same(f.git(earlier.wt,'status','--porcelain'),'?? draft','older worktree dirty');
  const rows = await f.ready();
  same(rows[0].id,later.id,'newest first');
  await success(f,later,{cwd:earlier.wt});
});

test('git-env','scope', async f => {
  const r = f.add();
  dropTree(f,r);
  const other = join(f.dir,'caller');
  f.git(f.dir,'clone','-q','--no-local',r.repo,other);
  f.repos.push(other);
  f.git(other,'branch',r.branch,'refs/remotes/origin/'+r.branch);
  const env = {GIT_DIR:join(other,'.git'),GIT_WORK_TREE:other};
  const redirected = f.raw(r.repo,['rev-parse','--show-toplevel',r.ref],env);
  same(redirected.stdout.trim(),other+'\n'+r.tip,'inherited repo selection');
  await f.ready();
  const x = await f.remove(r,{cwd:other,env});
  same(refs(f,other),f.before.repos[1].refs,'caller repository refs');
  if (x.code === 0) { result(x,r); await f.gone(r); }
  else {
    refuse(f,x,null,[1,3]);
    await success(f,r);
  }
});

test('packed-names','scope', async f => {
  const r = f.add();
  f.git(r.repo,'tag',r.branch,r.base);
  const bare = join(f.dir,'upstream.git');
  f.git(f.dir,'init','--bare','-q',bare);
  f.git(r.repo,'remote','add','origin',bare);
  f.git(r.repo,'push','-q','origin',r.ref+':'+r.ref);
  f.git(r.repo,'pack-refs','--all','--prune');
  check(!has(join(r.repo,'.git',r.ref)),'expected a packed branch');
  same(f.git(r.repo,'rev-parse','refs/tags/'+r.branch),r.base,'colliding tag');
  same(f.git(r.repo,'rev-parse','refs/remotes/origin/'+r.branch),r.tip,'tracking branch');
  const upstream = refs(f,bare);
  check(upstream.some(line => line.startsWith(r.ref+' '+r.tip)),'remote branch missing');
  await f.ready();
  await success(f,r);
  same(refs(f,bare),upstream,'upstream refs');
});

test('linked-root','scope', async f => {
  const repo = join(f.root,'.worktrees',"editor's copy $v");
  f.git(f.root,'worktree','add','-q','-b','editor',repo);
  const r = f.add('done',{repo,branch:'factory/task-$v'});
  fs.writeFileSync(join(repo,'spec.md'),'local edits in parent\n');
  same(f.git(repo,'status','--porcelain'),'M spec.md','parent edits');
  check(fs.statSync(join(repo,'.git')).isFile(),'not a linked root');
  await f.ready();
  await success(f,r);
  same(fs.readFileSync(join(repo,'spec.md'),'utf8'),'local edits in parent\n','parent edits');
  same(f.git(repo,'symbolic-ref','HEAD'),'refs/heads/editor','parent branch');
});
