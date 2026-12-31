#!/usr/bin/env node
// Black-box checks for `whisper auto-run list` / `show` / `wait` status facts. See checks.md and notes.md.
// Usage: node run-checks.mjs --cli <path to packages/cli/dist/bin/whisper.js> [--git-dir <folder>]
//        [--only <id,...>] [--json <file>] [--jobs <n>]
import { existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CheckFail, SetupError, SkipCheck, World, endSuite, initSuite } from "./lib.mjs";
import { checks as listChecks } from "./checks-list.mjs";
import { checks as peopleChecks } from "./checks-people.mjs";
import { checks as showChecks } from "./checks-show.mjs";

const CHECK_TIMEOUT_MS = 170_000;
const all = [...listChecks, ...peopleChecks, ...showChecks];
const opt = {};
const argv = process.argv.slice(2);
const known = ["--cli", "--git-dir", "--only", "--json", "--jobs"];
const usage = (msg) => { console.error(`${msg}\nusage: node run-checks.mjs --cli <whisper.js> [--git-dir <folder>] [--only <id,...>] [--json <file>] [--jobs <n>]`); process.exit(2); };
for (let i = 0; i < argv.length; i += 2) {
	if (!known.includes(argv[i])) usage(`unknown option ${argv[i]}`);
	if (argv[i + 1] === undefined) usage(`${argv[i]} needs a value`);
	opt[argv[i].slice(2)] = argv[i + 1];
}
if (!opt.cli || !existsSync(opt.cli)) usage("--cli must name the built whisper.js");
const only = opt.only?.split(",").filter(Boolean);
for (const id of only ?? []) if (!all.some((c) => c.id === id)) usage(`unknown check ${id}`);
const selected = all.filter((c) => !only || only.includes(c.id));
const jobs = Math.max(1, Number(opt.jobs) || Math.min(4, os.availableParallelism()));

const worlds = new Set();
let stopping = false;
const stop = async (code) => { if (stopping) return; stopping = true; await Promise.all([...worlds].map((w) => w.cleanup())); await endSuite(); process.exit(code); };
process.on("SIGINT", () => void stop(130));
process.on("SIGTERM", () => void stop(143));

async function runOne(check) {
	const w = new World(check.id);
	worlds.add(w);
	const started = Date.now();
	let status = "PASS", reason = "";
	let timer;
	try {
		await Promise.race([
			check.run(w),
			new Promise((_, reject) => { timer = setTimeout(() => reject(new CheckFail(`the check did not end within ${CHECK_TIMEOUT_MS / 1000} seconds`)), CHECK_TIMEOUT_MS); }),
		]);
	} catch (e) {
		reason = String(e?.message ?? e).split("\n")[0];
		if (e instanceof CheckFail) status = "FAIL";
		else if (e instanceof SkipCheck) status = "SKIP";
		else if (e instanceof SetupError) { status = "ERROR"; reason = `setup: ${reason}`; }
		// Reading an answer that lacks a promised part is the build's fault, not the fixture's.
		else if (e instanceof TypeError && /checks-|lib\.mjs/.test(e.stack ?? "")) { status = "FAIL"; reason = `the output lacks a promised part (${reason}, ${/checks-\w+\.mjs:\d+/.exec(e.stack)?.[0] ?? "?"})`; }
		else { status = "ERROR"; reason = `${reason} (${/[\w-]+\.mjs:\d+/.exec(e?.stack ?? "")?.[0] ?? "?"})`; }
	} finally {
		clearTimeout(timer);
		await w.cleanup();
		worlds.delete(w);
	}
	return { id: check.id, status, reason, ms: Date.now() - started };
}

try { await initSuite({ cli: path.resolve(opt.cli), gitDir: opt["git-dir"] && path.resolve(opt["git-dir"]) }); }
catch (e) { console.error(`cannot prepare the suite: ${e.message}`); await endSuite(); process.exit(2); }

const results = new Map();
const queue = [...selected];
await Promise.all(Array.from({ length: jobs }, async () => {
	for (let c = queue.shift(); c; c = queue.shift()) {
		const r = await runOne(c);
		results.set(c.id, r);
		console.log(`${r.status.padEnd(5)} ${r.id}${r.reason ? ` — ${r.reason}` : ""}${process.env.SHOW_MS ? ` [${r.ms} ms]` : ""}`);
	}
}));
await endSuite();
const list = selected.map((c) => results.get(c.id));
const n = (s) => list.filter((r) => r.status === s).length;
console.log(`\n${list.length} checks: ${n("PASS")} passed, ${n("FAIL")} failed, ${n("SKIP")} skipped, ${n("ERROR")} errors`);
if (opt.json) writeFileSync(opt.json, `${JSON.stringify(list.map(({ id, status, reason }) => ({ id, status, reason })), null, 2)}\n`);
process.exit(list.every((r) => r.status === "PASS") ? 0 : 1);
