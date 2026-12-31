#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { writeFileSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { Lab, Fail, Skip, setup } from './fixture.mjs'
import { lists } from './lists.mjs'
import { details } from './details.mjs'
import { people } from './people.mjs'

async function main() {
  const { values: opts } = parseArgs({
    options: Object.fromEntries(
      ['cli', 'git-dir', 'only', 'json', 'jobs'].map((k) => [k, { type: 'string' }]),
    ),
  })
  setup(
    opts.cli && isAbsolute(opts.cli) && statSync(opts.cli).isFile(),
    'provide --cli /absolute/path/to/whisper.js',
  )
  if (opts['git-dir']) {
    opts['git-dir'] = resolve(opts['git-dir'])
    setup(statSync(opts['git-dir']).isDirectory(), 'bad --git-dir')
  }
  const jobs = Number(opts.jobs ?? 4)
  setup(Number.isSafeInteger(jobs) && jobs >= 1, 'invalid --jobs')
  const all = { ...lists, ...details, ...people }
  const ids = [...new Set(opts.only === undefined ? Object.keys(all) : opts.only.split(','))]
  for (const id of ids) setup(Object.hasOwn(all, id), 'unknown check ' + id)
  let index = 0
  const rows = []
  async function worker() {
    while (index < ids.length) {
      const i = index++,
        id = ids[i]
      let lab,
        status = 'PASS',
        reason = 'ok'
      try {
        lab = new Lab(opts)
        await lab.init()
        await all[id](lab)
      } catch (e) {
        status = e instanceof Fail ? 'FAIL' : e instanceof Skip ? 'SKIP' : 'ERROR'
        reason = e.message || String(e)
      } finally {
        try {
          await lab?.close()
        } catch (e) {
          status = 'ERROR'
          reason = 'cleanup ' + e.message
        }
      }
      reason = reason.replace(/\s+/g, ' ').trim().slice(0, 300)
      rows[i] = { id, status, reason }
      console.log(status, id, reason)
    }
  }
  await Promise.all(Array.from({ length: Math.min(ids.length, jobs) }, worker))
  console.log(
    'Total ' +
      rows.length +
      '  ' +
      ['PASS', 'FAIL', 'SKIP', 'ERROR']
        .map((s) => s + ' ' + rows.filter((x) => x.status === s).length)
        .join('  '),
  )
  if (opts.json) writeFileSync(opts.json, JSON.stringify(rows, null, 2) + '\n')
  if (rows.some((x) => x.status !== 'PASS')) process.exitCode = 1
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 2
})
