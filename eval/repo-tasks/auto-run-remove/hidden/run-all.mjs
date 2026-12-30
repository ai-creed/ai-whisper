#!/usr/bin/env node
// Runs both authors' checks and scores them by requirement (requirements.json).
// node run-all.mjs --cli <abs path to packages/cli/dist/bin/whisper.js> --git-dir <folder with git 2.46+> [--json <file>] [--jobs <n>]
// Exit 0: every requirement passes. 1: some do not. 2: the suite could not run.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const here = import.meta.dirname;
const { values } = parseArgs({
	options: { cli: { type: "string" }, "git-dir": { type: "string" }, json: { type: "string" }, jobs: { type: "string", default: "4" } },
});
if (!values.cli || !values["git-dir"]) {
	console.error("--cli and --git-dir are required");
	process.exit(2);
}
const requirements = JSON.parse(readFileSync(path.join(here, "requirements.json"), "utf8"));
const checks = {};
const tmp = mkdtempSync(path.join(os.tmpdir(), "hidden-"));
try {
	// One after the other: the lock and timeout checks need the CPU to themselves.
	for (const author of ["claude", "codex"]) {
		const out = path.join(tmp, `${author}.json`);
		const run = spawnSync(process.execPath, [
			path.join(here, author, "run-checks.mjs"),
			"--cli", path.resolve(values.cli), "--git-dir", path.resolve(values["git-dir"]), "--jobs", values.jobs, "--json", out,
		], { encoding: "utf8" });
		let results;
		try {
			({ results } = JSON.parse(readFileSync(out, "utf8")));
		} catch {
			console.error(`${author}: no results (exit ${run.status})\n${run.stdout}${run.stderr}`);
			process.exitCode = 2;
			break;
		}
		for (const r of results) checks[`${author}:${r.id}`] = { status: r.status, class: r.class ?? r.category, reason: r.reason };
	}
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
if (process.exitCode !== 2) {
	const mapped = Object.values(requirements).flat();
	const problems = [
		...Object.keys(checks).filter((id) => !mapped.includes(id)).map((id) => `not in requirements.json: ${id}`),
		...mapped.filter((id) => !checks[id]).map((id) => `no such check: ${id}`),
		...mapped.filter((id, i) => mapped.indexOf(id) !== i).map((id) => `listed twice: ${id}`),
	];
	if (problems.length) {
		console.error(problems.join("\n"));
		process.exit(2);
	}
	// A failed check fails its requirement. SKIP and ERROR say nothing about the build: look by hand.
	const status = (ids) => ["FAIL", "ERROR", "SKIP"].find((s) => ids.some((id) => checks[id].status === s)) ?? "PASS";
	const scored = Object.entries(requirements).map(([id, ids]) => ({ id, status: status(ids), checks: ids }));
	const count = (list) => Object.fromEntries(["PASS", "FAIL", "ERROR", "SKIP"].map((s) => [s, list.filter((x) => x.status === s).length]));
	for (const r of scored.filter((x) => x.status !== "PASS")) {
		console.log(`${r.status}  ${r.id}`);
		for (const id of r.checks.filter((x) => checks[x].status !== "PASS")) console.log(`      ${id}: ${String(checks[id].reason).split("\n")[0].slice(0, 200)}`);
	}
	const totals = {
		requirements: count(scored),
		claude: count(Object.keys(checks).filter((id) => id.startsWith("claude:")).map((id) => checks[id])),
		codex: count(Object.keys(checks).filter((id) => id.startsWith("codex:")).map((id) => checks[id])),
	};
	for (const [k, t] of Object.entries(totals)) console.log(`${k}: ${Object.entries(t).map(([s, n]) => `${n} ${s}`).join(", ")}`);
	if (values.json) writeFileSync(values.json, `${JSON.stringify({ totals, requirements: scored, checks }, null, "\t")}\n`);
	process.exitCode = totals.requirements.PASS === scored.length ? 0 : 1;
}
