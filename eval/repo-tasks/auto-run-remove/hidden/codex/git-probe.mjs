// Executed as "git" only inside one isolated CLI invocation. Restore PATH
// before calling real Git so even Git's own subprocesses bypass this shim.
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
const [bin, ...argv] = process.argv.slice(2);
const c = JSON.parse(readFileSync(join(bin, 'config.json'), 'utf8'));
process.env.PATH = c.path;
let i = 0;
while (i < argv.length && argv[i].startsWith('-') && !['--version','-v'].includes(argv[i])) {
  const option = argv[i++];
  if (['-C','-c','--git-dir','--work-tree','--namespace','--config-env','--super-prefix','--attr-source'].includes(option)) i++;
  if (option === '--') break;
}
const cmd = argv[i], args = argv.slice(i + 1);
const op = args.find(x => !x.startsWith('-'));
function record(fields) {
  appendFileSync(c.log, JSON.stringify({ cmd, op, ...fields }) + '\n');
}
record({});
function run(cwd, ...words) {
  const p = spawnSync('git', words, { cwd, encoding:'utf8', timeout:4000, killSignal:'SIGKILL' });
  return { status:p.status, err:p.stderr?.slice(0,280), out:p.stdout?.trim() };
}
if (c.mode === 'old' && ['--version','-v','version'].includes(cmd)) {
  console.log('git version 2.43.0');
  process.exit(0);
}
if (cmd === 'worktree' && op === 'remove' && !args.some(x => ['--help','-h','--dry-run','-n'].includes(x))) {
  const force = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length)
    .some(s => /^--force(?:=|$)|^-[a-zA-Z]*f/.test(s));
  record({ boundary:true, force });
  if (c.mode === 'veto') {
    console.error('fatal: fixture-729 refused to remove this worktree');
    process.exit(128);
  }
  if (c.mode === 'window') {
    const commit = run(c.wt, 'commit', '--allow-empty', '-qm', 'concurrent');
    const checkout = run(c.wt, 'checkout', '--detach', '-q');
    const reset = run(c.wt, 'reset', '--hard', 'HEAD~1');
    const branch = run(c.repo, 'update-ref', c.ref, c.base, c.tip);
    record({ attempts:{ commit,checkout,reset,branch } });
  }
}
if (c.mode === 'race' && cmd === 'update-ref' && !existsSync(join(bin,'raced'))) {
  appendFileSync(join(bin,'raced'), 'once', {flag:'wx'});
  record({ race:run(c.repo, 'update-ref', c.ref, c.next, c.tip) });
}

// Proxy only the protocols that need a simulated failure. In particular,
// pass through start/prepare as they arrive, without waiting for EOF.
if (cmd === 'update-ref' && args.includes('--stdin') && ['old','late'].includes(c.mode)) {
  const git = spawn('git', argv, { stdio:['pipe','inherit','inherit'] });
  const sep = args.includes('-z') ? '\0' : '\n';
  let buf = '', failed = false, deletion = false;
  git.stdin.on('error', () => {}); // real Git may reject its input first
  function reject(reason) {
    record({ rejected:reason, exists:existsSync(c.wt) });
    failed = true;
    console.error('fatal: ' + reason);
    // EOF discards the real prepared transaction without acknowledging commit.
    git.stdin.end();
    process.stdin.pause();
  }
  process.stdin.setEncoding('utf8').on('data', part => {
    buf += part;
    while (!failed && buf.includes(sep)) {
      const n = buf.indexOf(sep);
      const line = buf.slice(0,n);
      buf = buf.slice(n+1);
      if (line === 'start') deletion = false;
      if (line.startsWith('delete ') && line.includes(c.ref)) deletion = true;
      if (c.mode === 'old' && line.startsWith('symref-verify ')) reject('unknown command: ' + line);
      else if (c.mode === 'late' && deletion && line === 'commit') reject('simulated branch commit failure');
      else git.stdin.write(line + sep);
    }
  }).on('end', () => { if (!failed) git.stdin.end(buf); });
  git.on('close', code => {
    process.stdin.destroy();
    process.exitCode = failed ? 128 : code ?? 1;
  });
} else {
  const git = spawn('git',argv,{stdio:'inherit'});
  git.on('close', code => { process.exitCode = code ?? 1; });
}
