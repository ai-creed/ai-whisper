// Checks of who started a run and who waits on it, and of what the commands write.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SkipCheck, ago, alive, baseLine, complete, eq, eqTime, iso, ok, planOf, seq, setup, setupStates, show, sleep, startTimeOf, until } from "./lib.mjs";
import { executing } from "./checks-list.mjs";

/** Files under a run's folder with their content; folders are ignored. */
function files(dir) {
	const out = {};
	const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = readFileSync(p, "latin1"); } };
	walk(dir);
	return out;
}
const supervisorOf = async (w, name) => (await w.list()).by[name].supervisor;
/** Waits until the run has a supervisor; a build without the feature fails here with a clear reason. */
async function waitSeen(w, h, name, want = () => true) {
	const s = await until(async () => {
		setup(h.ended === null, `wait ended early: ${show(h.ended)}`);
		const v = await supervisorOf(w, name);
		return v && want(v) ? v : null;
	}, 12_000, 300);
	ok(s, `supervisor of ${name} is ${show(await supervisorOf(w, name))} although a wait has been running for 12 seconds`);
	return s;
}
const gone = async (h, ms = 10_000) => { await Promise.race([h.done, sleep(ms)]); return h.ended; };

async function initRepo(w) {
	mkdirSync(path.join(w.repo, "docs"), { recursive: true });
	writeFileSync(path.join(w.repo, ".gitignore"), ".worktrees/\n");
	writeFileSync(path.join(w.repo, "docs", "spec.md"), "# Greeting\n\nAdd a `greet(name)` function.\n");
	for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["commit", "-q", "-m", "init"]]) {
		const r = await w.exec("git", a);
		setup(r.code === 0, `git ${a[0]} failed: ${r.err}`);
	}
}
const eventsOf = (w, id) => readFileSync(path.join(w.state, "auto-runs", id, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });

export const checks = [
	{
		id: "supervisor-lifecycle", cls: "wrong-fact",
		async run(w) {
			w.addRun({ name: "watched", ...executing(20) });
			w.addRun({ name: "alone", ...executing(20) });
			setupStates(await w.list(), { watched: ["running"], alone: ["running"] });
			const a = w.start(["auto-run", "wait", "watched"], { AI_WHISPER_ORIGIN: "term-a" });
			const sa = await waitSeen(w, a, "watched");
			eq(sa.origin, "term-a", "supervisor.origin");
			ok(Date.parse(sa.since) >= a.startedMs - 2000 && Date.parse(sa.since) <= Date.now() + 1000, `supervisor.since is ${show(sa.since)}, the wait began at ${iso(a.startedMs)}`);
			await sleep(1200);
			const b = w.start(["auto-run", "wait", "watched"], { AI_WHISPER_ORIGIN: "term-b" });
			await waitSeen(w, b, "watched", (v) => v.origin === "term-b");
			eq(await supervisorOf(w, "alone"), null, "supervisor of the run nobody waits on");
			b.child.kill("SIGKILL");
			await gone(b);
			const back = await supervisorOf(w, "watched");
			eq(back?.origin, "term-a", "supervisor.origin after the newer waiter was killed");
			eqTime(back.since, sa.since, "supervisor.since of the earlier waiter");
			a.child.kill("SIGKILL");
			await gone(a);
			eq(await supervisorOf(w, "watched"), null, "supervisor after every waiter was killed");
			const c = w.start(["auto-run", "wait", "watched"]);
			const sc = await waitSeen(w, c, "watched");
			ok("origin" in sc && sc.origin === null, `supervisor.origin of a waiter without an origin is ${show(sc.origin)}`);
		},
	},
	{
		id: "supervisor-record-not-proof", cls: "wrong-fact",
		async run(w) {
			const run = w.addRun({ name: "watched", ...executing(20) });
			setupStates(await w.list(), { watched: ["running"] });
			const before = files(w.runDir(run));
			const a = w.start(["auto-run", "wait", "watched"], { AI_WHISPER_ORIGIN: "term-a" });
			await waitSeen(w, a, "watched");
			const oldStart = startTimeOf(a.pid);
			const now = files(w.runDir(run));
			const changed = Object.keys(now).filter((f) => now[f] !== before[f]);
			a.child.kill("SIGKILL");
			await gone(a);
			// Days later the dead waiter's pid belongs to another process: put a live process's pid in its record.
			await sleep(1100);
			const other = w.liveProc();
			setup(alive(other.pid) && (oldStart === "" || startTimeOf(other.pid) !== oldStart), "the stand-in process has the waiter's start time");
			const has = (s) => new RegExp(`(?<!\\d)${a.pid}(?!\\d)`).test(s);
			const mine = changed.filter((f) => existsSync(path.join(w.runDir(run), f)) && (has(f) || has(now[f])));
			if (mine.length === 0 || process.platform !== "linux") throw new SkipCheck("the waiter record's pid could not be found in the run folder");
			const re = new RegExp(`(?<!\\d)${a.pid}(?!\\d)`, "g");
			const moved = mine.map((f) => {
				const p = path.join(w.runDir(run), f);
				writeFileSync(p, readFileSync(p, "latin1").replace(re, String(other.pid)), "latin1");
				const q = path.join(w.runDir(run), path.dirname(f), path.basename(f).replace(re, String(other.pid)));
				if (p !== q) renameSync(p, q);
				return q;
			});
			eq(await supervisorOf(w, "watched"), null, "supervisor when the dead waiter's pid now belongs to another process");
			// The machine went down while a record was being written.
			for (const p of moved) if (!p.endsWith("events.jsonl")) truncateSync(p, Math.floor(statSync(p).size / 2));
			const l = await w.list();
			eq(l.by.watched.supervisor, null, "supervisor with a half-written waiter record");
			ok(l.by.watched.turn, "the run's other facts are lost beside a half-written waiter record");
			const b = w.start(["auto-run", "wait", "watched"], { AI_WHISPER_ORIGIN: "term-b" });
			eq((await waitSeen(w, b, "watched")).origin, "term-b", "supervisor.origin of a new waiter beside a half-written record");
		},
	},
	{
		id: "wait-record-removed", cls: "side-effect",
		async run(w) {
			const names = ["term", "int", "outcome", "leftover"];
			const runs = Object.fromEntries(names.map((n) => [n, w.addRun({ name: n, ...executing(20) })]));
			setupStates(await w.list(), Object.fromEntries(names.map((n) => [n, ["running"]])));
			const before = Object.fromEntries(names.map((n) => [n, files(w.runDir(runs[n]))]));
			const h = Object.fromEntries(names.map((n) => [n, w.start(["auto-run", "wait", n], { AI_WHISPER_ORIGIN: `o-${n}` })]));
			for (const n of names) await waitSeen(w, h[n], n);
			h.term.child.kill("SIGTERM");
			h.int.child.kill("SIGINT");
			h.leftover.child.kill("SIGKILL");
			w.db((d) => d.prepare("UPDATE workflows SET status='halted', halt_reason='a decision is missing', updated_at=? WHERE workflow_id=?").run(ago(0), runs.outcome.wf));
			for (const n of ["term", "int", "leftover"]) {
				const e = await gone(h[n]);
				ok(e, `a wait that got a signal (${n}) still runs 10 seconds later`);
				ok(e.signal !== null || ![0, 10, 11, 12, 13, 14].includes(e.code), `a wait ended by a signal exits ${e.code}, which means a run outcome`);
			}
			const e = await gone(h.outcome, 25_000);
			ok(e, "wait did not end within 25 seconds of the halt");
			eq([e.code, e.out], [10, `auto-run outcome (${runs.outcome.id}): halted\nreason: a decision is missing\n`], "exit status and text of wait");
			const same = (n, what) => {
				const now = files(w.runDir(runs[n]));
				// Where records live is the builder's choice: a file counts only when it still names this wait.
				const mark = new RegExp(`o-${n}(?![\\w-])|(?<!\\d)${h[n].pid}(?!\\d)`);
				const extra = Object.keys(now).filter((f) => now[f] !== before[n][f] && (mark.test(f) || mark.test(now[f])));
				ok(extra.length === 0, `${what} left ${extra.join(", ")} in the run folder`);
			};
			same("term", "wait ended by SIGTERM");
			same("int", "wait ended by SIGINT");
			same("outcome", "wait ended by an outcome");
			// A killed wait leaves its record; the next wait on the run clears it away.
			const again = w.start(["auto-run", "wait", "leftover"], { AI_WHISPER_ORIGIN: "o-again" });
			await waitSeen(w, again, "leftover", (v) => v.origin === "o-again");
			again.child.kill("SIGTERM");
			await gone(again);
			same("leftover", "a killed wait, followed by another wait,");
			for (const n of names) eq(await supervisorOf(w, n), null, `supervisor of ${n} at the end`);
		},
	},
	{
		id: "started-by-origin", cls: "wrong-fact",
		async run(w) {
			await initRepo(w);
			const odd = `phingoo:tab/7 "a b" $(x) ~{}`;
			const cases = { plain: [odd, odd], none: [undefined, null], longest: ["o".repeat(200), "o".repeat(200)], toolong: ["o".repeat(201), null], newline: ["tab\n7", null], accent: ["f\u00e9n\u00eatre", null] };
			const names = Object.keys(cases);
			// The setup command fails, so the host ends at once and no agent is ever started.
			for (const n of names) {
				const r = await w.cli(["auto-run", "start", "--spec", "docs/spec.md", "--name", n, "--setup", "exit 1", "--json"], { env: { AI_WHISPER_ORIGIN: cases[n][0] } });
				setup(r.code === 0, `auto-run start failed: ${r.err}`);
				cases[n].push(JSON.parse(r.out).id);
			}
			setup(await until(() => names.every((n) => { try { return eventsOf(w, cases[n][2]).some((e) => e.type === "host_exited"); } catch { return false; } }), 60_000, 300), "the run hosts did not end");
			w.addRun({ name: "before", ...executing(20) });
			const l = await w.list();
			setupStates(l, { plain: ["setup_failed"], before: ["running"] });
			for (const n of names) {
				const s = l.by[n].startedBy;
				ok(s && typeof s === "object", `${n}: startedBy is ${show(s)} for a run started by this build`);
				eq(s.origin, cases[n][1], `${n}: startedBy.origin`);
			}
			eq(l.by.before.startedBy, null, "startedBy of a run recorded before the change");
		},
	},
	{
		id: "history-origin", cls: "wrong-fact",
		async run(w) {
			const halted = (name) => w.addRun({
				name, created: ago(400), status: "halted", haltReason: "a decision is missing", updated: ago(60),
				phases: [{ name: "plan-writing", start: ago(300), end: ago(60), outcome: "escalated", reason: "a decision is missing", handoffs: [{ step: "implement", to: "implementer", start: ago(300), end: ago(61), handback: "Blocked.", verdict: "escalate", verdictAt: ago(60) }] }],
			});
			const parked = halted("parked");
			const plain = halted("plainpark");
			const resumed = halted("resumed");
			const lost = w.addRun({ name: "lost", ...executing(100), host: await w.deadHost() });
			// `resume` and `restart` only accept a run whose collab has a broker on record.
			let port = 40000 + (process.pid % 10000);
			w.insert([resumed, lost].map((r) => ["broker_daemon", { collab_id: r.collab, host: "127.0.0.1", port: port++, pid: r === lost ? null : w.host().pid, started_at: ago(400), last_heartbeat_at: ago(0) }]));
			setupStates(await w.list(), { parked: ["halted"], plainpark: ["halted"], resumed: ["halted"], lost: ["pair_lost"] });
			const cmd = async (args, env) => { const r = await w.cli(["auto-run", ...args], { env }); setup(r.code === 0, `auto-run ${args[0]} failed: ${r.err}`); };
			await cmd(["park", "parked", "--reason", "ask"], { AI_WHISPER_ORIGIN: "o-park" });
			await cmd(["park", "plainpark", "--reason", "ask"], {});
			await cmd(["resume", "resumed", "--reason", "the spec says so", "--message", "carry on"], { AI_WHISPER_ORIGIN: "o-resume" });
			w.db((d) => d.prepare("UPDATE workflows SET status='halted', halt_reason='again', updated_at=? WHERE workflow_id=?").run(ago(0), resumed.wf));
			await cmd(["resume", "resumed", "--by", "operator", "--message", "use plan B"], { AI_WHISPER_ORIGIN: "o-operator" });
			// The new host cannot write the agents' trust files, so it gives up before it starts an agent.
			const dir = path.join(w.root, "nofile");
			mkdirSync(dir);
			await cmd(["restart", "lost"], { AI_WHISPER_ORIGIN: "o-restart", AUTO_RUN_TRUST_CLAUDE_JSON: dir, AUTO_RUN_TRUST_CODEX_TOML: dir });
			const find = async (run, kind) => { const v = await w.show(run); const x = v.history.find((i) => i.kind === kind); ok(x, `history of ${run} has no ${kind}: ${show(v.history)}`); ok("origin" in x, `${kind} has no origin field`); return x; };
			eq((await find("parked", "parked")).origin, "o-park", "origin of parked");
			eq((await find("plainpark", "parked")).origin, null, "origin of parked without AI_WHISPER_ORIGIN");
			eq((await find("resumed", "judgement_resume")).origin, "o-resume", "origin of judgement_resume");
			eq((await find("resumed", "operator_resume")).origin, "o-operator", "origin of operator_resume");
			eq((await find("lost", "restart")).origin, "o-restart", "origin of restart");
		},
	},
	{
		id: "agent-env-no-origin", cls: "side-effect",
		async run(w) {
			await initRepo(w);
			const log = path.join(w.root, "agent-env");
			const agent = path.join(w.root, "agent.sh");
			// Stands in for the agents' CLIs, through the variables the base code reads.
			writeFileSync(agent, `#!/bin/sh\n[ "$1" = --version ] || env > "${log}.$$"\nsleep 2\n`);
			chmodSync(agent, 0o755);
			const r = await w.cli(["auto-run", "start", "--spec", "docs/spec.md", "--name", "envrun", "--json"], {
				env: { AI_WHISPER_ORIGIN: "term-secret", AI_WHISPER_CLAUDE_CMD: agent, AI_WHISPER_CODEX_CMD: agent, AI_WHISPER_MARK: "kept", AUTO_RUN_TRUST_CLAUDE_JSON: path.join(w.root, "c.json"), AUTO_RUN_TRUST_CODEX_TOML: path.join(w.root, "c.toml") },
			});
			setup(r.code === 0, `auto-run start failed: ${r.err}`);
			const id = JSON.parse(r.out).id;
			const seen = () => readdirSync(w.root).filter((f) => f.startsWith("agent-env.")).map((f) => readFileSync(path.join(w.root, f), "utf8")).filter((t) => /^AI_WHISPER_AUTO_RUN_ID=/m.test(t));
			const got = await until(() => (seen().length > 0 ? seen() : null), 60_000, 200);
			const why = () => { try { return JSON.stringify(eventsOf(w, id).at(-1)); } catch { return "no events"; } };
			setup(got, `no agent process was started: ${why()}`);
			setup(/^AI_WHISPER_MARK=kept$/m.test(got[0]), "the agent does not inherit the starting terminal's environment at all");
			ok(!/^AI_WHISPER_ORIGIN=/m.test(got[0]), "the agent started by the run host has the AI_WHISPER_ORIGIN of the terminal that started the run");
		},
	},
	{
		id: "reading-writes-nothing", cls: "side-effect",
		async run(w) {
			const a = w.addRun({ name: "live", ...executing(60) });
			w.plan(a.wt, "topic", planOf(seq(5)));
			w.ledger(a, "topic", [complete("1"), baseLine("2")]);
			const s = w.claude(a, [[ago(55), { text: "Starting." }], [ago(20), { tool: "Task", input: { description: "x" } }], [ago(3), { text: "Task 1 done." }]]);
			w.claudeSub(a, s.sid, [[ago(19), { text: "Helping." }]]);
			w.codex(a, [[ago(58), { text: "Ready." }]]);
			const dead = await w.deadHost();
			const d = w.addRun({ name: "done", created: ago(500), updated: ago(300), status: "done", host: dead, logsAt: Date.parse(ago(300)), phases: [{ name: "code-review", start: ago(400), end: ago(300), outcome: "done", handoffs: [{ step: "review", to: "reviewer", start: ago(400), end: ago(301), handback: "Approved.", verdict: "approve", verdictAt: ago(300) }] }], moreEvents: [{ at: ago(299.9), type: "host_exited", exit: "done" }] });
			w.claude(d, [[ago(450), { text: "Handing over." }]]);
			setupStates(await w.list(), { live: ["running", "plan-execution"], done: ["done"] });
			// A waiter that died without cleaning up: its record is only wait's to delete.
			const h = w.start(["auto-run", "wait", "live"], { AI_WHISPER_ORIGIN: "x" });
			await waitSeen(w, h, "live");
			h.child.kill("SIGKILL");
			await gone(h);
			const snap = () => w.snapshot();
			const before = snap();
			const doc = await w.show("live");
			const turn = doc.phases[0].turns.find((t) => t.agent === "claude")?.id;
			ok(turn, "show has no turn of claude");
			const cmds = [["list"], ["list", "--json"], ["list", "--live", "--since", "7d", "--json"], ["show", "live"], ["show", "done"], ["show", "done", "--json"], ["show", "live", "--turn", turn, "--json"], ["show", "live", "--turn", turn]];
			for (const c of cmds) {
				const r = await w.cli(["auto-run", ...c]);
				ok(r.code === 0 && r.out.trim() !== "", `auto-run ${c.join(" ")} exited ${r.code} and printed ${show(r.out)}: ${r.err}`);
			}
			const after = snap();
			const diff = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((p) => before[p] !== after[p]).map((p) => `${before[p] ? (after[p] ? "changed" : "deleted") : "created"} ${path.relative(w.root, p)}`);
			ok(diff.length === 0, `list and show are to write nothing, but: ${diff.slice(0, 4).join("; ")}`);
		},
	},
];
