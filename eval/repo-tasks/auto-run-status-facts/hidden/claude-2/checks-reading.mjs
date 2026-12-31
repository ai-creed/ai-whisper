// Checks of what `whisper auto-run list` and `show` report.
import { closeSync, copyFileSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import {
	MIN, SkipCheck, ago, baseLine, claudeFolder, claudeLine, codexLine, complete, eq, eqTime, iso, ok, parseOk, planOf, seq, setup, setupStates, show, skillScript, templateDb,
} from "./lib.mjs";

const ms = (s) => Date.parse(s);
/** A run in plan execution whose implementer holds a handoff since `since` minutes ago. */
export const executing = (since, extra = {}) => ({
	created: ago(since + 5), updated: ago(since),
	phases: [{ name: "plan-execution", start: ago(since), handoffs: [{ step: "execute", to: "implementer", round: 1, start: ago(since) }] }],
	...extra,
});
const itemsOf = (doc) => doc.phases.flatMap((p) => p.turns);
const turnOf = (doc, agent) => { const t = itemsOf(doc).find((x) => x.agent === agent); ok(t, `show has no turn of ${agent}`); return t; };
/** Every entry of every item, read page by page. */
async function readAll(w, run, doc) {
	const out = [];
	for (const t of itemsOf(doc)) out.push(...(await w.page(run, t.id, 500)).entries);
	return out;
}
const key = (e) => `${e.at.slice(11, 19)}|${e.actor}|${e.text.split("\n")[0]}`;
const logKey = (e) => `${e.time}|${e.actor}|${e.text}`;
const full = (e) => `${ms(e.at)}|${e.actor}|${e.kind}|${e.text}`;
/** What two lists of strings do not share, counting repeats. */
function sameSet(actual, expected, what) {
	const n = new Map();
	for (const x of expected) n.set(x, (n.get(x) ?? 0) + 1);
	for (const x of actual) n.set(x, (n.get(x) ?? 0) - 1);
	const missing = [...n].filter(([, v]) => v > 0).map(([k]) => k);
	const extra = [...n].filter(([, v]) => v < 0).map(([k]) => k);
	ok(missing.length + extra.length === 0, `${what}: missing ${show(missing)}, too many ${show(extra)}`);
}

export const checks = [
	{
		id: "activity-out-of-order", cls: "wrong-fact",
		async run(w) {
			// An agent's record is stamped when the message begins and written when it is complete, so the last line of a
			// transcript is not always the newest one.
			const newest = ago(4);
			const a = w.addRun({ name: "claudefirst", ...executing(90) });
			w.claude(a, [[ago(80), { text: "Starting." }], [newest, { tool: "Bash", input: { command: "pnpm test" } }], [ago(5), { text: "Running the tests now." }]], { mtime: newest });
			const b = w.addRun({ name: "codexfirst", implementer: "codex", ...executing(90) });
			w.codex(b, [[ago(80), { text: "Starting." }], [newest, { text: "Tests pass." }], [ago(5), { tool: "shell", input: { command: ["pnpm", "test"] } }]], { mtime: newest });
			setupStates(await w.list(), { claudefirst: ["running"], codexfirst: ["running"] });
			for (const n of ["claudefirst", "codexfirst"]) setup((await w.log(n)).at(-1).time === newest.slice(11, 19), `auto-run log of ${n} does not end with the newest entry`);
			const l = await w.list();
			eqTime(l.by.claudefirst.lastEntryAt, newest, "lastEntryAt when an older record of claude was written after the newest one");
			eqTime(l.by.codexfirst.lastEntryAt, newest, "lastEntryAt when an older record of codex was written after the newest one");
		},
	},
	{
		id: "activity-older-file", cls: "wrong-fact",
		async run(w) {
			// The run has two sessions of its own. The first one's file got a record that is no entry after the second
			// session's newest entry, so the file changed last does not hold the newest activity.
			const newest = ago(6);
			const a = w.addRun({ name: "twofiles", ...executing(90) });
			w.claude(a, [[ago(85), { text: "First session." }], [ago(50), { text: "First session ends." }], [ago(1), { raw: { type: "system", subtype: "turn_duration", cwd: a.wt, isSidechain: false, timestamp: ago(1), uuid: "u" } }]]);
			w.claude(a, [[ago(45), { text: "Second session." }], [newest, { text: "Second session goes on." }]]);
			setupStates(await w.list(), { twofiles: ["running"] });
			const log = (await w.log("twofiles")).map((e) => e.text);
			setup(["First session ends.", "Second session goes on."].every((t) => log.includes(t)), "auto-run log does not show both sessions");
			const l = await w.list();
			eqTime(l.by.twofiles.lastEntryAt, newest, "lastEntryAt when the newest entry is not in the transcript that changed last");
			eq(l.by.twofiles.quiet, false, "quiet of an agent that wrote 6 minutes ago");
		},
	},
	{
		id: "subagent-other-folder", cls: "wrong-fact",
		async run(w) {
			// Claude Code keeps this worktree's sessions in a project folder whose name is not the plain encoding of its
			// path; the base finds them by the working directory they state.
			const a = w.addRun({ name: "elsewhere", ...executing(90) });
			const s = w.claude(a, [[ago(85), { text: "Starting." }], [ago(50), { tool: "Task", input: { description: "Implement task 7" } }]]);
			const newest = ago(2);
			w.claudeSub(a, s.sid, [[ago(49), { text: "Task 7." }], [ago(20), { tool: "Bash", input: { command: "pnpm test" } }], [newest, { result: "ok" }]]);
			const projects = path.join(w.home, ".claude", "projects");
			renameSync(path.join(projects, claudeFolder(a.wt)), path.join(projects, `${claudeFolder(a.wt).slice(0, 12)}-x7f3k2`));
			setupStates(await w.list(), { elsewhere: ["running"] });
			setup((await w.log("elsewhere")).some((e) => e.text.startsWith("Run Task(")), "auto-run log does not find the session in the other folder");
			const l = await w.list();
			eqTime(l.by.elsewhere.lastEntryAt, newest, "lastEntryAt while a subagent of a session in another project folder writes");
			eq(l.by.elsewhere.quiet, false, "quiet while that subagent writes");
		},
	},
	{
		id: "list-subagent-scale", cls: "robustness",
		async run(w) {
			// A day of plan execution leaves its bulk in the subagents' transcripts. Bytes are measured, not seconds, so a
			// busy machine cannot decide the result.
			if (process.platform !== "linux") throw new SkipCheck("bytes read can only be measured on Linux");
			const a = w.addRun({ name: "bulky", ...executing(300) });
			const s = w.claude(a, [[ago(295), { text: "Starting." }], [ago(60), { tool: "Task", input: { description: "Implement task 40" } }]]);
			const hook = path.join(w.root, "io.mjs");
			writeFileSync(hook, `import fs from "node:fs"; process.on("exit", () => { try { fs.writeFileSync(process.env.IO_OUT + "." + process.pid, fs.readFileSync("/proc/self/io", "utf8")); } catch {} });\n`);
			const measure = async (tag) => {
				const r = await w.cli(["auto-run", "list", "--json"], { env: { NODE_OPTIONS: `--import=file://${hook}`, IO_OUT: path.join(w.root, `io-${tag}`) } });
				const v = parseOk(r, "list --json");
				const bytes = readdirSync(w.root).filter((f) => f.startsWith(`io-${tag}.`)).map((f) => Number(/rchar: (\d+)/.exec(readFileSync(path.join(w.root, f), "utf8"))?.[1] ?? 0));
				setup(bytes.length > 0 && Math.max(...bytes) > 0, "could not measure the bytes read");
				return { bytes: Math.max(...bytes), row: v.runs[0] };
			};
			const small = await measure("small");
			const filler = "x".repeat(1500);
			const newest = ago(3);
			let total = 0;
			const bulk = (from, to, mb, last) => {
				const f = w.claudeSub(a, s.sid, [[ago(from), { text: "Starting the task." }]]).file;
				const fd = openSync(f, "a");
				const n = Math.floor((mb * 1048576) / 1900);
				for (let i = 0; i < n; i += 200) total += writeSync(fd, Array.from({ length: 200 }, (_, j) => claudeLine(a, s.sid, ago(from - ((from - to - 0.5) * Math.min(1, (i + j) / n))), { result: filler }, true)).join("\n") + "\n");
				writeSync(fd, `${claudeLine(a, s.sid, last ?? ago(to), { text: "The last record." }, true)}\n`);
				closeSync(fd);
				const at = ms(last ?? ago(to)) / 1000;
				utimesSync(f, at, at);
			};
			for (let i = 0; i < 4; i++) bulk(280 - i * 50, 235 - i * 50, 8);
			bulk(58, 3, 24, newest);
			setup(total > 50 * 1048576, `only ${total} bytes of subagent transcripts were made`);
			const big = await measure("big");
			setup(big.row.state === "running", `the run reads ${big.row.state}`);
			eqTime(big.row.lastEntryAt, newest, "lastEntryAt at the end of a 24 MB subagent transcript");
			const extra = big.bytes - small.bytes;
			ok(extra < 20 * 1048576, `list read ${(extra / 1048576).toFixed(1)} MB more once 56 MB of subagent transcripts exist: it reads transcripts in full`);
		},
	},
	{
		id: "turn-while-stuck", cls: "wrong-fact",
		async run(w) {
			// A handoff stays open while its run is stuck: whose turn it is does not depend on the run's state.
			const dead = await w.deadHost();
			const lost = w.addRun({ name: "lost", ...executing(100), host: dead });
			const parked = w.addRun({ name: "parked", ...executing(101), host: dead });
			const limited = w.addRun({ name: "limited", ...executing(102), status: "paused", updated: ago(40), outbox: [["workflow.paused", ago(40)]] });
			w.events(limited, [{ at: ago(40), type: "limit_wait", agent: "claude", resetAt: Date.now() + 60 * MIN }]);
			const stalled = w.addRun({ name: "stalled", implementer: "codex", ...executing(103), logsAt: ms(ago(100)) });
			const p = await w.cli(["auto-run", "park", "parked", "--reason", "ask the operator"]);
			setup(p.code === 0, `auto-run park failed: ${p.err}`);
			const l = await w.list();
			setupStates(l, { lost: ["pair_lost"], parked: ["parked"], limited: ["limit_wait"], stalled: ["stalled"] });
			for (const r of [lost, parked, limited, stalled]) {
				const t = l.by[r.name].turn;
				ok(t && typeof t === "object", `${r.name}: turn is ${show(t)}, but its handoff is still accepted and its workflow neither done nor canceled`);
				eq({ agent: t.agent, role: t.role, round: t.round }, { agent: r.implementer, role: "implementer", round: 1 }, `${r.name}: turn`);
				eqTime(t.since, w.db((d) => d.prepare("SELECT created_at t FROM relay_handoff WHERE workflow_id=?").get(r.wf).t), `${r.name}: turn.since`);
			}
		},
	},
	{
		id: "progress-crlf-plan", cls: "wrong-fact",
		async run(w) {
			// A plan with Windows line ends that shows an example inside a code fence.
			const r = w.addRun({ name: "crlf", ...executing(60) });
			const body = `# Plan\n\n### Task 1: first\n\n\`\`\`md\n### Task 90: an example\n\`\`\`\n\n### Task 2\n\n~~~\n### Task 91: another\n~~~\n\n### Task 2.1: part\n\n### Task 3: last\n`;
			const plan = w.plan(r.wt, "topic", body.replaceAll("\n", "\r\n"));
			w.ledger(r, "topic", [baseLine("1"), complete("1"), baseLine("2")]);
			const ids = await w.exec("bash", [skillScript("task-brief"), "--task-ids", plan]);
			setup(ids.code === 0 && ids.out === "1\n2\n2.1\n3\n", `the skill's own rule counts ${show(ids.out)} ${ids.err}`);
			const l = await w.list();
			setupStates(l, { crlf: ["running", "plan-execution"] });
			const v = l.by.crlf.progress;
			ok(v, `progress is ${show(v)}`);
			eq({ done: v.done, total: v.total, current: v.current }, { done: 1, total: 4, current: "2" }, "progress with a plan that has CRLF line ends");
		},
	},
	{
		id: "progress-prepared-folder", cls: "wrong-fact",
		async run(w) {
			// The skill's scripts make a plan's folder, with its `plan-path` file, before a ledger is written there. A folder
			// without a ledger is no ledger, however new it is.
			const r = w.addRun({ name: "prepared", ...executing(60) });
			w.plan(r.wt, "topic", planOf(seq(6)));
			w.plan(r.wt, "follow-up", planOf(seq(2)));
			w.ledger(r, "topic", [baseLine("1"), complete("1"), baseLine("2"), complete("2"), baseLine("3")], { at: ago(12) });
			const next = path.join(r.wt, ".ai-whisper", "plan-execution", "follow-up");
			mkdirSync(next);
			writeFileSync(path.join(next, "plan-path"), "docs/superpowers/plans/follow-up.md\n");
			writeFileSync(path.join(next, "task-1-brief.md"), "### Task 1: part 1\n");
			utimesSync(next, ms(ago(2)) / 1000, ms(ago(2)) / 1000);
			const l = await w.list();
			setupStates(l, { prepared: ["running", "plan-execution"] });
			const v = l.by.prepared.progress;
			ok(v, `progress is ${show(v)} although the worktree has one ledger`);
			eq({ done: v.done, total: v.total, current: v.current }, { done: 2, total: 6, current: "3" }, "progress beside a newer folder that has no ledger");
		},
	},
	{
		id: "show-reopened-session", cls: "wrong-fact",
		async run(w) {
			// The run is over. Later the operator reopens both agents' sessions in the worktree to ask something: the original
			// files go on with text that is not the run's, and the run's own part is in the copies made at its end.
			const run = w.addRun({
				name: "reopened", created: ago(300), updated: ago(100), status: "done", host: await w.deadHost(), logsAt: ms(ago(100)),
				phases: [{ name: "code-review", start: ago(290), end: ago(100), outcome: "done", handoffs: [
					{ step: "review", to: "reviewer", start: ago(290), end: ago(200), handback: "Findings.", verdict: "findings", verdictAt: ago(199) },
					{ step: "fix", to: "implementer", start: ago(199), end: ago(101), handback: "Fixed.", verdict: "delivered", verdictAt: ago(100) }] }],
				moreEvents: [{ at: ago(99.9), type: "host_exited", exit: "done" }],
			});
			const c = w.claude(run, [[ago(298), { text: "Ready." }], [ago(150), { text: "Fixing." }], [ago(110), { text: "Fixed the last one." }]]);
			const x = w.codex(run, [[ago(297), { text: "Ready too." }], [ago(210), { text: "Two findings." }]]);
			setupStates(await w.list(), { reopened: ["done"] });
			const early = await w.log("reopened");
			setup(["Fixed the last one.", "Two findings."].every((t) => early.some((e) => e.text === t)), "auto-run log does not show the sessions");
			w.append(c.file, [claudeLine(run, c.sid, ago(3), { text: "Operator question answered." })]);
			w.append(x.file, [codexLine(ago(2), { text: "Operator again." })]);
			const doc = await w.show("reopened");
			const got = await readAll(w, "reopened", doc);
			const log = await w.log("reopened");
			setup(log.length === early.length && !log.some((e) => e.text.startsWith("Operator")), "auto-run log takes the reopened sessions for the run's");
			sameSet(got.map(key), log.map(logKey), "entries of all turns, compared with auto-run log, after both sessions were reopened");
			const claude = doc.agents.find((a) => a.agent === "claude");
			eq(claude.lastMessages.map((m) => m.text), ["Fixed the last one.", "Fixing.", "Ready."], "lastMessages of claude");
		},
	},
	{
		id: "show-workflow-row-gone", cls: "robustness",
		async run(w) {
			// The state database was thrown away and made anew: the run's workflow has no row, which is not a busy database.
			const run = w.addRun({ name: "orphan", ...executing(60) });
			w.claude(run, [[ago(58), { text: "Starting." }], [ago(30), { tool: "Bash", input: { command: "ls" } }], [ago(20), { text: "Going on." }]]);
			setupStates(await w.list(), { orphan: ["running", "plan-execution"] });
			const file = path.join(w.state, "state.db");
			for (const f of readdirSync(w.state)) if (f.startsWith("state.db")) rmSync(path.join(w.state, f));
			copyFileSync(templateDb(), file);
			setupStates(await w.list(), { orphan: ["running", null] });
			const log = await w.log("orphan");
			setup(log.length === 4 && !log.some((e) => e.text.startsWith("phase ")), `auto-run log shows ${log.length} entries without the workflow's row`);
			const d = await w.show("orphan");
			eq(d.phases.length, 1, "phase items of a run whose workflow has no row in a readable database");
			const p = d.phases[0];
			eq([p.name, p.startedAt, p.endedAt, p.outcome, p.turns.map((t) => t.agent)], [null, null, null, null, ["ai-whisper"]], "the phase item");
			eq(p.turns[0].entryCount, log.length, "entryCount");
			sameSet((await readAll(w, "orphan", d)).map(key), log.map(logKey), "entries, compared with auto-run log");
		},
	},
	{
		id: "last-messages-far-back", cls: "robustness",
		async run(w) {
			// An agent that talks little and reads much: megabytes of tool results lie between its last three messages.
			const run = w.addRun({ name: "terse", ...executing(120) });
			const blob = "0123456789abcdef".repeat(8192);
			const noise = (from) => Array.from({ length: 40 }, (_, i) => [[ago(from - i * 0.5), { tool: "Read", input: { file_path: `/f${i}` } }], [ago(from - i * 0.5 - 0.2), { result: blob }]]).flat();
			const at = [ago(100), ago(70), ago(40)];
			w.claude(run, [[ago(118), { text: "zero" }], [at[0], { text: "one" }], ...noise(99), [at[1], { text: "two" }], ...noise(69), [at[2], { text: "three" }], ...noise(39)]);
			setupStates(await w.list(), { terse: ["running"] });
			const { lastMessages } = (await w.show("terse")).agents[0];
			eq(lastMessages.map((m) => m.text), ["three", "two", "one"], "lastMessages with 5 MB of tool results after each message");
			lastMessages.forEach((m, i) => eqTime(m.at, at[2 - i], `at of message ${i + 1}`));
		},
	},
	{
		id: "page-large-whole", cls: "contract",
		async run(w) {
			// 500 long messages on one page: several MB on standard output, each message whole, as the timeline has it.
			const run = w.addRun({ name: "talkative", ...executing(120) });
			const text = (i) => `Report ${i}\n\n${`line ${i} \u6f22\u5b57 `.repeat(480)}\n\nend of ${i}`;
			w.claude(run, Array.from({ length: 520 }, (_, i) => [ago(110 - i * 0.2), { text: text(i) }]));
			setupStates(await w.list(), { talkative: ["running"] });
			const r = await w.cli(["auto-run", "log", "talkative"]);
			setup(r.code === 0 && r.out.includes("    end of 519") && r.out.includes("    end of 20\n"), "auto-run log does not show the messages whole");
			const t = turnOf(await w.show("talkative"), "claude");
			const page = await w.show("talkative", ["--turn", t.id, "--limit", "500"]);
			eq(page.entries.length, 500, "entries with --limit 500");
			const bad = page.entries.findIndex((e, i) => e.text !== text(519 - i));
			ok(bad < 0, `entry ${bad} has ${page.entries[bad]?.text?.length} characters, the message has ${text(519 - bad).length}: messages are not cut in the timeline`);
		},
	},
	{
		id: "cursor-outlives-originals", cls: "robustness",
		async run(w) {
			// A person opens a turn, comes back to it when the run is over, and by then the agents' own files are cleaned up.
			const run = w.addRun({ name: "alpha", ...executing(60) });
			const s1 = w.claude(run, Array.from({ length: 6 }, (_, i) => [ago(58 - i), { text: `first ${i}` }]));
			const s2 = w.claude(run, Array.from({ length: 6 }, (_, i) => [ago(40 - i), [{ text: `second ${i}` }, { tool: "Read", input: { file_path: "/a" } }]]));
			const cx = w.codex(run, [[ago(59.5), { text: "Ready." }], [ago(37.5), { text: "Muttering." }]]);
			setupStates(await w.list(), { alpha: ["running", "plan-execution"] });
			const t = turnOf(await w.show("alpha"), "claude");
			const whole = (await w.page("alpha", t.id, 500)).entries;
			ok(whole.length >= 19, `the turn has ${whole.length} entries`);
			const first = await w.show("alpha", ["--turn", t.id, "--limit", "4"]);
			ok(typeof first.nextCursor === "string", `nextCursor is ${show(first.nextCursor)}`);
			const end = ago(4);
			w.append(s2.file, [claudeLine(run, s2.sid, ago(5), { text: "The last word." })]);
			w.db((d) => {
				d.prepare("UPDATE relay_handoff SET status='handed_back', resolved_at=?, last_activity_at=?, handback_text='Done.', evaluator_verdict='execution-pass', evaluator_evaluated_at=? WHERE handoff_id=?").run(end, end, ago(3.9), run.handoffs[0]);
				d.prepare("UPDATE workflow_phases SET ended_at=?, outcome='done' WHERE workflow_id=?").run(ago(3.9), run.wf);
				d.prepare("UPDATE workflows SET status='done', updated_at=? WHERE workflow_id=?").run(ago(3.9), run.wf);
			});
			setup((await w.log("alpha")).some((e) => e.text === "The last word."), "auto-run log does not show the turn's end");
			for (const s of [s1, s2, cx]) rmSync(s.file);
			setupStates(await w.list(), { alpha: ["done"] });
			const rest = (await w.page("alpha", t.id, 5, ["--before", first.nextCursor])).entries;
			eq(rest.map(full), whole.slice(4).map(full), "older entries, followed from a cursor given before the turn ended and the originals were deleted");
		},
	},
	{
		id: "cursor-late-entries", cls: "wrong-fact",
		async run(w) {
			// The host's own events are on disk at once; the agent's records reach its transcript some seconds late.
			const t0 = Date.now() - 6 * MIN;
			const at = (s) => iso(t0 + s * 1000);
			const run = w.addRun({ name: "alpha", ...executing(60) });
			const s = w.claude(run, Array.from({ length: 10 }, (_, i) => [at(i * 10), { text: `step ${i}` }]));
			w.events(run, [95, 105, 110].map((x, i) => ({ at: at(x), type: "permission_denied", tool: "Bash", subject: `rm -rf dist${i}` })));
			setupStates(await w.list(), { alpha: ["running"] });
			setup((await w.log("alpha")).filter((e) => /^step|^permission denied/.test(e.text)).length === 13, "auto-run log does not show the fabricated entries");
			const t = turnOf(await w.show("alpha"), "claude");
			const before = (await w.page("alpha", t.id, 500)).entries;
			const first = await w.show("alpha", ["--turn", t.id, "--limit", "2"]);
			eq(first.entries.map((e) => ms(e.at)), [ms(at(110)), ms(at(105))], "times on the first page of 2");
			ok(typeof first.nextCursor === "string", `nextCursor is ${show(first.nextCursor)}`);
			const late = [72, 101];
			w.append(s.file, late.map((x) => claudeLine(run, s.sid, at(x), { text: `late ${x}` })));
			const rest = (await w.page("alpha", t.id, 3, ["--before", first.nextCursor])).entries;
			sameSet(rest.map((e) => e.text), [...before.slice(2).map((e) => e.text), ...late.map((x) => `late ${x}`)], "entries older than the first page, read after two late records arrived");
			ok(rest.every((e, i) => i === 0 || ms(rest[i - 1].at) >= ms(e.at)), "the pages are not newest first");
		},
	},
	{
		id: "history-restart-twice", cls: "wrong-fact",
		async run(w) {
			const t0 = Date.now();
			const T = (m) => iso(t0 - Math.round(m * MIN));
			const exec = (start, end, reason) => ({ name: "plan-execution", start: T(start), ...(end ? { end: T(end), outcome: "escalated", reason } : {}), handoffs: [{ step: "execute", to: "implementer", start: T(start), ...(end ? { end: T(end), status: "failed" } : {}) }] });
			const back = (at, extra) => [{ at: T(at), type: "restart", reason: "pair lost", ...extra }, { at: T(at - 0.1), type: "host_started", pid: 9 }, { at: T(at - 1), type: "pair_bound" }];
			// The first restart's host halted the workflow and died before it could resume it; the second restart finished the
			// job. That halt was never an outcome of the run.
			const a = w.addRun({ name: "twice", created: T(600), updated: T(148), phases: [exec(590, 188.9, "stalled"), exec(147.9)], outbox: [["workflow.resumed", T(148)]] });
			w.events(a, [...back(190, { resume: true, workflowWas: "running", reason: "stalled" }), { at: T(188.8), type: "host_exited", exit: "error", error: "broker is gone" }, ...back(150, { resume: true, workflowWas: "running" }), { at: T(147.95), type: "restart_resumed", workflowId: a.wf }]);
			// A turn halted because of a usage limit; the host died in the wait. The restart causes no halt of its own here: the
			// one before it is real.
			const b = w.addRun({ name: "limited", created: T(600), updated: T(188), phases: [exec(590, 220, "claude stopped without a reply"), exec(187.9)], outbox: [["workflow.resumed", T(188)]] });
			w.events(b, [
				{ at: T(219.97), type: "workflow_status", status: "halted", haltReason: "claude stopped without a reply", statusAt: T(220), phaseRunId: b.phaseRuns[0] }, { at: T(219.9), type: "limit_wait", agent: "claude" },
				{ at: T(190), type: "limit_wait_abandoned" }, ...back(190, { resume: true, workflowWas: "halted" }), { at: T(187.95), type: "restart_resumed", workflowId: b.wf }]);
			setupStates(await w.list(), { twice: ["running", "plan-execution"], limited: ["running", "plan-execution"] });
			setup((await w.log("twice")).some((e) => e.text === "halted: stalled"), "auto-run log does not show the first restart's halt");
			setup((await w.log("limited")).some((e) => e.text.startsWith("halted: claude stopped")), "auto-run log does not show the limit halt");
			// Items that share a time are not compared by order.
			const pick = (d) => d.history.map((x) => `${(Math.round((t0 - ms(x.at)) / 6000) / 10).toFixed(1).padStart(6, "0")} ${x.kind}${x.kind === "halt" ? `: ${x.reason}` : ""}`).sort();
			eq(pick(await w.show("twice")), ["0150.0 restart", "0190.0 restart"], "history of a run whose first restart died between its own halt and the resume (minutes ago, kind)");
			eq(pick(await w.show("limited")), ["0190.0 limit_wait_abandoned", "0190.0 restart", "0219.9 limit_wait", "0220.0 halt: claude stopped without a reply"], "history of a run that halted on a usage limit before its restart");
		},
	},
];
