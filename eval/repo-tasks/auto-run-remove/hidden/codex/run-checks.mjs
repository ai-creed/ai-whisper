import { accessSync, constants, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { availableParallelism } from 'node:os';
import { cases } from './cases.mjs';
import { Fixture, short, check, version } from './fixture.mjs';

async function main() {
  const { values: opts } = parseArgs({options:Object.fromEntries(
    ['cli','git-dir','only','jobs','json'].map(k => [k,{type:'string'}]))});
  const cli = opts.cli, gitDir = opts['git-dir'] && resolve(opts['git-dir']);
  check(cli && isAbsolute(cli),'--cli must be an absolute path to whisper.js');
  accessSync(cli,constants.R_OK);
  if (gitDir) {
    accessSync(gitDir+'/git',constants.X_OK);
  }
  const jobs = Number(opts.jobs ?? Math.min(4,availableParallelism()));
  check(Number.isSafeInteger(jobs) && jobs > 0,'--jobs must be a positive integer');
  const ids = new Set(opts.only === undefined ? cases.map(c => c.id) : opts.only.split(','));
  for (const id of ids) check(cases.some(c => c.id === id),'unknown check id: '+id);
  const selected = cases.filter(c => ids.has(c.id));
  const git = version(gitDir);
  const match = git.match(/git version (\d+)\.(\d+)/);
  check(match,'unrecognized git version: '+git);
  const supported = +match[1] > 2 || (+match[1] === 2 && +match[2] >= 46);
  const totals = {PASS:0,FAIL:0,SKIP:0,ERROR:0};
  const results = [];
  let next = 0;
  async function worker() {
    while (next < selected.length) {
      const index = next++, {id, category, run, format} = selected[index];
      const start = Date.now();
      let f, status = 'PASS', reason = 'ok';
      try {
        if (!supported) {
          status = 'SKIP'; reason = git+'; suite requires Git >= 2.46';
        } else {
          f = new Fixture(cli,gitDir);
          f.init(format);
          await run(f);
          check(f.testing,'fixture verification missing');
        }
      } catch (e) {
        status = f?.testing ? 'FAIL' : 'ERROR';
        reason = e.message;
      } finally {
        try { f?.finish(); }
        catch (e) { status = 'ERROR'; reason = 'cleanup: '+e.message; }
      }
      results[index] = {id,category,status,reason,states:f?.observed ?? [],ms:Date.now()-start};
      totals[status]++;
      console.log(status,id,short(reason));
    }
  }
  await Promise.all(Array.from({length:Math.min(jobs,selected.length)},worker));
  console.log('TOTAL',results.length,...Object.entries(totals).flat());
  if (opts.json) writeFileSync(opts.json,JSON.stringify({git,totals,results},null,2)+'\n');
  if (totals.PASS !== results.length) process.exitCode = 1;
}
main().catch(e => { console.error('ERROR runner', short(e.message)); process.exitCode = 2; });
