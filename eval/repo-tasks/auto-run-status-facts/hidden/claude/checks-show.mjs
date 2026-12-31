// Checks of `whisper auto-run show`: the document, turns and entries, paging, agents and history.
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MIN, World, ago, claudeLine, codexLine, eq, eqTime, iso, ok, parseOk, setup, setupStates, show } from "./lib.mjs";
import { executing } from "./checks-list.mjs";

const BLOCKED = "the spec contradicts itself on the cache size";
const ms = (s) => Date.parse(s);

/**
 * A spec-driven run ten hours old: spec-refining with a findings round, plan-writing, a plan execution that was
 * halted and resumed by judgement, and a second plan execution that is still open. As in the base code, a verdict
 * and the handoff it creates share one timestamp, and so do a phase's start and its first handoff.
 */
function fullRun(w, name, o = {}) {
	const t0 = Date.now();
	const T = (m) => iso(t0 - Math.round(m * MIN));
	const phases = [
		{ name: "spec-refining", start: T(597), end: T(569.9), outcome: "done", handoffs: [
			{ step: "review", to: "reviewer", round: 1, start: T(597), end: T(590), handback: "Findings: two.", verdict: "findings", verdictAt: T(589.9) },
			{ step: "fix", to: "implementer", round: 1, start: T(589.9), end: T(580), handback: "Fixed both.", verdict: "delivered", verdictAt: T(579.9) },
			{ step: "review", to: "reviewer", round: 2, start: T(579.9), end: T(570), handback: "Approved.", verdict: "approve", verdictAt: T(569.9) }] },
		{ name: "plan-writing", start: T(569.8), end: T(479.9), outcome: "done", handoffs: [
			{ step: "implement", to: "implementer", round: 1, start: T(569.8), end: T(500), handback: "Plan written.", verdict: "delivered", verdictAt: T(499.9) },
			{ step: "review", to: "reviewer", round: 1, start: T(499.9), end: T(480), handback: "Approved.", verdict: "approve", verdictAt: T(479.9) }] },
		{ name: "plan-execution", start: T(479.8), end: T(300), outcome: "escalated", reason: BLOCKED, handoffs: [
			{ step: "execute", to: "implementer", round: 1, start: T(479.8), end: T(301), handback: "Blocked: which cache size?", verdict: "escalate", verdictAt: T(300) }] },
		{ name: "plan-execution", start: T(289.9), handoffs: [{ step: "execute", to: "implementer", round: 1, start: T(289.9) }] },
	];
	const run = w.addRun({ name, created: T(600), updated: T(289.95), phases, outbox: [["workflow.resumed", T(290)]], ...o });
	w.events(run, [
		{ at: T(299.97), type: "workflow_status", status: "halted", haltReason: BLOCKED, statusAt: T(300), phaseRunId: run.phaseRuns[2] },
		{ at: T(289.98), type: "judgement_resume", haltReason: BLOCKED, reason: "the spec names one size elsewhere", message: "Use 64 MB." },
		{ at: T(289.94), type: "workflow_status", status: "running", haltReason: null, statusAt: T(290), phaseRunId: null },
	]);
	return { run, T, phases };
}
const LONG = `Long: ${"word ".repeat(200)}`.trim();
function fullTranscripts(w, run, T) {
	const c = w.claude(run, [
		[T(598.5), { text: "Mounted and waiting." }], [T(588), [{ text: "Fixing the two findings." }, { tool: "Edit", input: { file_path: "/a/spec.md" } }]], [T(582), { text: LONG }],
		[T(560), { tool: "Read", input: { file_path: "/a/spec.md" } }], [T(505), { tool: "Write", input: { file_path: "/a/plan.md" } }],
		[T(470), { text: "Starting with task 1." }], [T(310), { text: "The last word of the turn.\nSecond line." }], [T(300.5), { text: "After the handback." }],
		[T(280), { text: "Going on with 64 MB." }], [T(20), { text: "Task 9 is approved." }], [T(10), { tool: "Bash", input: { command: "pnpm test" } }],
	]);
	const x = w.codex(run, [
		[T(596), { text: "Reading the spec." }], [T(591), { text: "Two findings so far." }], [T(575), { tool: "shell", input: { command: ["git", "diff"] } }], [T(571), { text: "Both are fixed." }],
		[T(485), { text: "The plan covers the spec." }], [T(305), { text: "Reviewer muttering to itself." }],
	]);
	return { c, x };
}
const allItems = (doc) => doc.phases.flatMap((p) => p.turns.map((t) => ({ ...t, phase: p.name })));
async function readAll(w, name, doc) {
	const out = [];
	for (const t of allItems(doc)) {
		const { entries } = await w.page(name, t.id, 500);
		out.push({ ...t, entries });
	}
	return out;
}
const key = (e) => `${e.at.slice(11, 19)}|${e.actor}|${e.text.split("\n")[0]}`;
const logKey = (e) => `${e.time}|${e.actor}|${e.text}`;
/** What two lists of strings do not share, counting repeats. */
function multiDiff(a, b) {
	const n = new Map();
	for (const x of a) n.set(x, (n.get(x) ?? 0) + 1);
	for (const x of b) n.set(x, (n.get(x) ?? 0) - 1);
	return { onlyA: [...n].filter(([, v]) => v > 0).map(([k]) => k), onlyB: [...n].filter(([, v]) => v < 0).map(([k]) => k) };
}

export const checks = [
	{
		id: "argument-errors", cls: "contract",
		async run(w) {
			const { run, T } = fullRun(w, "alpha");
			fullTranscripts(w, run, T);
			setupStates(await w.list(), { alpha: ["running", "plan-execution"] });
			const turn = (await w.show("alpha")).phases[0].turns[0].id;
			await w.show("alpha", ["--turn", turn, "--limit", "1"]);
			await w.show("alpha", ["--turn", turn, "--limit", "500"]);
			await w.list(["--since", "1h"]);
			const w2 = new World("argument-errors-2");
			try {
				w2.addRun({ name: "broken", ...executing(20) });
				for (const f of readdirSync(w2.state)) if (f.startsWith("state.db")) rmSync(path.join(w2.state, f));
				writeFileSync(path.join(w2.state, "state.db"), "this is not a database ".repeat(100));
				const s = (...a) => [w, ["show", "alpha", ...a]];
				const cases = [
					...["7", "week", "0d", "1.5d", "-2d", "7 d", ""].map((v) => [w, ["list", `--since=${v}`, "--json"]]), [w, ["list", "--since", "week"]],
					s("--limit", "5", "--json"), s("--before", "x", "--json"), ...["0", "501", "ten", "2.5"].map((n) => s("--turn", turn, "--limit", n, "--json")),
					s("--turn", "no-such-turn", "--json"), s("--turn", turn, "--before", "not-a-cursor", "--json"), s("--pretty"),
					[w, ["show", "nosuchrun", "--json"]], [w2, ["show", "broken", "--json"]], [w2, ["show", "broken", "--turn", turn, "--json"]],
				];
				const bad = [];
				await Promise.all([0, 1, 2].map(async (lane) => {
					for (let i = lane; i < cases.length; i += 3) {
						const [world, args] = cases[i];
						const r = await world.cli(["auto-run", ...args]);
						if (r.code !== 1 || r.out !== "" || r.err.trim() === "") bad.push(`${args.map((a) => (a === turn ? "<turn>" : a)).join(" ")}${world === w2 ? " (damaged database)" : ""}: exit ${r.code}, ${r.out.length} bytes on stdout, ${r.err.length} on stderr`);
					}
				}));
				ok(bad.length === 0, `expected exit 1, empty stdout and a message on stderr; ${bad.join("; ")}`);
			} finally { await w2.cleanup(); }
		},
	},
	{
		id: "show-document", cls: "contract",
		async run(w) {
			const { run, T } = fullRun(w, "alpha");
			fullTranscripts(w, run, T);
			// A finished run of the same name, whose worktree is gone, and a pair the other way round.
			w.addRun({ name: "alpha", collabStatus: "stopped", created: ago(9000), updated: ago(8000), status: "done", host: await w.deadHost(), logsAt: ms(ago(8000)), phases: [{ name: "code-review", start: ago(8900), end: ago(8000), outcome: "done", handoffs: [{ step: "review", to: "reviewer", start: ago(8900), end: ago(8001), handback: "Approved.", verdict: "approve", verdictAt: ago(8000) }] }] });
			const old = w.addRun({ name: "ended", implementer: "codex", created: ago(9000), updated: ago(8000), status: "done", worktree: false, host: await w.deadHost(), logsAt: ms(ago(8000)), phases: [{ name: "code-review", start: ago(8900), end: ago(8000), outcome: "done", handoffs: [{ step: "review", to: "reviewer", start: ago(8900), end: ago(8001), handback: "Approved.", verdict: "approve", verdictAt: ago(8000) }] }] });
			const missing = path.join(w.runDir(old), "mount-codex.log");
			rmSync(missing);
			const l = await w.list();
			setup(l.runs.length === 3 && l.by.ended.state === "done", "the fabricated runs are not listed as meant");
			const d = await w.show("alpha");
			for (const k of ["schemaVersion", "run", "agents", "phases", "history"]) ok(k in d, `show --json has no ${k}`);
			eq(d.run, l.runs.find((r) => r.id === run.id), "run, compared with this run's entry in list --json (a name used twice means the newest run)");
			eq(d.agents.map((a) => [a.agent, a.role]), [["claude", "implementer"], ["codex", "reviewer"]], "agents");
			eq(d.phases.map((p) => p.name), ["plan-execution", "plan-execution", "plan-writing", "spec-refining"], "phases, newest first");
			eq([d.phases[0].endedAt, d.phases[0].outcome, d.phases[1].outcome, d.phases[2].outcome], [null, null, "escalated", "done"], "endedAt and outcome of the current phase, outcome of the two before it");
			const desc = (xs, what) => { for (let i = 1; i < xs.length; i++) ok(ms(xs[i - 1]) >= ms(xs[i]), `${what} are not newest first`); };
			for (const p of d.phases) desc(p.turns.map((t) => t.startedAt), `turns of ${p.name}`);
			desc(d.history.map((h) => h.at), "history items");
			const e = await w.show(old.id);
			eq(e.run, l.by.ended, "run of an ended run, by id");
			eq(e.agents.map((a) => [a.agent, a.role]), [["codex", "implementer"], ["claude", "reviewer"]], "agents of a run where codex implements");
			eq(e.agents[0].sessionLog, null, "sessionLog when the file is missing");
			eq(e.agents[0].lastOutputAt, null, "lastOutputAt when the file is missing");
			const log = d.agents[0].sessionLog;
			ok(typeof log === "string" && path.isAbsolute(log) && existsSync(log), `sessionLog is ${show(log)}`);
			ok(Math.abs(ms(d.agents[0].lastOutputAt) - statSync(log).mtimeMs) < 1000, `lastOutputAt is ${show(d.agents[0].lastOutputAt)}, the file was modified at ${iso(statSync(log).mtimeMs)}`);
			const pretty = await w.cli(["auto-run", "show", run.id, "--json", "--pretty"]);
			eq(parseOk(pretty, "show --json --pretty"), d, "show --json --pretty");
			ok(pretty.out.trimEnd().includes("\n\t"), "show --json --pretty is not indented with tabs");
		},
	},
	{
		id: "agents-alive", cls: "wrong-fact",
		async run(w) {
			const start = [{ at: ago(200), type: "host_started", pid: 3 }];
			const bound = [...start, { at: ago(198), type: "pair_bound", collabId: "c" }];
			const spec = (events, extra = {}) => ({ ...executing(195), created: ago(201), events, ...extra });
			w.addRun({ name: "healthy", ...spec(bound) });
			w.addRun({ name: "restarted", ...spec([...bound, { at: ago(100), type: "agent_exited", agent: "claude" }, { at: ago(99.8), type: "host_exited", exit: "agent_exited" }, { at: ago(90), type: "restart", resume: true, workflowWas: "running", reason: "pair lost" }, { at: ago(89.9), type: "host_started", pid: 4 }, { at: ago(89), type: "pair_bound", collabId: "c" }, { at: ago(88.9), type: "restart_resumed" }]) });
			// The host has just seen one agent exit and is still taking the other one down.
			const at = ago(0.05);
			w.addRun({ name: "leaving", ...spec([...bound, { at, type: "agent_exited", agent: "codex" }]) });
			w.addRun({ name: "mounting", created: ago(1), workflow: null, collab: null, events: [{ at: ago(0.9), type: "host_started", pid: 3 }] });
			// Restarted, and the new pair is not bound yet: the earlier exit is the latest thing known of claude.
			const exit = ago(50);
			w.addRun({ name: "crashed", ...spec([...bound, { at: exit, type: "agent_exited", agent: "claude" }, { at: ago(49.8), type: "host_exited", exit: "agent_exited" }], { host: await w.deadHost(), logsAt: ms(exit) }) });
			setupStates(await w.list(), { healthy: ["running"], restarted: ["running"], leaving: ["running"], mounting: ["starting"], crashed: ["pair_lost"] });
			const a = async (n) => Object.fromEntries((await w.show(n)).agents.map((x) => [x.agent, x]));
			const both = (x) => [x.claude.alive, x.codex.alive];
			const h = await a("healthy");
			eq([...both(h), h.claude.exitedAt], [true, true, null], "alive of claude and codex and exitedAt in a healthy run");
			const r = await a("restarted");
			eq([...both(r), r.claude.exitedAt], [true, true, null], "alive and exitedAt after a restart bound a new pair");
			const l = await a("leaving");
			eq([...both(l), l.claude.exitedAt], [true, false, null], "alive when codex has exited and the host still runs");
			eqTime(l.codex.exitedAt, at, "exitedAt of codex");
			eq(both(await a("mounting")), [false, false], "alive before the first pair_bound");
			const c = await a("crashed");
			eq([...both(c), c.codex.exitedAt], [false, false, null], "alive when the host is gone");
			eqTime(c.claude.exitedAt, exit, "exitedAt of claude");
		},
	},
	{
		id: "agents-last-messages", cls: "wrong-fact",
		async run(w) {
			const run = w.addRun({ name: "alpha", created: ago(300), updated: ago(3), phases: [{ name: "code-review", start: ago(250), handoffs: [{ step: "fix", to: "implementer", start: ago(250), end: ago(3), handback: "HANDBACK block", verdict: null }] }] });
			const long = `Report: ${"\u6f22\u5b57".repeat(500)}`;
			const at = [ago(40), ago(30), ago(20)];
			const s = w.claude(run, [[ago(240), { text: "one" }], [ago(200), { text: "two" }], [at[0], { text: "three" }], [at[1], { text: long }], [ago(25), { tool: "Bash", input: { command: "ls" } }], [at[2], { text: "five" }], ...Array.from({ length: 12 }, (_, i) => [ago(19 - i), { tool: "Read", input: { file_path: `/f${i}` } }])]);
			w.claudeSub(run, s.sid, [[ago(4), { text: "SUBAGENT says" }]]);
			w.codex(run, [[ago(240), { tool: "shell", input: { command: ["ls"] } }]]);
			setupStates(await w.list(), { alpha: ["running"] });
			const [c, x] = (await w.show("alpha")).agents;
			eq(c.lastMessages.map((m) => m.text.slice(0, 40)), ["five", long.slice(0, 40), "three"], "lastMessages of claude, newest first");
			c.lastMessages.forEach((m, i) => eqTime(m.at, at[2 - i], `at of message ${i + 1}`));
			const cut = c.lastMessages[1].text;
			ok(cut.length <= 610 && cut.startsWith(long.slice(0, 550)), `a message of ${long.length} characters is given with ${cut.length}, to be cut to 600`);
			eq(x.lastMessages, [], "lastMessages of an agent that only made tool calls");
		},
	},
	{
		id: "turn-summary", cls: "wrong-fact",
		async run(w) {
			const { run, T } = fullRun(w, "alpha");
			fullTranscripts(w, run, T);
			setupStates(await w.list(), { alpha: ["running", "plan-execution"] });
			const items = allItems(await w.show("alpha"));
			const at = (m) => { const t = items.find((i) => i.agent !== "ai-whisper" && ms(i.startedAt) === ms(T(m))); ok(t, `no turn starts at ${T(m)}`); return t.summary; };
			eq(at(289.9), "Task 9 is approved.", "summary of the open turn, whose newest entry is a tool call");
			ok(at(479.8)?.startsWith("The last word of the turn."), `summary is ${show(at(479.8))}; the turn's agent last said "The last word of the turn." before handing back`);
			eq(at(569.8), null, "summary of a turn with tool calls and a handback only");
			ok(at(589.9)?.startsWith(LONG.slice(0, 250)) && at(589.9).length <= 310, `summary of a ${LONG.length}-character message has ${at(589.9)?.length} characters, to be cut to 300`);
			eq(at(597), "Two findings so far.", "summary of the reviewer's first turn");
			for (const i of items.filter((x) => x.agent === "ai-whisper")) eq([i.role, i.round, i.summary], [null, null, null], "role, round and summary of an ai-whisper item");
		},
	},
	{
		id: "timeline-complete", cls: "wrong-fact",
		async run(w) {
			const { run, T } = fullRun(w, "alpha");
			const { c, x } = fullTranscripts(w, run, T);
			w.claudeSub(run, c.sid, [[T(278), { text: "SUBTEXT of a claude helper" }], [T(12), { text: "SUBTEXT again" }]]);
			w.codex(run, [[T(594), { text: "SUBTEXT of a codex helper" }], [T(486), { text: "SUBTEXT more" }]], { created: T(595), meta: { source: { subagent: { thread_spawn: { parent_thread_id: x.sid, depth: 1 } } }, thread_source: "subagent", parent_thread_id: x.sid } });
			setupStates(await w.list(), { alpha: ["running", "plan-execution"] });
			const doc = await w.show("alpha");
			const items = await readAll(w, "alpha", doc);
			const log = await w.log("alpha");
			setup(log.length > 45 && !log.some((e) => e.text.includes("SUBTEXT")), `auto-run log shows ${log.length} entries, not what was fabricated`);
			eq(items.reduce((s, i) => s + i.entryCount, 0), log.length, "sum of entryCount, compared with the entries auto-run log shows");
			const d = multiDiff(log.map(logKey), items.flatMap((i) => i.entries.map(key)));
			ok(d.onlyA.length + d.onlyB.length === 0, `entries of log missing from the turns: ${show(d.onlyA)}; entries of the turns that log does not have: ${show(d.onlyB)}`);
			for (const i of items) eq(i.entries.length, i.entryCount, `entries of the ${i.agent} item at ${i.startedAt}, compared with its entryCount`);
			eq(new Set(items.map((i) => i.id)).size, items.length, "distinct ids");
			const times = items.flatMap((i) => i.entries.map((e) => ms(e.at)));
			ok(times.every((t, i) => i === 0 || times[i - 1] >= t), "phases, turns and entries read in order are not newest first");
		},
	},
	{
		id: "phase-and-turn-bounds", cls: "wrong-fact",
		async run(w) {
			const { run, T, phases } = fullRun(w, "alpha");
			fullTranscripts(w, run, T);
			// A lost pair: the handoff failed without a handback; then one that nobody resolved before its phase run ended.
			const beta = w.addRun({ name: "beta", created: T(400), updated: T(100), outbox: [["workflow.resumed", T(250)], ["workflow.resumed", T(100)]], phases: [
				{ name: "plan-writing", start: T(390), end: T(260), outcome: "escalated", reason: "claude stopped answering", handoffs: [{ step: "implement", to: "implementer", start: T(390), end: T(260), status: "failed" }] },
				{ name: "plan-writing", start: T(249), end: T(110), outcome: "superseded", handoffs: [{ step: "implement", to: "implementer", start: T(249), status: "accepted" }] },
				{ name: "plan-writing", start: T(99), handoffs: [{ step: "implement", to: "implementer", start: T(99) }] }] });
			w.claude(beta, [[T(395), { text: "Ready." }], [T(255), { text: "Between two attempts." }], [T(105), { text: "Between again." }], [T(50), { text: "Going." }]]);
			setupStates(await w.list(), { alpha: ["running", "plan-execution"], beta: ["running", "plan-writing"] });
			const a = await w.show("alpha");
			const b = await w.show("beta");
			const turns = (p) => p.turns.filter((t) => t.agent !== "ai-whisper").map((t) => [t.agent, t.role, t.round, ms(t.startedAt), t.endedAt === null ? null : ms(t.endedAt)]);
			const want = [...phases].reverse().map((p) => [...p.handoffs].reverse().map((h) => [h.to === "implementer" ? "claude" : "codex", h.to, h.round, ms(h.start), h.end ? ms(h.end) : null]));
			a.phases.forEach((p, i) => eq(turns(p), want[i], `turns of ${p.name} (agent, role, round, start, end)`));
			eq(b.phases.map((p) => turns(p).map((t) => t[4])), [[null], [ms(T(110))], [ms(T(260))]], "end of an open turn, of one left unresolved when its phase run ended, and of one that failed");
			const items = await readAll(w, "alpha", a);
			const own = (re, what) => { const i = items.filter((x) => x.entries.some((e) => re.test(e.text))); ok(i.length > 0, `no item holds ${what}`); return i; };
			for (const [re, what] of [[/^verdict: /, "the verdicts"], [/^phase .* started$/, "the phase starts"]]) ok(own(re, what).every((i) => i.agent === "ai-whisper"), `${what}, written at the instant a handoff is created, are counted in an agent's turn`);
			for (const i of items.filter((x) => x.agent === "ai-whisper")) {
				ok(i.entries.length > 0, "an ai-whisper item is empty");
				eq([ms(i.startedAt), ms(i.endedAt)], [ms(i.entries.at(-1).at), ms(i.entries[0].at)], `start and end of the ai-whisper item in ${i.phase}, compared with its entries`);
			}
			const phaseOf = (re) => a.phases.findIndex((p) => p.turns.some((t) => items.find((x) => x.id === t.id).entries.some((e) => re.test(e.text))));
			eq([phaseOf(/^host started/), phaseOf(/^phase spec-refining ended/), phaseOf(/^phase plan-writing started/), phaseOf(/Resumed with: "Use 64 MB/)], [3, 3, 2, 1], "phase (0 = newest) that holds the host start, the end of spec-refining, the start of plan-writing, and the resume between the two plan executions");
			for (const p of a.phases) for (let i = 1; i < p.turns.length; i++) ok(p.turns[i].agent !== "ai-whisper" || p.turns[i - 1].agent !== "ai-whisper", `two ai-whisper items side by side in ${p.name}`);
		},
	},
	{
		id: "turn-id-stable", cls: "contract",
		async run(w) {
			const run = w.addRun({ name: "alpha", ...executing(60) });
			const s = w.claude(run, [[ago(58), { text: "Starting." }], [ago(30), { tool: "Bash", input: { command: "ls" } }]]);
			setupStates(await w.list(), { alpha: ["running"] });
			const seen = new Map();
			const step = async (what) => {
				const items = allItems(await w.show("alpha"));
				eq(new Set(items.map((i) => i.id)).size, items.length, `distinct ids ${what}`);
				for (const i of items) {
					const k = `${i.agent}@${ms(i.startedAt)}`;
					if (seen.has(k)) eq(i.id, seen.get(k), `id of the ${i.agent} item that starts at ${i.startedAt}, ${what}`);
					seen.set(k, i.id);
				}
				return items;
			};
			const first = await step("at first");
			const mine = first.find((i) => i.agent === "claude");
			ok(mine, "no turn of claude");
			w.append(s.file, [claudeLine(run, s.sid, ago(9), { text: "More." })]);
			await step("after another entry");
			const db = (sql, ...a) => w.db((d) => d.prepare(sql).run(...a));
			db("UPDATE relay_handoff SET status='handed_back', resolved_at=?, last_activity_at=?, handback_text='Done.' WHERE handoff_id=?", ago(8), ago(8), run.handoffs[0]);
			w.append(s.file, [claudeLine(run, s.sid, ago(7), { text: "Waiting now." })]);
			const mid = await step("after the handback");
			setup(mid.some((i) => i.agent === "ai-whisper"), "no gap after the handback");
			w.append(s.file, [claudeLine(run, s.sid, ago(6), { text: "Still waiting." })]);
			const at = ago(5);
			db("UPDATE relay_handoff SET evaluator_verdict='execution-pass', evaluator_evaluated_at=? WHERE handoff_id=?", at, run.handoffs[0]);
			db("UPDATE workflow_phases SET ended_at=?, outcome='done' WHERE workflow_id=?", at, run.wf);
			w.addPhase(run, { name: "code-review", start: ago(4.9), handoffs: [{ step: "review", to: "reviewer", start: ago(4.9) }] });
			const end = await step("after the next phase began");
			ok(end.some((i) => i.agent === "codex"), "the new turn is not shown");
			const p = await w.page("alpha", mine.id, 500);
			eq(p.entries.length, end.find((i) => i.id === mine.id)?.entryCount, "entries behind the id given at first");
			ok(p.entries.some((e) => e.text === "More."), "the id given at first no longer leads to its turn");
		},
	},
	{
		id: "cursor-validity", cls: "robustness",
		async run(w) {
			const texts = (n) => Array.from({ length: 10 }, (_, i) => [ago(50 - 3 * i), { text: `${n} ${i}` }]);
			const a = w.addRun({ name: "alpha", ...executing(60) });
			const b = w.addRun({ name: "beta", ...executing(60) });
			const s = w.claude(a, texts("alpha"));
			w.claude(b, texts("beta"));
			setupStates(await w.list(), { alpha: ["running"], beta: ["running"] });
			const turn = async (n) => { const t = (await w.show(n)).phases[0].turns.find((x) => x.agent === "claude"); ok(t, `no turn of claude in ${n}`); return t; };
			const ta = await turn("alpha");
			const whole = (await w.page("alpha", ta.id, 500)).entries;
			ok(whole.length >= 11, `the turn has ${whole.length} entries`);
			const first = await w.show("alpha", ["--turn", ta.id, "--limit", "4"]);
			eq(first.entries, whole.slice(0, 4), "first page of 4");
			ok(typeof first.nextCursor === "string", `nextCursor is ${show(first.nextCursor)}`);
			// The agent goes on writing while a person reads.
			w.append(s.file, [1, 2, 3].map((i) => claudeLine(a, s.sid, ago(3 - i * 0.5), { text: `newer ${i}` })));
			const rest = (await w.page("alpha", ta.id, 4, ["--before", first.nextCursor])).entries;
			eq(rest.map(key), whole.slice(4).map(key), "older entries, followed from a cursor given before three newer entries arrived");
			const tb = await turn("beta");
			const other = await w.show("beta", ["--turn", tb.id, "--limit", "4"]);
			const r = await w.cli(["auto-run", "show", "alpha", "--turn", ta.id, "--before", other.nextCursor, "--json"]);
			ok(r.code === 1 && r.out === "" && r.err.trim() !== "", `a cursor of another run was accepted: exit ${r.code}, ${r.out.length} bytes on stdout`);
		},
	},
	{
		id: "paging-ties", cls: "wrong-fact",
		async run(w) {
			// Claude writes a message and its parallel tool calls in one record, so they share a timestamp, and identical calls repeat.
			const run = w.addRun({ name: "alpha", ...executing(60) });
			const same = { tool: "Read", input: { file_path: "/a/b.ts" } };
			w.claude(run, Array.from({ length: 8 }, (_, i) => [ago(50 - i), [{ text: `Step ${i}` }, same, same, same, { tool: "Grep", input: { pattern: "x" } }, same, same]]));
			setupStates(await w.list(), { alpha: ["running"] });
			const t = (await w.show("alpha")).phases[0].turns.find((x) => x.agent === "claude");
			ok(t, "no turn of claude");
			const log = (await w.log("alpha")).filter((e) => e.actor === "claude").length;
			setup(log === 56, `auto-run log shows ${log} entries of claude instead of 56`);
			const big = await w.page("alpha", t.id, 500);
			eq(big.entries.length, t.entryCount, "entries on one page, compared with entryCount");
			eq(big.entries.filter((e) => e.actor === "claude").length, 56, "entries of claude");
			const small = await w.page("alpha", t.id, 3);
			eq(small.entries, big.entries, "entries read three at a time, compared with one page");
			eq(small.pages.length, Math.ceil(t.entryCount / 3), "pages of 3");
			const exact = await w.page("alpha", t.id, t.entryCount);
			eq(exact.pages.length, 1, "pages when the limit equals entryCount (nextCursor is null when no older entry remains)");
			const plain = await w.show("alpha", ["--turn", t.id]);
			eq([plain.turnId, plain.entries.length, typeof plain.nextCursor], [t.id, 50, "string"], "turnId, entries and cursor without --limit");
		},
	},
	{
		id: "show-busy", cls: "robustness",
		async run(w) {
			const { run, T } = fullRun(w, "alpha");
			fullTranscripts(w, run, T);
			setupStates(await w.list(), { alpha: ["running", "plan-execution"] });
			const turn = (await w.show("alpha")).phases[0].turns[0].id;
			const release = w.lockDb();
			let doc, one;
			try {
				w.assertBusy();
				[doc, one] = await Promise.all([w.cli(["auto-run", "show", "alpha", "--json"], { timeout: 90_000 }), w.cli(["auto-run", "show", "alpha", "--turn", turn, "--json"], { timeout: 90_000 })]);
			} finally { release(); }
			const d = parseOk(doc, "show --json with a busy database");
			eq(d.phases, [], "phases with a busy database");
			eq(d.run.phase, null, "run.phase with a busy database");
			ok(!one.timedOut && one.code === 1 && one.out === "", `show --turn with a busy database: exit ${one.code}, ${one.out.length} bytes on stdout`);
			ok(/busy/i.test(one.err), `the message does not say that the database is busy: ${show(one.err)}`);
		},
	},
	{
		id: "copies-per-file", cls: "robustness",
		async run(w) {
			const run = w.addRun({ name: "alpha", ...executing(90) });
			const one = w.claude(run, [[ago(85), { text: "First session." }], [ago(70), { text: "First session ends." }]]);
			const two = w.claude(run, [[ago(65), { text: "Second session." }]]);
			const cx = w.codex(run, [[ago(88), { text: "Codex ready." }]]);
			const early = await w.log("alpha"); // keeps copies of all three in the run folder
			setup(early.filter((e) => /session|ready/.test(e.text)).length === 4, "auto-run log does not show both sessions");
			setup(readdirSync(path.join(w.runDir(run), "transcripts")).length === 3, "auto-run log kept no copies");
			// Claude Code cleaned up the first session; the other files have moved on since they were copied.
			rmSync(one.file);
			w.append(two.file, [claudeLine(run, two.sid, ago(4), { text: "Written after the copy." })]);
			w.append(cx.file, [codexLine(ago(3), { text: "Codex after the copy." })]);
			setupStates(await w.list(), { alpha: ["running"] });
			const doc = await w.show("alpha");
			const items = await readAll(w, "alpha", doc);
			const got = items.flatMap((i) => i.entries).filter((e) => e.kind === "message").map((e) => e.text).sort();
			eq(got, ["Codex after the copy.", "Codex ready.", "First session ends.", "First session.", "Second session.", "Written after the copy."].sort(), "messages in the turns when one original is gone and two are newer than their copies");
			eq(items.reduce((s, i) => s + i.entryCount, 0), items.reduce((s, i) => s + i.entries.length, 0), "sum of entryCount");
			eq(doc.agents[0].lastMessages.map((m) => m.text), ["Written after the copy.", "Second session.", "First session ends."], "lastMessages of claude");
		},
	},
	{
		id: "no-phase-run", cls: "robustness",
		async run(w) {
			w.addRun({ name: "failed", created: ago(90), workflow: null, collab: null, host: await w.deadHost(), logs: false, events: [{ at: ago(89.9), type: "host_started", pid: 5 }, { at: ago(89), type: "setup_failed", detail: "setup command exited 1: boom" }, { at: ago(88.9), type: "host_exited", exit: "setup_failed" }] });
			const fresh = w.addRun({ name: "fresh", created: ago(3), phases: [] });
			w.claude(fresh, [[ago(1), { text: "Mounted." }]]);
			setupStates(await w.list(), { failed: ["setup_failed"], fresh: ["running", null] });
			for (const n of ["failed", "fresh"]) {
				const d = await w.show(n);
				eq(d.phases.length, 1, `${n}: phase items of a run with no phase`);
				const p = d.phases[0];
				eq([p.name, p.startedAt, p.endedAt, p.outcome], [null, null, null, null], `${n}: name, startedAt, endedAt and outcome`);
				eq(p.turns.map((t) => t.agent), ["ai-whisper"], `${n}: its items`);
				const { entries } = await w.page(n, p.turns[0].id, 2);
				const log = await w.log(n);
				setup(log.length >= 3, `${n}: auto-run log shows only ${log.length} entries`);
				eq([p.turns[0].entryCount, entries.map(key).sort()], [log.length, log.map(logKey).sort()], `${n}: entryCount and entries, compared with auto-run log`);
			}
		},
	},
	{
		id: "history-halts", cls: "wrong-fact",
		async run(w) {
			const t0 = Date.now();
			const T = (m) => iso(t0 - Math.round(m * MIN));
			const R = "agent was denied 3 permission prompts in one turn (last: Bash rm -rf dist)";
			const ph = (start, end, outcome, reason) => ({ name: "plan-writing", start: T(start), ...(end ? { end: T(end), outcome, reason } : {}), handoffs: [{ step: "implement", to: "implementer", start: T(start), ...(outcome === "escalated" ? { end: T(end + (reason === R ? 0 : 0.5)), ...(reason === R ? { status: "failed" } : { handback: "Blocked.", verdict: "escalate", verdictAt: T(end) }) } : {}) }] });
			const run = w.addRun({ name: "alpha", created: T(600), status: "halted", haltReason: "evaluator gave up", updated: T(200), outbox: [["workflow.resumed", T(490)], ["workflow.paused", T(350)], ["workflow.resumed", T(340)], ["workflow.resumed", T(390)], ["workflow.resumed", T(290)]].sort((a, b) => a[1].localeCompare(b[1])),
				phases: [ph(590, 500, "escalated", BLOCKED), ph(489, 400, "escalated", BLOCKED), ph(389, 300, "escalated", R), ph(289)] });
			const st = (at, reason, phaseRunId, off = 0.03) => ({ at: T(at - off), type: "workflow_status", status: "halted", haltReason: reason, statusAt: T(at), phaseRunId });
			const up = (at) => ({ at: T(at - 0.03), type: "workflow_status", status: "running", haltReason: null, statusAt: T(at), phaseRunId: null });
			const pr = run.phaseRuns;
			w.events(run, [
				st(500, BLOCKED, pr[0]), { at: T(489.99), type: "judgement_resume", haltReason: BLOCKED, reason: "first reason", message: "first message" }, up(490),
				// The same question again: a second halt with the same words.
				st(400, BLOCKED, pr[1]), { at: T(389.99), type: "judgement_resume", haltReason: BLOCKED, reason: "second reason", message: "second message" }, up(390),
				{ at: T(350.1), type: "limit_wait", agent: "claude", resetAt: t0 - 341 * MIN }, { at: T(339.9), type: "limit_resumed", agent: "claude" },
				...[310, 309, 308].map((m) => ({ at: T(m), type: "permission_denied", tool: "Bash", subject: "rm -rf dist" })),
				// One halt, which the host also records twice in its own events.
				{ at: T(300.01), type: "permission_halt", reason: R, kind: "denials", eventIndex: 12, status: "pending" }, { at: T(299.99), type: "permission_halt", reason: R, kind: "denials", eventIndex: 12, status: "done" }, st(300, R, pr[2], 0.05),
				{ at: T(289.99), type: "operator_resume", message: "operator says" }, up(290),
				st(200, "evaluator gave up", null),
				{ at: T(190), type: "parked", reason: "needs the operator", outcome: "halted", condition: `halted|halted|${T(200)}|${run.record.host.pid}` },
			]);
			setupStates(await w.list(), { alpha: ["parked", "plan-writing"] });
			const log = (await w.log("alpha")).filter((e) => e.actor === "ai-whisper" && e.text.startsWith("halted: "));
			setup(log.length === 5, `auto-run log shows ${log.length} halt lines instead of 5 (4 halts, one of them also as a permission halt)`);
			const h = (await w.show("alpha")).history;
			const want = [
				["parked", 190, { reason: "needs the operator" }], ["halt", 200, { reason: "evaluator gave up" }], ["operator_resume", 289.99, { message: "operator says" }], ["halt", 300, { reason: R }],
				["limit_resumed", 339.9, {}], ["limit_wait", 350.1, {}], ["judgement_resume", 389.99, { reason: "second reason", message: "second message", number: 2 }], ["halt", 400, { reason: BLOCKED }],
				["judgement_resume", 489.99, { reason: "first reason", message: "first message", number: 1 }], ["halt", 500, { reason: BLOCKED }],
			];
			eq(h.map((x) => x.kind), want.map((x) => x[0]), "kinds of history, newest first");
			want.forEach(([kind, at, extra], i) => {
				eqTime(h[i].at, T(at), `at of ${kind} ${i + 1}`);
				for (const [k, v] of Object.entries(extra)) eq(h[i][k], v, `${k} of ${kind} ${i + 1}`);
				if (/resume$|parked/.test(kind)) ok(h[i].origin === null, `origin of ${kind} recorded before the change is ${show(h[i].origin)}`);
			});
		},
	},
	{
		id: "history-restart", cls: "wrong-fact",
		async run(w) {
			const t0 = Date.now();
			const T = (m) => iso(t0 - Math.round(m * MIN));
			const exec = (start, end, reason, extra = {}) => ({ name: "plan-execution", start: T(start), ...(end ? { end: T(end), outcome: "escalated", reason } : {}), handoffs: [{ step: "execute", to: "implementer", start: T(start), ...(end ? { end: T(end), status: "failed" } : {}), ...extra }] });
			// Halted once for real, lost its pair during a limit wait, was restarted, and halted for real again.
			const a = w.addRun({ name: "alpha", created: T(600), updated: T(95), phases: [exec(590, 300, BLOCKED), exec(289, 188.9, "pair lost"), exec(188, 100, "tests cannot run"), exec(94)], outbox: [["workflow.resumed", T(290)], ["workflow.resumed", T(188.8)], ["workflow.resumed", T(95)]] });
			w.events(a, [
				{ at: T(299.97), type: "workflow_status", status: "halted", haltReason: BLOCKED, statusAt: T(300), phaseRunId: a.phaseRuns[0] }, { at: T(289.99), type: "judgement_resume", haltReason: BLOCKED, reason: "r", message: "m" }, { at: T(289.9), type: "workflow_status", status: "running", haltReason: null, statusAt: T(290), phaseRunId: null },
				{ at: T(210), type: "limit_wait", agent: "claude" }, { at: T(200), type: "agent_exited", agent: "claude" }, { at: T(199.8), type: "host_exited", exit: "agent_exited" },
				{ at: T(190), type: "limit_wait_abandoned" }, { at: T(190), type: "restart", resume: true, workflowWas: "running", reason: "pair lost" }, { at: T(189.9), type: "host_started", pid: 9 }, { at: T(189), type: "pair_bound" }, { at: T(188.7), type: "restart_resumed", workflowId: a.wf },
				{ at: T(99.97), type: "workflow_status", status: "halted", haltReason: "tests cannot run", statusAt: T(100), phaseRunId: a.phaseRuns[2] }, { at: T(94.99), type: "operator_resume", message: "install it" }, { at: T(94.9), type: "workflow_status", status: "running", haltReason: null, statusAt: T(95), phaseRunId: null },
			]);
			// Halted, then its host died; the restart brings back a pair and leaves the halt as it is.
			const b = w.addRun({ name: "beta", created: T(600), status: "halted", haltReason: BLOCKED, updated: T(150), phases: [exec(590, 150, BLOCKED)] });
			w.events(b, [
				{ at: T(149.97), type: "workflow_status", status: "halted", haltReason: BLOCKED, statusAt: T(150), phaseRunId: b.phaseRuns[0] }, { at: T(120), type: "agent_exited", agent: "codex" }, { at: T(119.8), type: "host_exited", exit: "agent_exited" },
				{ at: T(100), type: "restart", resume: false, workflowWas: "halted", reason: "pair lost" }, { at: T(99.9), type: "host_started", pid: 9 }, { at: T(99), type: "pair_bound" },
			]);
			setupStates(await w.list(), { alpha: ["running", "plan-execution"], beta: ["halted", "plan-execution"] });
			setup((await w.log("alpha")).some((e) => e.text === "halted: pair lost"), "auto-run log does not show the restart's own halt");
			const pick = (h) => h.map((x) => `${Math.round((t0 - ms(x.at)) / 6000) / 10} ${x.kind}${x.kind === "halt" ? `: ${x.reason}` : ""}`);
			// The abandoned wait and the restart share a timestamp, so their order is not compared.
			const norm = (l) => l.map((x) => x).sort((p, q) => parseFloat(p) - parseFloat(q) || p.localeCompare(q));
			eq(norm(pick((await w.show("alpha")).history)), norm(["95 operator_resume", "100 halt: tests cannot run", "190 limit_wait_abandoned", "190 restart", "210 limit_wait", `290 judgement_resume`, `300 halt: ${BLOCKED}`]), "history of a restarted run (minutes ago, kind)");
			eq(pick((await w.show("beta")).history), ["100 restart", `150 halt: ${BLOCKED}`], "history of a halted run whose pair was replaced");
		},
	},
];
