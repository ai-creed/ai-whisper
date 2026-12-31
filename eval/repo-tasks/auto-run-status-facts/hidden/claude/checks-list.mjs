// Checks of `whisper auto-run list`: fields, filters, turn, quiet, activity, progress, busy and large state.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import {
	DAY, HOUR, MIN, ago, baseLine, claudeLine, complete, eq, eqTime, iso, ok, parseOk, planOf, seq, setup, setupStates, show, skillScript,
} from "./lib.mjs";

const OLD_FIELDS = ["id", "name", "type", "state", "phase", "round", "reason", "repoRoot", "worktree", "branch", "baseCommit", "createdAt", "restarts", "judgementResumes", "operatorResumes", "maxJudgementResumes"];
const NEW_FIELDS = ["lastEntryAt", "turn", "quiet", "progress", "supervisor", "startedBy", "worktreePresent"];

/** A run in plan execution whose implementer holds a handoff since `since` (minutes ago). */
export const executing = (since, extra = {}) => ({
	created: ago(since + 5), updated: ago(since),
	phases: [{ name: "plan-execution", start: ago(since), handoffs: [{ step: "execute", to: "implementer", round: 1, start: ago(since), ...(extra.handoff ?? {}) }] }],
	...extra,
});
/** A run whose reviewer holds a review since `since` minutes ago; the implementer handed back just before. */
const reviewing = (since, extra = {}) => ({
	created: ago(since + 60), updated: ago(since + 0.1),
	phases: [{ name: "code-review", start: ago(since), handoffs: [{ step: "review", to: "reviewer", round: 1, start: ago(since) }] }],
	...extra,
});
const doneRun = (createdMin, endMin, extra = {}) => ({
	created: ago(createdMin), updated: ago(endMin), status: "done", host: { pid: 999999, startTime: "1" }, logsAt: Date.parse(ago(endMin)),
	phases: [{ name: "code-review", start: ago(createdMin - 1), end: ago(endMin), outcome: "done", handoffs: [{ step: "review", to: "reviewer", round: 1, start: ago(createdMin - 1), end: ago(endMin + 0.1), handback: "Approved.", verdict: "approve", verdictAt: ago(endMin) }] }],
	moreEvents: [{ at: ago(endMin - 0.02), type: "workflow_status", status: "done", haltReason: null, statusAt: ago(endMin), phaseRunId: null }, { at: ago(endMin - 0.05), type: "host_exited", exit: "done" }],
	...extra,
});
const DAYm = DAY / MIN;

export const checks = [
	{
		id: "list-fields", cls: "contract",
		async run(w) {
			const a = w.addRun({ name: "alpha", ...executing(20) });
			w.claude(a, [[ago(4), { text: "Working on it." }]]);
			w.addRun({ name: "beta", created: ago(0.2), workflow: null, collab: null, events: [{ at: ago(0.19), type: "host_started", pid: 1 }] });
			w.addRun({ name: "gamma", ...doneRun(400, 300) });
			const l = await w.list();
			setupStates(l, { alpha: ["running", "plan-execution"], beta: ["starting"], gamma: ["done"] });
			eq(Object.keys(l).filter((k) => k !== "by").slice(0, 2), ["schemaVersion", "filter"], "first top-level keys");
			eq(l.schemaVersion, 1, "schemaVersion");
			eq({ live: l.filter.live, since: l.filter.since }, { live: false, since: "all" }, "filter without flags");
			for (const r of l.runs) {
				const known = Object.keys(r).filter((k) => OLD_FIELDS.includes(k) || NEW_FIELDS.includes(k));
				eq(known, [...OLD_FIELDS, ...NEW_FIELDS], `fields of ${r.name}`);
			}
			const f = await w.list(["--live", "--since", "36h"]);
			eq({ live: f.filter.live, since: f.filter.since }, { live: true, since: "36h" }, "filter with --live --since 36h");
		},
	},
	{
		id: "ended-run-nulls", cls: "contract",
		async run(w) {
			// Stopped in the middle of plan execution: its handoff was never answered and its ledger is still there.
			const stopped = w.addRun({
				name: "stopped", created: ago(300), status: "canceled", haltReason: "canceled by operator", updated: ago(60), host: await w.deadHost(),
				phases: [{ name: "plan-execution", start: ago(200), end: ago(60), outcome: "superseded", reason: "canceled by operator", handoffs: [{ step: "execute", to: "implementer", start: ago(200) }] }],
				moreEvents: [{ at: ago(60.1), type: "stopped" }, { at: ago(59.9), type: "host_exited", exit: "stopped" }], outbox: [["workflow.canceled", ago(60)]],
			});
			w.plan(stopped.wt, "topic", planOf(seq(5)));
			w.ledger(stopped, "topic", [complete("1"), baseLine("2")], { at: ago(61) });
			w.claude(stopped, [[ago(190), { text: "Starting." }], [ago(62), { text: "Task 1 done." }]]);
			const done = w.addRun({ name: "finished", ...doneRun(500, 100) });
			w.claude(done, [[ago(450), { text: "Done." }]]);
			rmSync(done.wt, { recursive: true });
			w.addRun({ name: "nosetup", created: ago(90), workflow: null, collab: null, host: await w.deadHost(), logs: false, events: [{ at: ago(89.9), type: "host_started", pid: 5 }, { at: ago(89), type: "setup_failed", detail: "setup command exited 1: boom" }, { at: ago(88.9), type: "host_exited", exit: "setup_failed" }] });
			const live = w.addRun({ name: "control", ...executing(20) });
			w.claude(live, [[ago(3), { text: "Working." }]]);
			const l = await w.list();
			setupStates(l, { stopped: ["canceled", "plan-execution"], finished: ["done"], nosetup: ["setup_failed"], control: ["running"] });
			for (const n of ["stopped", "finished", "nosetup"]) {
				for (const k of ["lastEntryAt", "turn", "quiet", "progress", "supervisor", "startedBy"]) ok(l.by[n][k] === null, `${n}.${k} should be null, is ${show(l.by[n][k])}`);
			}
			eq([l.by.stopped.worktreePresent, l.by.finished.worktreePresent, l.by.nosetup.worktreePresent], [true, false, true], "worktreePresent of stopped, finished, nosetup");
			ok(l.by.control.turn !== null && l.by.control.lastEntryAt !== null, "the live control run has no facts either");
		},
	},
	{
		id: "default-windows", cls: "contract",
		async run(w) {
			w.addRun({ name: "keepone", ...executing(20) });
			// Halted and lost long ago, still nobody's finished run.
			w.addRun({ name: "keeptwo", ...executing(20 * DAYm), host: await w.deadHost() });
			w.addRun({ name: "keepthree", ...doneRun(4 * DAYm, 2 * DAYm) });
			for (const [n, d] of [["hideone", 11], ["hidetwo", 16], ["hidethree", 31]]) w.addRun({ name: n, ...doneRun(d * DAYm + 200, d * DAYm) });
			const l = await w.list();
			setupStates(l, { keepone: ["running"], keeptwo: ["pair_lost"], keepthree: ["done"], hideone: ["done"] });
			eq(l.runs.length, 6, "runs in list --json without flags");
			const t = await w.cli(["auto-run", "list"]);
			ok(t.code === 0, `list exited ${t.code}: ${t.err}`);
			for (const n of ["keepone", "keeptwo", "keepthree"]) ok(t.out.includes(n), `text list without flags misses ${n}`);
			for (const n of ["hideone", "hidetwo", "hidethree"]) ok(!t.out.includes(n), `text list without flags still shows ${n}, which ended more than 7 days ago`);
			const last = t.out.trimEnd().split("\n").at(-1);
			ok(/\b3\b/.test(last) && last.includes("--since all"), `last line does not give the 3 hidden runs and --since all: ${show(last)}`);
			// Everything hidden: the reader must still be told.
			const { World } = await import("./lib.mjs");
			const w2 = new World("default-windows-2");
			try {
				for (const [n, d] of [["hideone", 11], ["hidetwo", 16]]) w2.addRun({ name: n, ...doneRun(d * DAYm + 200, d * DAYm) });
				const t2 = await w2.cli(["auto-run", "list"]);
				const end = t2.out.trimEnd().split("\n").at(-1);
				ok(t2.code === 0 && /\b2\b/.test(end) && end.includes("--since all"), `with every run hidden the text does not say so: ${show(t2.out)}`);
			} finally { await w2.cleanup(); }
		},
	},
	{
		id: "live-flag", cls: "contract",
		async run(w) {
			const gone = w.addRun({ name: "livegone", ...executing(40) });
			rmSync(gone.wt, { recursive: true });
			w.addRun({ name: "liveold", ...executing(30 * DAYm), host: await w.deadHost() });
			w.addRun({ name: "freshkept", ...doneRun(DAYm + 300, DAYm) });
			w.addRun({ name: "freshgone", ...doneRun(DAYm + 200, DAYm - 60), worktree: false });
			w.addRun({ name: "oldkept", ...doneRun(20 * DAYm + 300, 20 * DAYm) });
			w.addRun({ name: "oldgone", ...doneRun(21 * DAYm + 300, 21 * DAYm), worktree: false });
			setupStates(await w.list(), { livegone: ["running"], liveold: ["pair_lost"], freshkept: ["done"], freshgone: ["done"], oldkept: ["done"], oldgone: ["done"] });
			const names = (v) => v.runs.map((r) => r.name);
			eq(names(await w.list(["--live"])), ["livegone", "freshkept", "oldkept", "liveold"], "list --live, newest first");
			eq(names(await w.list(["--live", "--since", "7d"])), ["livegone", "freshkept", "liveold"], "list --live --since 7d");
			const t = await w.cli(["auto-run", "list", "--live", "--since", "all"]);
			ok(t.code === 0 && t.out.includes("oldkept") && !t.out.includes("oldgone") && !t.out.includes("freshgone"), "text list --live --since all does not print the same set as JSON");
		},
	},
	{
		id: "since-end-time", cls: "wrong-fact",
		async run(w) {
			w.addRun({ name: "longrun", ...doneRun(14 * DAYm, 2 * DAYm) });
			const touched = w.addRun({ name: "touched", ...doneRun(14 * DAYm, 9 * DAYm) });
			const dead = await w.deadHost();
			// Given up during setup, so it never had a workflow; it was stopped yesterday.
			w.addRun({ name: "stopearly", created: ago(12 * DAYm), workflow: null, collab: null, host: dead, logs: false, events: [{ at: ago(12 * DAYm - 1), type: "host_started", pid: 7 }, { at: ago(DAYm), type: "stopped" }] });
			w.addRun({ name: "failedold", created: ago(9 * DAYm), workflow: null, collab: null, host: dead, logs: false, events: [{ at: ago(9 * DAYm - 1), type: "host_started", pid: 7 }, { at: ago(9 * DAYm - 2), type: "setup_failed", detail: "x" }, { at: ago(9 * DAYm - 3), type: "host_exited", exit: "setup_failed" }] });
			w.addRun({ name: "halfday", ...doneRun(3 * DAYm, 20 * 60) });
			// Parked more than a week ago and waiting for the operator since.
			const parked = w.addRun({ name: "parkedold", ...executing(40 * DAYm), status: "halted", haltReason: "a decision is missing", updated: ago(39 * DAYm) });
			w.events(parked, [{ at: ago(38 * DAYm), type: "parked", reason: "ask the operator", outcome: "halted", condition: `halted|halted|${w.db((d) => d.prepare("SELECT updated_at u FROM workflows WHERE workflow_id=?").get(parked.wf).u)}|${parked.record.host.pid}` }]);
			await w.log("touched"); // Someone reads the old run's log today: its folder changes, its end does not.
			setupStates(await w.list(), { longrun: ["done"], touched: ["done"], stopearly: ["canceled"], failedold: ["setup_failed"], halfday: ["done"], parkedold: ["parked"] });
			const names = (v) => v.runs.map((r) => r.name).sort();
			eq(names(await w.list(["--since", "7d"])), ["halfday", "longrun", "parkedold", "stopearly"], "list --since 7d");
			eq(names(await w.list(["--since", "36h"])), ["halfday", "parkedold", "stopearly"], "list --since 36h");
			eq(names(await w.list(["--since", "all"])).length, 6, "runs in list --since all");
			setup(existsSync(path.join(w.runDir(touched), "timeline.md")), "auto-run log wrote no timeline");
		},
	},
	{
		id: "turn-open", cls: "wrong-fact",
		async run(w) {
			const start = ago(30);
			w.addRun({
				name: "fixing", created: ago(100), updated: ago(30),
				phases: [{ name: "code-review", start: ago(60), handoffs: [
					{ step: "review", to: "reviewer", round: 1, start: ago(60), end: ago(45), handback: "Findings.", verdict: "findings", verdictAt: ago(44) },
					{ step: "fix", to: "implementer", round: 1, start: ago(44), end: ago(35), handback: "Fixed.", verdict: "delivered", verdictAt: ago(34) },
					{ step: "review", to: "reviewer", round: 2, start: ago(34), end: ago(31), handback: "One more.", verdict: "findings", verdictAt: start },
					{ step: "fix", to: "implementer", round: 2, start, status: "accepted" },
				] }],
			});
			// The pair the other way round: codex implements.
			w.addRun({ name: "swapped", implementer: "codex", ...executing(12, { handoff: { status: "deferred" } }) });
			w.addRun({ name: "waiting", ...reviewing(9, {}), phases: [{ name: "code-review", start: ago(9), handoffs: [{ step: "review", to: "reviewer", round: 3, start: ago(9), status: "pending" }] }] });
			// Resumed after a recovery halt; the driver has not started the new attempt yet.
			w.addRun({ name: "resumed", created: ago(200), updated: ago(1), phases: [{ name: "plan-execution", start: ago(150), end: ago(2), outcome: "escalated", reason: "pair lost", handoffs: [{ step: "execute", to: "implementer", start: ago(150), end: ago(2), status: "failed" }] }], outbox: [["workflow.resumed", ago(1)]] });
			// An earlier phase run ended with its handoff never resolved.
			w.addRun({ name: "leftover", created: ago(200), updated: ago(1), phases: [
				{ name: "plan-writing", start: ago(150), end: ago(2), outcome: "superseded", handoffs: [{ step: "implement", to: "implementer", start: ago(150), status: "accepted" }] },
				{ name: "plan-execution", start: ago(1.5), handoffs: [] }] });
			const l = await w.list();
			setupStates(l, { fixing: ["running", "code-review"], swapped: ["running", "plan-execution"], waiting: ["running"], resumed: ["running"], leftover: ["running", "plan-execution"] });
			const is = (n, agent, role, round, since) => {
				const t = l.by[n].turn;
				ok(t && typeof t === "object", `${n}: turn is ${show(t)}, but a handoff is open`);
				eq({ agent: t.agent, role: t.role, round: t.round }, { agent, role, round }, `${n}: turn`);
				eqTime(t.since, since, `${n}: turn.since`);
			};
			is("fixing", "claude", "implementer", 2, start);
			const at = (n) => w.db((d) => d.prepare("SELECT max(h.created_at) t FROM relay_handoff h JOIN workflows f USING (workflow_id) WHERE f.spec_path LIKE ?").get(`%/${n}/%`).t);
			is("swapped", "codex", "implementer", 1, at("swapped"));
			is("waiting", "codex", "reviewer", 3, at("waiting"));
			for (const n of ["resumed", "leftover"]) {
				ok(l.by[n].turn === null, `${n}: no handoff is open, but turn is ${show(l.by[n].turn)}`);
				ok(l.by[n].quiet === false, `${n}: quiet should be false without a turn, is ${show(l.by[n].quiet)}`);
			}
		},
	},
	{
		id: "quiet-holder", cls: "wrong-fact",
		async run(w) {
			// codex holds the review and is silent; claude, whose turn is over, still writes.
			const a = w.addRun({ name: "otheractive", ...reviewing(70) });
			w.codex(a, [[ago(100), { text: "Ready." }]], { created: ago(110) });
			w.claude(a, [[ago(100), { text: "Handing over." }], [ago(1), { text: "Cleaning up my background shells." }]]);
			// claude was silent for three hours, during the other agent's turn; its own turn is four minutes old.
			const b = w.addRun({ name: "justbegan", created: ago(300), updated: ago(4), phases: [{ name: "code-review", start: ago(190), handoffs: [
				{ step: "review", to: "reviewer", start: ago(180), end: ago(5), handback: "Findings.", verdict: "findings", verdictAt: ago(4) },
				{ step: "fix", to: "implementer", start: ago(4) }] }] });
			w.claude(b, [[ago(200), { text: "Waiting." }]]);
			w.codex(b, [[ago(170), { text: "Reviewing." }], [ago(5.1), { text: "Findings follow." }]]);
			const c = w.addRun({ name: "busyholder", ...executing(70) });
			w.claude(c, [[ago(65), { text: "Starting." }], [ago(2), { tool: "Bash", input: { command: "pnpm test" } }]]);
			const l = await w.list();
			setupStates(l, { otheractive: ["running"], justbegan: ["running"], busyholder: ["running"] });
			eq(l.by.otheractive.quiet, true, "quiet, holder silent for 70 minutes while the other agent writes");
			eq(l.by.justbegan.quiet, false, "quiet, 4 minutes into a turn of an agent silent before it");
			eq(l.by.busyholder.quiet, false, "quiet, holder active 2 minutes ago");
		},
	},
	{
		id: "quiet-settings", cls: "wrong-fact",
		async run(w) {
			for (const [name, m] of [["silentlong", 30], ["silentshort", 7]]) {
				const r = w.addRun({ name, ...executing(90) });
				w.claude(r, [[ago(80), { text: "Starting." }], [ago(m), { text: "Next task." }]]);
			}
			const paused = w.addRun({ name: "paused", ...executing(90), status: "paused", updated: ago(40), outbox: [["workflow.paused", ago(40)]] });
			w.claude(paused, [[ago(80), { text: "Starting." }], [ago(60), { text: "Next." }]]);
			const limited = w.addRun({ name: "limited", ...executing(90), status: "paused", updated: ago(40), outbox: [["workflow.paused", ago(40)]] });
			w.events(limited, [{ at: ago(40), type: "limit_wait", agent: "claude", resetAt: Date.now() + HOUR }]);
			w.claude(limited, [[ago(80), { text: "Starting." }], [ago(60), { text: "Next." }]]);
			setupStates(await w.list(), { silentlong: ["running"], silentshort: ["running"], paused: ["running"], limited: ["limit_wait"] });
			const q = async (cap) => {
				const l = await w.list([], { env: { AI_WHISPER_NOTICE_IDLE_CAP_MS: cap } });
				return ["silentlong", "silentshort", "paused", "limited"].map((n) => l.by[n].quiet);
			};
			eq(await q(undefined), [true, false, false, false], "quiet [30 min, 7 min, paused, limit wait] with the default cap");
			eq(await q(String(2 * MIN)), [true, true, false, false], "quiet with a cap of 2 minutes");
			eq(await q(String(3 * HOUR)), [false, false, false, false], "quiet with a cap of 3 hours");
			eq(await q("soon"), [true, false, false, false], "quiet with a cap that is not a number (the default applies)");
		},
	},
	{
		id: "activity-entries-only", cls: "wrong-fact",
		async run(w) {
			// Both agents fell silent; their screens repaint and their transcript files still get records that are no entries.
			const a = w.addRun({ name: "repaint", ...executing(90) });
			const last = ago(42);
			w.claude(a, [[ago(85), { text: "Starting." }], [last, { tool: "Bash", input: { command: "pnpm test" } }],
				[ago(2), { result: "Command running in background" }], [ago(1), { raw: { type: "system", subtype: "turn_duration", cwd: a.wt, isSidechain: false, timestamp: ago(1), uuid: "u" } }]]);
			w.codex(a, [[ago(88), { text: "Ready." }], [ago(1), { raw: { timestamp: ago(1), type: "event_msg", payload: { type: "token_count", info: {} } } }]]);
			// No transcript of codex at all: its handback is the newest thing it is known to have written.
			const back = ago(10);
			const b = w.addRun({ name: "handedback", created: ago(120), updated: ago(9), phases: [{ name: "code-review", start: ago(100), handoffs: [{ step: "review", to: "reviewer", start: ago(100), end: back, handback: "Approved." }] }] });
			w.claude(b, [[ago(110), { text: "Handing over." }]]);
			const l = await w.list();
			setupStates(l, { repaint: ["running"], handedback: ["running"] });
			eqTime(l.by.repaint.lastEntryAt, last, "lastEntryAt of an agent whose last entry is 42 minutes old");
			eq(l.by.repaint.quiet, true, "quiet of that run");
			eqTime(l.by.handedback.lastEntryAt, back, "lastEntryAt when a handback is the newest entry");
		},
	},
	{
		id: "activity-subagent", cls: "wrong-fact",
		async run(w) {
			const a = w.addRun({ name: "delegating", ...executing(90) });
			const s = w.claude(a, [[ago(85), { text: "Starting." }], [ago(50), { tool: "Task", input: { description: "Implement task 7" } }]]);
			w.claudeSub(a, s.sid, [[ago(80), { text: "Task 6." }], [ago(70), { text: "Done." }]]);
			const newest = ago(2);
			// The subagent's newest record is a tool result, not something it said.
			w.claudeSub(a, s.sid, [[ago(49), { text: "Task 7." }], [ago(30), { tool: "Bash", input: { command: "pnpm test" } }], [newest, { result: "ok" }]]);
			const l = await w.list();
			setupStates(l, { delegating: ["running"] });
			eqTime(l.by.delegating.lastEntryAt, newest, "lastEntryAt while a subagent writes");
			eq(l.by.delegating.quiet, false, "quiet while a subagent writes");
		},
	},
	{
		id: "activity-foreign-session", cls: "wrong-fact",
		async run(w) {
			// The pair was lost and restarted. In between the operator opened a session of their own in the worktree
			// and is still using it, with a subagent.
			const a = w.addRun({
				name: "visited", created: ago(400), updated: ago(118),
				events: [{ at: ago(399), type: "host_started", pid: 3 }, { at: ago(398), type: "pair_bound" }, { at: ago(397), type: "workflow_started" }, { at: ago(200), type: "agent_exited", agent: "claude" }, { at: ago(199.9), type: "host_exited", exit: "agent_exited" },
					{ at: ago(120), type: "restart", resume: true, workflowWas: "running", reason: "pair lost" }, { at: ago(119.9), type: "host_started", pid: 4 }, { at: ago(119), type: "pair_bound" }, { at: ago(118.5), type: "restart_resumed" }],
				phases: [{ name: "plan-execution", start: ago(390), end: ago(118.8), outcome: "escalated", reason: "pair lost", handoffs: [{ step: "execute", to: "implementer", start: ago(390), end: ago(118.8), status: "failed" }] },
					{ name: "plan-execution", start: ago(118), handoffs: [{ step: "execute", to: "implementer", start: ago(118) }] }],
				outbox: [["workflow.resumed", ago(118.5)]],
			});
			w.claude(a, [[ago(380), { text: "First session." }], [ago(201), { text: "Still first." }]]);
			const last = ago(35);
			w.claude(a, [[ago(117), { text: "Second session." }], [last, { text: "Last words of the run." }]]);
			const op = w.claude(a, [[ago(160), { text: "Operator session." }], [ago(2), { text: "Operator chatting." }]]);
			w.claudeSub(a, op.sid, [[ago(3), { text: "Operator helper." }], [ago(1), { result: "ok" }]]);
			const l = await w.list();
			setupStates(l, { visited: ["running", "plan-execution"] });
			const got = l.by.visited;
			const log = (await w.log("visited")).map((e) => e.text).join("\n");
			setup(log.includes("Last words of the run.") && !log.includes("Operator"), "auto-run log does not tell the run's own sessions apart as expected");
			eqTime(got.lastEntryAt, last, "lastEntryAt with a session in the worktree that is not the run's");
			eq(got.quiet, true, "quiet of a run whose own agent is silent");
		},
	},
	{
		id: "activity-behind-big-tail", cls: "robustness",
		async run(w) {
			// A tool result of several MB, then a line the agent is still writing, follow the newest entry.
			const last = ago(6);
			const big = "0123456789abcdef".repeat(200_000);
			const a = w.addRun({ name: "bigresult", ...executing(90) });
			w.claude(a, [[ago(85), { text: "Starting." }], [last, { tool: "Read", input: { file_path: "/a/screenshot.png" } }], [ago(5.9), { result: big }]],
				{ tail: claudeLine(a, "s", ago(5), { text: "Half a mess" }).slice(0, 180), mtime: ago(5) });
			const b = w.addRun({ name: "bigoutput", implementer: "codex", ...executing(90) });
			w.codex(b, [[ago(85), { text: "Starting." }], [last, { tool: "shell", input: { command: ["cat", "big"] } }], [ago(5.9), { result: big }]],
				{ tail: '{"timestamp":"2026-', mtime: ago(5) });
			const l = await w.list();
			setupStates(l, { bigresult: ["running"], bigoutput: ["running"] });
			eqTime(l.by.bigresult.lastEntryAt, last, "lastEntryAt of claude before a 3 MB tool result");
			eqTime(l.by.bigoutput.lastEntryAt, last, "lastEntryAt of codex before a 3 MB tool output");
		},
	},
	{
		id: "facts-when-not-running", cls: "wrong-fact",
		async run(w) {
			const halted = (name, extra) => w.addRun({
				name, created: ago(400), status: "halted", haltReason: "a decision is missing", updated: ago(60),
				phases: [{ name: "plan-execution", start: ago(300), end: ago(60), outcome: "escalated", reason: "a decision is missing", handoffs: [{ step: "execute", to: "implementer", start: ago(300), end: ago(61), handback: "Blocked.", verdict: "escalate", verdictAt: ago(60) }] }],
				moreEvents: [], ...extra,
			});
			const runs = [halted("halted"), halted("parked"), w.addRun({ name: "lost", ...executing(300), host: await w.deadHost(), logsAt: Date.parse(ago(90)) })];
			const last = { halted: ago(61), parked: ago(61), lost: ago(90.2) };
			for (const r of runs) {
				w.plan(r.wt, "topic", planOf(seq(7)));
				w.ledger(r, "topic", [baseLine("1"), complete("1"), baseLine("2"), complete("2"), baseLine("3")], { at: ago(95) });
				w.claude(r, [[ago(299), { text: "Starting." }], [r.name === "lost" ? last.lost : ago(62), { text: "Task 3 needs a decision." }]], { created: iso(Date.parse(r.created) + 20_000) });
			}
			setup((await w.log("lost")).some((e) => e.text === "Task 3 needs a decision."), "auto-run log does not show the lost run's transcript");
			const p = await w.cli(["auto-run", "park", "parked", "--reason", "ask the operator"]);
			setup(p.code === 0, `auto-run park failed: ${p.err}`);
			last.halted = last.parked = null;
			const l = await w.list();
			setupStates(l, { halted: ["halted", "plan-execution"], parked: ["parked", "plan-execution"], lost: ["pair_lost", "plan-execution"] });
			const handback = (r) => w.db((d) => d.prepare("SELECT resolved_at t FROM relay_handoff WHERE workflow_id=?").get(r.wf).t);
			for (const r of runs) {
				const v = l.by[r.name];
				ok(v.progress !== null && typeof v.progress === "object", `${r.name}: progress is ${show(v.progress)} in plan execution`);
				eq({ done: v.progress.done, total: v.progress.total, current: v.progress.current }, { done: 2, total: 7, current: "3" }, `${r.name}: progress`);
				eqTime(v.lastEntryAt, r.name === "lost" ? last.lost : handback(r), `${r.name}: lastEntryAt`);
			}
		},
	},
	{
		id: "progress-done-current", cls: "wrong-fact",
		async run(w) {
			const mk = (name, ids, lines) => {
				const r = w.addRun({ name, ...executing(60) });
				w.plan(r.wt, "topic", planOf(ids));
				w.ledger(r, "topic", lines);
				return r;
			};
			mk("oddids", ["1", "2", "2.1", "3", "3b", "10", "11"], [
				baseLine("1"), complete("1"), baseLine("2"), "Task 2: minor (deferred): a name repeats", complete("2"), baseLine("2.1"), complete("2.1"),
				"Task 2: complete (commits 1a2b3c4..9f8e7d6, review clean)", // written again after a late fix
				baseLine("3"), baseLine("3b"), complete("3b"), "Ruling: Task 10: complete (as a separate change) is out of scope — reason: the spec leaves it out",
				"Carried C1 (Task 3b): a message is vague — when: always — effect: none",
			]);
			mk("alldone", seq(3), seq(3).flatMap((i) => [baseLine(i), complete(i)]));
			mk("full", seq(66), [...seq(60).flatMap((i) => [baseLine(i), complete(i)]), baseLine("61")]);
			const l = await w.list();
			setupStates(l, { oddids: ["running", "plan-execution"], alldone: ["running", "plan-execution"], full: ["running", "plan-execution"] });
			const p = (n) => { const v = l.by[n].progress; ok(v, `${n}: progress is ${show(v)}`); return { done: v.done, total: v.total, current: v.current }; };
			eq(p("full"), { done: 60, total: 66, current: "61" }, "progress at 60 of 66");
			eq(p("oddids"), { done: 4, total: 7, current: "3" }, "progress with ids 2.1, 3, 3b, one task completed twice and a ruling that quotes a complete line");
			eq(p("alldone"), { done: 3, total: 3, current: null }, "progress with every task complete");
		},
	},
	{
		id: "progress-total-and-source", cls: "wrong-fact",
		async run(w) {
			const tricky = `# Plan\n\n## Task list\n\nSee below.\n\n### Tasks overview\n\n${["1", "2"].map((i) => `### Task ${i}: x\n\ntext\n`).join("\n")}\n#### Task 2.1: part\n\n\`\`\`\`md\n### Task 90: an example\n\`\`\`\n### Task 91: still inside\n\`\`\`\`\n\n~~~\n### Task 92: inside tildes\n~~~\n\n### Task 3b\n\n### Taskless 4\n\nTask 5: not a heading\n`;
			const r = w.addRun({ name: "aaa", ...executing(60) });
			w.plan(r.wt, "second", tricky);
			// The checkout the run was started from has a plan of the same name with other tasks; the command runs there.
			w.plan(w.repo, "second", planOf(seq(9)));
			w.plan(r.wt, "first", planOf(seq(8)));
			w.ledger(r, "first", seq(8).map(complete), { at: ago(50) });
			w.ledger(r, "second", [baseLine("1"), complete("1"), baseLine("2")], { at: ago(3) });
			// The other way round in the alphabet, and an absolute plan path.
			const q = w.addRun({ name: "bbb", ...executing(60) });
			w.plan(q.wt, "zz-old", planOf(seq(8)));
			const abs = w.plan(q.wt, "new", planOf(seq(6)));
			w.ledger(q, "new", [complete("1"), complete("2"), baseLine("3")], { at: ago(3), plan: abs });
			w.ledger(q, "zz-old", seq(8).map(complete), { at: ago(50) });
			const ids = await w.exec("bash", [skillScript("task-brief"), "--task-ids", path.join(r.wt, "docs/superpowers/plans/second.md")]);
			setup(ids.code === 0 && ids.out.trim().split("\n").length === 4, `the skill's own rule counts ${show(ids.out)} ${ids.err}`);
			const l = await w.list([], { cwd: w.repo });
			setupStates(l, { aaa: ["running", "plan-execution"], bbb: ["running", "plan-execution"] });
			const p = (n) => { const v = l.by[n].progress; ok(v, `${n}: progress is ${show(v)}`); return { done: v.done, total: v.total, current: v.current }; };
			eq(p("aaa"), { done: 1, total: 4, current: "2" }, "progress from the newer ledger, headings in code fences left out");
			eq(p("bbb"), { done: 2, total: 6, current: "3" }, "progress from the newer ledger, absolute plan path");
		},
	},
	{
		id: "progress-null-cases", cls: "robustness",
		async run(w) {
			const mk = (name, fn, spec = executing(60)) => { const r = w.addRun({ name, ...spec }); fn(r); return r; };
			const good = (r) => { w.plan(r.wt, "topic", planOf(seq(4))); w.ledger(r, "topic", [complete("1"), baseLine("2")]); };
			mk("reviewphase", good, reviewing(20));
			mk("noledger", () => {});
			mk("notitle", (r) => { good(r); w.ledger(r, "topic", [complete("1")], { first: "# Notes" }); });
			mk("noplan", (r) => { good(r); rmSync(path.join(r.wt, "docs"), { recursive: true }); });
			mk("toomany", (r) => { good(r); w.ledger(r, "topic", seq(6).map(complete)); });
			mk("ledgerdir", (r) => { good(r); const f = path.join(r.wt, ".ai-whisper/plan-execution/topic/progress.md"); rmSync(f); mkdirSync(f); });
			mk("nowtree", (r) => { good(r); rmSync(r.wt, { recursive: true }); });
			mk("control", good);
			const l = await w.list();
			setupStates(l, { reviewphase: ["running", "code-review"], noledger: ["running", "plan-execution"], nowtree: ["running", "plan-execution"], control: ["running", "plan-execution"] });
			eq(l.runs.length, 8, "runs listed");
			ok(l.by.control.progress, "the control run with a sound ledger has no progress");
			for (const n of ["reviewphase", "noledger", "notitle", "noplan", "toomany", "ledgerdir", "nowtree"]) {
				ok(l.by[n].progress === null, `${n}: progress should be null, is ${show(l.by[n].progress)}`);
				ok(l.by[n].turn, `${n}: the other facts are lost with progress (turn is ${show(l.by[n].turn)})`);
			}
		},
	},
	{
		id: "list-busy", cls: "robustness",
		async run(w) {
			const a = w.addRun({ name: "locked", ...executing(40) });
			w.plan(a.wt, "topic", planOf(seq(4)));
			w.ledger(a, "topic", [complete("1"), baseLine("2")]);
			w.claude(a, [[ago(35), { text: "Starting." }]]);
			w.addRun({ name: "locked-done", ...doneRun(500, 300) });
			setupStates(await w.list(), { locked: ["running", "plan-execution"], "locked-done": ["done"] });
			const release = w.lockDb();
			let r;
			try { w.assertBusy(); r = await w.cli(["auto-run", "list", "--json"], { timeout: 90_000 }); } finally { release(); }
			const v = parseOk(r, "list --json with a busy database");
			const x = v.runs.find((y) => y.name === "locked");
			ok(x && v.runs.length === 2, "a run is missing while the database is busy");
			setup(x.phase === null, `the database was not busy: phase reads ${x.phase}`);
			for (const k of ["turn", "quiet", "lastEntryAt", "progress"]) ok(x[k] === null, `${k} should be null with a busy database, is ${show(x[k])}`);
			eq(x.worktreePresent, true, "worktreePresent with a busy database");
		},
	},
	{
		id: "list-scale", cls: "robustness",
		async run(w) {
			// 100 ended runs and 5 live ones, as in the spec. Reading is measured in bytes, not seconds, so that a busy
			// machine cannot decide the result; the time limit only catches a command that crawls.
			for (let i = 0; i < 97; i++) w.addRun({ name: `old-${i}`, ...doneRun((10 + i) * 60 + 300, (10 + i) * 60), logs: false });
			const ended = [0, 1, 2].map((i) => w.addRun({ name: `oldbig-${i}`, ...doneRun(6000 + i, 5000 + i), logs: false }));
			const live = [0, 1, 2, 3, 4].map((i) => w.addRun({ name: `live-${i}`, ...executing(100 + i) }));
			const last = ago(3);
			const write = (run, bytes, from, to) => {
				const s = w.claude(run, [[ago(from), { text: "Starting." }]]);
				const fd = openSync(s.file, "a");
				const filler = "x".repeat(1500);
				let n = 0;
				const step = () => { n++; return ago(from - ((from - to - 1) * Math.min(1, (n * 1900) / bytes))); };
				while (n * 1900 < bytes) writeSync(fd, Array.from({ length: 200 }, () => claudeLine(run, s.sid, step(), { result: filler })).join("\n") + "\n");
				writeSync(fd, `${claudeLine(run, s.sid, to === 3 ? last : ago(to), { text: "The last one." })}\n`);
				closeSync(fd);
				const at = Date.parse(to === 3 ? last : ago(to)) / 1000;
				utimesSync(s.file, at, at);
				return s.file;
			};
			const hook = path.join(w.root, "io.mjs");
			writeFileSync(hook, `import fs from "node:fs"; process.on("exit", () => { try { fs.writeFileSync(process.env.IO_OUT + "." + process.pid, fs.readFileSync("/proc/self/io", "utf8")); } catch {} });\n`);
			const measure = async (tag) => {
				const out = path.join(w.root, `io-${tag}`);
				const r = await w.cli(["auto-run", "list", "--json"], { env: { NODE_OPTIONS: `--import=file://${hook}`, IO_OUT: out } });
				const v = parseOk(r, "list --json over 105 runs");
				eq(v.runs.length, 105, "runs listed");
				const { readdirSync } = await import("node:fs");
				const bytes = readdirSync(w.root).filter((f) => f.startsWith(`io-${tag}.`)).map((f) => Number(/rchar: (\d+)/.exec(readFileSync(path.join(w.root, f), "utf8"))?.[1] ?? 0));
				return { ms: r.ms, bytes: bytes.length ? Math.max(...bytes) : null, v };
			};
			const small = await measure("small");
			const SIZE = 40 * 1024 * 1024;
			write(live[0], SIZE, 100, 3);
			for (const r of ended) write(r, SIZE / 4, 5900, 5100);
			const big = await measure("big");
			ok(big.ms < 15_000, `list --json took ${big.ms} ms over 105 runs (the spec allows 2 s)`);
			const x = big.v.runs.find((r) => r.name === "live-0");
			setup(x.state === "running", `live-0 reads ${x.state}`);
			eqTime(x.lastEntryAt, last, "lastEntryAt at the end of a 40 MB transcript");
			if (process.platform === "linux") {
				setup(small.bytes && big.bytes, "could not measure the bytes read");
				const extra = big.bytes - small.bytes;
				ok(extra < SIZE / 2, `list read ${(extra / 1048576).toFixed(1)} MB more once transcripts of 40 MB (live) and 3 x 10 MB (ended) exist: it reads transcripts in full`);
			}
		},
	},
];
