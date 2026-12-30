#!/usr/bin/env node
// Held-out checks for `whisper auto-run remove`.
// node run-checks.mjs --cli <packages/cli/dist/bin/whisper.js> [--git-dir <folder>] [--only <id,...>]
//                     [--json <file>] [--jobs <n>] [--allow-old-git] [--keep] [--list]
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Ctx, Fail, SetupError, findGit } from "./lib.mjs";
import { checks } from "./checks.mjs";

function usage(msg) {
	console.error(`${msg}\nusage: node run-checks.mjs --cli <abs path to whisper.js> [--git-dir <folder>] [--only <id,...>] [--json <file>] [--jobs <n>] [--allow-old-git] [--keep] [--list]`);
	process.exit(2);
}

let values;
try {
	({ values } = parseArgs({ options: {
		cli: { type: "string" }, "git-dir": { type: "string" }, only: { type: "string" }, json: { type: "string" },
		jobs: { type: "string" }, "allow-old-git": { type: "boolean" }, keep: { type: "boolean" }, list: { type: "boolean" },
	} }));
} catch (e) { usage(e.message); }

if (values.list) {
	for (const c of checks) console.log(`${c.id}\t${c.class}\t${c.title}`);
	process.exit(0);
}
if (!values.cli || !existsSync(values.cli)) usage(`--cli: no such file: ${values.cli}`);
const gitDir = values["git-dir"] ? path.resolve(values["git-dir"]) : null;
if (gitDir && !existsSync(path.join(gitDir, "git"))) usage(`--git-dir: no git in ${gitDir}`);
const git = findGit(gitDir);
if (!git) usage("no git on PATH");
const versionText = spawnSync(git, ["--version"], { encoding: "utf8" }).stdout?.trim() ?? "";
const [, major, minor] = /git version (\d+)\.(\d+)/.exec(versionText) ?? [];
if (!major) usage(`cannot read the version of ${git}: ${versionText}`);
const modern = Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 46);
console.log(`git: ${git} (${versionText})${modern ? "" : ": older than 2.46"}`);

let selected = checks;
if (values.only) {
	const ids = values.only.split(",").map((s) => s.trim()).filter(Boolean);
	for (const id of ids) if (!checks.some((c) => c.id === id)) usage(`--only: unknown check ${id}`);
	selected = checks.filter((c) => ids.includes(c.id));
}
const jobs = Math.max(1, Number(values.jobs ?? os.availableParallelism()) || 1);
const opts = { cli: path.resolve(values.cli), gitDir, git, keep: values.keep };
const started = Date.now();
const results = new Array(selected.length);

const active = new Set();
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) {
	process.on(s, () => { for (const ctx of active) ctx.cleanup(); process.exit(130); });
}

async function runOne(check) {
	const t = Date.now();
	const done = (status, reason) => ({ id: check.id, class: check.class, status, reason: reason.replace(/\s+/g, " "), ms: Date.now() - t });
	if (check.needsModernGit && !modern && !values["allow-old-git"])
		return done("SKIP", `needs git 2.46 or later (this one: ${versionText}); pass --git-dir`);
	let ctx;
	try {
		ctx = new Ctx(opts);
		active.add(ctx);
		await check.run(ctx);
		return done("PASS", "");
	} catch (e) {
		if (e instanceof Fail) return done("FAIL", e.message);
		return done("ERROR", `${e instanceof SetupError ? "setup" : "suite"}: ${e instanceof SetupError ? e.message : (e?.stack ?? e)}`);
	} finally { active.delete(ctx); ctx?.cleanup(); }
}

let next = 0;
await Promise.all(Array.from({ length: jobs }, async () => {
	while (next < selected.length) {
		const i = next++;
		const r = (results[i] = await runOne(selected[i]));
		console.log(`${r.status.padEnd(5)} ${r.id}${r.reason ? ` - ${r.reason}` : ""}`);
	}
}));

const totals = { PASS: 0, FAIL: 0, SKIP: 0, ERROR: 0 };
for (const r of results) totals[r.status]++;
console.log(`\n${results.length} checks: ${Object.entries(totals).map(([k, v]) => `${v} ${k}`).join(", ")} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
if (values.json) writeFileSync(values.json, `${JSON.stringify({ cli: opts.cli, git: versionText, totals, results }, null, 2)}\n`);
process.exit(totals.PASS === results.length ? 0 : 1);
