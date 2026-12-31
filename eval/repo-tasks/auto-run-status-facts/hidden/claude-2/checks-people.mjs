// Checks of the sessions that wait on a run.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SkipCheck, ago, eq, ok, parseOk, setup, setupStates, show, sleep, until } from "./lib.mjs";
import { executing } from "./checks-reading.mjs";

const OUTCOME_CODES = [0, 10, 11, 12, 13, 14];
const rowOf = async (w, name) => { const r = (await w.list()).by[name]; ok(r, `run ${name} is not listed`); return r; };
/** Waits until the run has a supervisor that `want` accepts; a build without the feature fails here. */
async function seen(w, name, want = () => true, ms = 20_000) {
	const s = await until(async () => { const v = (await rowOf(w, name)).supervisor; return v && want(v) ? v : null; }, ms, 200);
	ok(s, `supervisor of ${name} is ${show((await rowOf(w, name)).supervisor)} although a wait is running`);
	return s;
}
const wait = (w, name, origin) => w.start(["auto-run", "wait", name], { AI_WHISPER_ORIGIN: origin });
const gone = async (h, ms = 15_000) => { await Promise.race([h.done, sleep(ms)]); return h.ended; };
const setStatus = (w, run, status, reason = null) => w.db((d) => {
	d.prepare("UPDATE workflows SET status=?, halt_reason=?, updated_at=? WHERE workflow_id=?").run(status, reason, ago(0), run.wf);
	if (status !== "halted") d.prepare("UPDATE workflow_phases SET ended_at=?, outcome=? WHERE workflow_id=?").run(ago(0), status === "done" ? "done" : "superseded", run.wf);
});
/** Files under a folder with their content. */
function files(dir) {
	const out = {};
	const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = readFileSync(p, "latin1"); } };
	walk(dir);
	return out;
}
const stopped = (pid) => { try { return /^State:\s+T/m.test(readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return false; } };
/** Freezes a wait, so that it cannot react to what happens next; it stays alive. */
async function freeze(h) {
	h.child.kill("SIGSTOP");
	if (process.platform === "linux") setup(await until(() => stopped(h.pid), 5000, 50), "the wait could not be frozen");
	else await sleep(500);
	setup(h.ended === null, `the wait ended early: ${show(h.ended)}`);
}

export const checks = [
	{
		id: "waiters-start-together", cls: "wrong-fact",
		async run(w) {
			w.addRun({ name: "crowd", ...executing(20) });
			setupStates(await w.list(), { crowd: ["running"] });
			const left = new Map(Array.from({ length: 10 }, (_, i) => [`term-${i}`, null]));
			for (const o of left.keys()) left.set(o, wait(w, "crowd", o));
			// Whoever is reported is killed; the next one reported must be one that is still alive, until all had their turn.
			while (left.size > 0) {
				for (const h of left.values()) setup(h.ended === null, `a wait ended early: ${show(h.ended)}`);
				const s = await until(async () => { const v = (await rowOf(w, "crowd")).supervisor; return v && left.has(v.origin) ? v : null; }, 20_000, 200);
				ok(s, `supervisor is ${show((await rowOf(w, "crowd")).supervisor)} although ${left.size} of 10 waits that began at the same moment are still alive (${[...left.keys()].join(", ")})`);
				const h = left.get(s.origin);
				left.delete(s.origin);
				h.child.kill("SIGKILL");
				await gone(h);
			}
			eq((await rowOf(w, "crowd")).supervisor, null, "supervisor after every wait was killed");
		},
	},
	{
		id: "ended-while-waited", cls: "wrong-fact",
		async run(w) {
			// `wait` looks every few seconds; until it does, its process is alive although the run is over.
			const runs = ["done", "canceled"].map((n) => w.addRun({ name: `is${n}`, ...executing(20) }));
			setupStates(await w.list(), { isdone: ["running"], iscanceled: ["running"] });
			const hs = runs.map((r) => wait(w, r.name, `o-${r.name}`));
			for (const r of runs) await seen(w, r.name);
			for (const h of hs) await freeze(h);
			for (const r of runs) eq((await rowOf(w, r.name)).supervisor?.origin, `o-${r.name}`, `supervisor of ${r.name} before it ended`);
			setStatus(w, runs[0], "done");
			setStatus(w, runs[1], "canceled", "canceled by operator");
			const l = await w.list();
			setupStates(l, { isdone: ["done"], iscanceled: ["canceled"] });
			for (const r of runs) {
				ok(hs.every((h) => h.ended === null), "a frozen wait ended");
				eq(l.by[r.name].supervisor, null, `supervisor of ${r.name}, which is over while a wait process is still alive`);
			}
		},
	},
	{
		id: "supervisor-parked-and-busy", cls: "wrong-fact",
		async run(w) {
			// A wait on a parked run goes on waiting. Another process then holds the database: waiter records are not in it.
			const run = w.addRun({ name: "held", ...executing(60), status: "halted", haltReason: "a decision is missing", updated: ago(30) });
			const p = await w.cli(["auto-run", "park", "held", "--reason", "ask the operator"]);
			setup(p.code === 0, `auto-run park failed: ${p.err}`);
			setupStates(await w.list(), { held: ["parked"] });
			const h = wait(w, "held", "term-p");
			const s = await seen(w, "held");
			const release = w.lockDb();
			let r;
			try { w.assertBusy(); r = await w.cli(["auto-run", "list", "--json"], { timeout: 90_000 }); } finally { release(); }
			setup(h.ended === null, `the wait ended: ${show(h.ended)}`);
			const x = parseOk(r, "list --json with a busy database").runs.find((y) => y.id === run.id);
			ok(x, "the run is missing while the database is busy");
			setup(x.phase === null, `the database was not busy: phase reads ${x.phase}`);
			eq(x.supervisor && [x.supervisor.origin, x.supervisor.since], ["term-p", s.since], "supervisor (origin, since) while the database is busy and the wait is alive");
		},
	},
	{
		id: "wait-hangup", cls: "side-effect",
		async run(w) {
			// The terminal tab of the wait is closed: the process gets SIGHUP.
			const run = w.addRun({ name: "tab", ...executing(20) });
			setupStates(await w.list(), { tab: ["running"] });
			const before = files(w.runDir(run));
			const h = wait(w, "tab", "o-closed-tab");
			await seen(w, "tab");
			const during = files(w.runDir(run));
			// Where the record is kept is the builder's choice: a file counts when it names this wait.
			const mark = new RegExp(`o-closed-tab|(?<!\\d)${h.pid}(?!\\d)`);
			const naming = (now) => Object.keys(now).filter((f) => now[f] !== before[f] && (mark.test(f) || mark.test(now[f])));
			if (naming(during).length === 0) throw new SkipCheck("no file in the run folder names the wait while it runs, so its removal cannot be seen");
			h.child.kill("SIGHUP");
			const e = await gone(h);
			ok(e, "a wait that got SIGHUP still runs 15 seconds later");
			ok(e.signal !== null || !OUTCOME_CODES.includes(e.code), `a wait ended by SIGHUP exits ${e.code}, which means a run outcome`);
			const left = naming(files(w.runDir(run)));
			ok(left.length === 0, `a wait ended by SIGHUP left its record in ${left.join(", ")}`);
			eq((await rowOf(w, "tab")).supervisor, null, "supervisor after the hangup");
		},
	},
	{
		id: "wait-disk-full", cls: "robustness",
		async run(w) {
			// No file can grow, as on a full disk. `wait` could do its work there before this change.
			const run = w.addRun({ name: "full", ...executing(20) });
			w.db((d) => d.pragma("journal_mode = DELETE")); // so that reading the database itself needs no new file
			setupStates(await w.list(), { full: ["running"] });
			const probe = await w.exec("/bin/sh", ["-c", 'ulimit -f 0; exec "$@"', "sh", process.execPath, "-e", 'try { require("node:fs").writeFileSync(process.argv[1], "x"); console.log("written"); } catch (e) { console.log(e.code); }', path.join(w.root, "probe")]);
			setup(probe.out.trim() === "EFBIG", `the size limit does not make writes fail: ${show(probe.out)} ${probe.signal ?? ""}`);
			const free = wait(w, "full", "o-free");
			await seen(w, "full");
			free.child.kill("SIGKILL");
			await gone(free);
			const h = w.startFile("/bin/sh", ["-c", 'ulimit -f 0; exec "$@"', "sh", process.execPath, w.cliPath, "auto-run", "wait", "full"], { AI_WHISPER_ORIGIN: "o-full" });
			await Promise.race([h.done, sleep(4000)]);
			ok(h.ended === null, `wait gave up because it could not write its record: exit ${h.ended?.code ?? h.ended?.signal}, ${show(h.ended?.err)}`);
			setStatus(w, run, "halted", "a decision is missing");
			const e = await gone(h, 30_000);
			ok(e, "wait did not end within 30 seconds of the halt");
			eq([e.code, e.out], [10, `auto-run full (${run.id}): halted\nreason: a decision is missing\n`], "exit status and text of a wait that could not write");
		},
	},
	{
		id: "remove-under-wait", cls: "side-effect",
		async run(w) {
			// The run is canceled and removed before a wait on it looks again. Its worktree and branch were cleaned up by hand,
			// so any git version can do the removal.
			mkdirSync(path.join(w.repo, "docs"), { recursive: true });
			writeFileSync(path.join(w.repo, "docs", "spec.md"), "# Greeting\n");
			for (const a of [["init", "-q", "-b", "main"], ["add", "docs"], ["commit", "-q", "-m", "init"]]) { const r = await w.exec("git", a); setup(r.code === 0, `git ${a[0]} failed: ${r.err}`); }
			const head = (await w.exec("git", ["rev-parse", "HEAD"])).out.trim();
			const run = w.addRun({ name: "leaving", ...executing(20) });
			rmSync(run.wt, { recursive: true });
			setupStates(await w.list(), { leaving: ["running"] });
			const h = wait(w, "leaving", "o-leaving");
			await seen(w, "leaving");
			await freeze(h);
			setStatus(w, run, "canceled", "canceled by operator");
			writeFileSync(path.join(w.runDir(run), "run.json"), `${JSON.stringify({ ...JSON.parse(readFileSync(path.join(w.runDir(run), "run.json"), "utf8")), host: await w.deadHost() }, null, 2)}\n`);
			setupStates(await w.list(), { leaving: ["canceled"] });
			const r = await w.cli(["auto-run", "remove", "leaving", "--expect-head", head, "--json"]);
			ok(r.code === 0, `auto-run remove exits ${r.code} while a wait is alive: ${r.err.trim()}`);
			ok(!existsSync(w.runDir(run)), "auto-run remove left the run folder");
			h.child.kill("SIGCONT");
			const e = await gone(h, 25_000);
			ok(e, "the wait still runs 25 seconds after its run was removed");
			const left = readdirSync(path.join(w.state, "auto-runs"));
			eq(left, [], "folders under auto-runs after the wait on a removed run ended");
		},
	},
];

