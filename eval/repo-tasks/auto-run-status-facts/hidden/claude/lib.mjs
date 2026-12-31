// Helpers for run-checks.mjs: isolated worlds, fabricated runs, transcripts and assertions.
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
	copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
	realpathSync, rmSync, utimesSync, writeFileSync, appendFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

/** The fixture is not what the check meant it to be: reported as ERROR, never as FAIL. */
export class SetupError extends Error {}
/** The build under test broke the rule: reported as FAIL. */
export class CheckFail extends Error {}
export class SkipCheck extends Error {}

export const fail = (msg) => { throw new CheckFail(msg); };
export const ok = (cond, msg) => { if (!cond) fail(msg); };
export const setup = (cond, msg) => { if (!cond) throw new SetupError(msg); };
export const show = (v) => { const s = JSON.stringify(v) ?? String(v); return s.length > 220 ? `${s.slice(0, 220)}…` : s; };
export const eq = (actual, expected, what) => {
	if (stable(actual) !== stable(expected)) fail(`${what}: expected ${show(expected)}, got ${show(actual)}`);
};
function stable(v) {
	return JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x)
		? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x) ?? "undefined";
}
/** Same instant, whatever the ISO spelling. */
export const eqTime = (actual, expected, what) => {
	if (typeof actual !== "string" || Date.parse(actual) !== Date.parse(expected)) {
		fail(`${what}: expected ${show(expected)}, got ${show(actual)}`);
	}
};
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
/** Minutes before `base` (default: now) as ISO. */
export const iso = (ms) => new Date(ms).toISOString();
export const ago = (minutes) => iso(Date.now() - Math.round(minutes * MIN));

export function startTimeOf(pid) {
	if (process.platform !== "linux") return "";
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		return stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[19] ?? "";
	} catch { return ""; }
}
export const alive = (pid) => {
	try { process.kill(pid, 0); } catch { return false; }
	if (process.platform !== "linux") return true;
	try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return false; }
};

/** The folder name Claude Code uses for a working directory (as in the base code's transcripts.ts). */
export const claudeFolder = (cwd) => cwd.replace(/[^A-Za-z0-9-]/g, "-");

let ctx = null;
export async function initSuite({ cli, gitDir }) {
	const real = realpathSync(cli);
	const Database = createRequire(real)("better-sqlite3");
	ctx = { cli, real, gitDir, Database, template: null, templateDir: null };
	const w = new World("template");
	// Any command that opens the broker runtime creates the database with the build's own schema.
	const r = await w.cli(["workflow", "stats"]);
	const file = path.join(w.state, "state.db");
	if (!existsSync(file)) throw new Error(`could not create a state database with this build: ${r.err || r.out}`);
	const db = new Database(file);
	db.pragma("wal_checkpoint(TRUNCATE)");
	db.close();
	ctx.template = file;
	ctx.templateDir = w;
}
export async function endSuite() { await ctx?.templateDir?.cleanup(); }
export const skillScript = (name) =>
	path.join(path.dirname(ctx.real), "..", "..", "skills", "ai-whisper-plan-execution", "scripts", name);

export class World {
	constructor(id) {
		this.id = id;
		this.root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "awsf-")));
		this.home = path.join(this.root, "h");
		this.state = path.join(this.root, "s");
		this.tmp = path.join(this.root, "t");
		this.repo = path.join(this.root, "repo");
		for (const d of [this.home, this.state, this.tmp, path.join(this.repo, ".worktrees")]) mkdirSync(d, { recursive: true });
		this.children = new Set();
		this.dbs = new Set();
		if (ctx.template) copyFileSync(ctx.template, path.join(this.state, "state.db"));
	}

	env(extra = {}) {
		const pathVar = [ctx.gitDir, path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(":");
		const env = {
			PATH: pathVar, HOME: this.home, TMPDIR: this.tmp, AI_WHISPER_STATE_ROOT: this.state, TZ: "UTC",
			LANG: "C.UTF-8", NO_COLOR: "1", SHELL: "/bin/sh", GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
		};
		for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete env[k]; else env[k] = v; }
		return env;
	}

	/** Runs a program to its end. A program that outlives the timeout is killed and `timedOut` is set. */
	exec(file, args, { env, cwd, timeout = 60_000 } = {}) {
		return new Promise((resolve, reject) => {
			const started = Date.now();
			const child = spawn(file, args, { cwd: cwd ?? this.repo, env: this.env(env), stdio: ["ignore", "pipe", "pipe"] });
			this.children.add(child);
			const out = [], err = [];
			let timedOut = false;
			child.stdout.on("data", (c) => out.push(c));
			child.stderr.on("data", (c) => err.push(c));
			const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeout);
			child.on("error", (e) => { clearTimeout(timer); reject(e); });
			child.on("close", (code, signal) => {
				clearTimeout(timer);
				this.children.delete(child);
				resolve({ code, signal, timedOut, ms: Date.now() - started, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8") });
			});
		});
	}
	cli(args, opts) { return this.exec(process.execPath, [ctx.cli, ...args], opts); }

	/** `whisper auto-run list --json …`, which must succeed. */
	async list(args = [], opts) {
		const r = await this.cli(["auto-run", "list", "--json", ...args], opts);
		const v = parseOk(r, `list --json ${args.join(" ")}`);
		ok(Array.isArray(v.runs), "list --json has no runs array");
		v.by = Object.fromEntries(v.runs.map((x) => [x.name, x]));
		return v;
	}
	async show(run, args = [], opts) {
		const r = await this.cli(["auto-run", "show", run, ...args, "--json"], opts);
		return parseOk(r, `show ${args.join(" ")}`);
	}
	/** Every entry of one turn, following nextCursor; returns the pages too. */
	async page(run, turnId, limit, first = []) {
		const pages = [];
		let cursor = null;
		for (let i = 0; i < 400; i++) {
			const args = ["--turn", turnId, ...(limit ? ["--limit", String(limit)] : []), ...(cursor === null ? first : ["--before", cursor])];
			const v = await this.show(run, args);
			ok(Array.isArray(v.entries), "show --turn has no entries array");
			pages.push(v);
			if (v.nextCursor === null) return { pages, entries: pages.flatMap((p) => p.entries) };
			ok(typeof v.nextCursor === "string", `nextCursor is ${show(v.nextCursor)}`);
			cursor = v.nextCursor;
		}
		fail("paging does not end: nextCursor never becomes null");
	}
	/** The entries of the timeline `whisper auto-run log` prints, oldest first. */
	async log(run) {
		const r = await this.cli(["auto-run", "log", run]);
		setup(r.code === 0, `auto-run log failed: ${r.err}`);
		return r.out.split("\n").map((l) => /^(\d\d:\d\d:\d\d) \[([^\]]+)\] (.*)$/.exec(l)).filter(Boolean)
			.map((m) => ({ time: m[1], actor: m[2].split(" → ")[0], text: m[3] }));
	}

	/** Starts a long-running CLI command; `done` resolves with its end. */
	start(args, env = {}) {
		const child = spawn(process.execPath, [ctx.cli, ...args], { cwd: this.repo, env: this.env(env), stdio: ["ignore", "pipe", "pipe"] });
		this.children.add(child);
		let out = "", err = "";
		child.stdout.on("data", (c) => (out += c));
		child.stderr.on("data", (c) => (err += c));
		const h = { child, pid: child.pid, startedMs: Date.now(), ended: null };
		h.done = new Promise((resolve) => child.on("close", (code, signal) => {
			this.children.delete(child);
			h.ended = { code, signal, out, err, atMs: Date.now() };
			resolve(h.ended);
		}));
		return h;
	}

	/** A live process standing in for a run host. */
	liveProc() {
		const child = spawn("sleep", ["900"], { stdio: "ignore" });
		this.children.add(child);
		return { pid: child.pid, startTime: startTimeOf(child.pid) };
	}
	host() { return (this._host ??= this.liveProc()); }
	/** A host record whose process is gone. */
	async deadHost() {
		const child = spawn("true", [], { stdio: "ignore" });
		const pid = child.pid;
		await new Promise((r) => child.on("close", r));
		return { pid, startTime: process.platform === "linux" ? "1" : "Thu Jan  1 00:00:01 1970" };
	}

	db(fn) {
		const db = new ctx.Database(path.join(this.state, "state.db"));
		try { db.pragma("busy_timeout = 5000"); return fn(db); } finally { db.close(); }
	}
	insert(rows) {
		this.db((db) => db.transaction(() => {
			for (const [table, row] of rows) {
				const k = Object.keys(row);
				db.prepare(`INSERT INTO ${table} (${k.join(",")}) VALUES (${k.map(() => "?").join(",")})`).run(...k.map((c) => row[c]));
			}
		})());
	}
	/** Holds the database so that every reader finds it busy; returns the release function. */
	lockDb() {
		const db = new ctx.Database(path.join(this.state, "state.db"));
		this.dbs.add(db);
		db.pragma("locking_mode = EXCLUSIVE");
		db.exec("BEGIN EXCLUSIVE");
		return () => { this.dbs.delete(db); try { db.exec("ROLLBACK"); } catch {} db.close(); };
	}
	assertBusy() {
		const db = new ctx.Database(path.join(this.state, "state.db"), { readonly: true });
		try { db.pragma("busy_timeout = 0"); db.prepare("SELECT count(*) FROM workflows").get(); }
		catch (e) { setup(/^SQLITE_(BUSY|LOCKED)/.test(e.code), `unexpected database error ${e.code}`); return; }
		finally { db.close(); }
		setup(false, "the held lock does not make the database busy for readers");
	}

	runDir(run) { return path.join(this.state, "auto-runs", run.id); }

	/** Writes a run: its record, events, database rows, worktree folder and terminal logs. */
	addRun(o) {
		const created = o.created ?? ago(600);
		const id = `ar_${created.replace(/\.\d+Z$/, "").replace(/[-:T]/g, "")}_${randomBytes(4).toString("hex")}`;
		const wt = path.join(this.repo, ".worktrees", o.name);
		const implementer = o.implementer ?? "claude";
		const reviewer = implementer === "claude" ? "codex" : "claude";
		const wf = o.workflow === null ? null : `wf_${randomBytes(8).toString("hex")}`;
		const collab = o.collab === null ? null : `collab_${randomBytes(6).toString("hex")}`;
		const run = { id, name: o.name, wt, implementer, reviewer, wf, collab, created, chains: [], handoffs: [], phaseRuns: [] };
		if (o.worktree !== false) mkdirSync(wt, { recursive: true });
		const dir = this.runDir(run);
		mkdirSync(dir, { recursive: true });
		run.record = {
			runId: id, name: o.name, repoRoot: this.repo, worktree: wt, branch: `feat/${o.name}`,
			baseCommit: "4584eb0a4584eb0a4584eb0a4584eb0a4584eb0a", workflowType: o.type ?? "spec-driven-development",
			specPath: "docs/superpowers/specs/topic-design.md", specSha256: createHash("sha256").update(id).digest("hex"),
			implementer, reviewer, maxJudgementResumes: 2, setupCommand: null, createdAt: created,
			host: o.host === undefined ? this.host() : o.host, collabId: collab, workflowId: wf,
		};
		writeFileSync(path.join(dir, "run.json"), `${JSON.stringify(run.record, null, 2)}\n`);
		const base = Date.parse(created);
		const events = o.events ?? [
			{ at: iso(base + 500), type: "host_started", pid: run.record.host?.pid ?? 1 },
			{ at: iso(base + 40_000), type: "pair_bound", collabId: collab },
			...(wf ? [{ at: iso(base + 45_000), type: "workflow_started", workflowId: wf }] : []),
			...(o.moreEvents ?? []),
		];
		this.events(run, events);
		if (o.logs !== false) for (const a of ["claude", "codex"]) this.mountLog(run, a, o.logsAt ?? Date.now());
		if (wf) {
			const rows = [];
			rows.push(["collab", { collab_id: collab, workspace_root: wt, display_name: o.name, status: o.collabStatus ?? "active", created_at: iso(base + 1000), updated_at: iso(base + 1000), orchestrator_enabled: 1, orchestrator_max_rounds: 5, workspace_id: createHash("sha256").update(wt).digest("hex").slice(0, 16) }]);
			const phases = o.phases ?? [];
			rows.push(["workflows", {
				workflow_id: wf, collab_id: collab, workflow_type: run.record.workflowType, name: null,
				spec_path: path.join(wt, run.record.specPath), role_bindings: JSON.stringify({ implementer, reviewer }),
				status: o.status ?? "running", current_phase_index: Math.max(0, phases.length ? PHASES.indexOf(phases.at(-1).name) : 0),
				halt_reason: o.haltReason ?? null, workflow_context: "{}", created_at: iso(base + 44_000),
				updated_at: o.updated ?? phases.at(-1)?.start ?? iso(base + 44_000),
			}]);
			const outbox = [["workflow.created", iso(base + 44_000)], ...(o.outbox ?? [])];
			for (const [name, at] of outbox) rows.push(["workflow_event_outbox", { collab_id: collab, event_name: name, payload_json: JSON.stringify({ workflowId: wf }), created_at: at }]);
			for (const p of phases) rows.push(...this.phaseRows(run, p));
			this.insert(rows);
		}
		return run;
	}
	phaseRows(run, p) {
		const rows = [];
		const phaseRun = `pr_${randomBytes(6).toString("hex")}`;
		const chain = `chain_${randomBytes(6).toString("hex")}`;
		run.phaseRuns.push(phaseRun);
		run.chains.push(chain);
		rows.push(["workflow_phases", { phase_run_id: phaseRun, workflow_id: run.wf, phase_index: PHASES.indexOf(p.name), phase_name: p.name, chain_id: chain, started_at: p.start, ended_at: p.end ?? null, outcome: p.outcome ?? null }]);
		const lastRound = p.handoffs?.at(-1)?.round ?? 1;
		rows.push(["relay_chains", {
			chain_id: chain, collab_id: run.collab, status: { done: "done", escalated: "escalated", superseded: "abandoned" }[p.outcome] ?? "active",
			current_round: lastRound, max_rounds: 5, terminal_handoff_id: null, terminal_reason: p.reason ?? null, created_at: p.start, updated_at: p.end ?? p.start,
		}]);
		for (const h of p.handoffs ?? []) rows.push(this.handoffRow(run, phaseRun, chain, h));
		return rows;
	}
	handoffRow(run, phaseRun, chain, h) {
		const target = h.to === "implementer" ? run.implementer : run.reviewer;
		const status = h.status ?? (h.handback !== undefined ? "handed_back" : "accepted");
		const id = `ho_${randomBytes(6).toString("hex")}`;
		run.handoffs.push(id);
		const request = h.request ?? `Carry out the ${h.step} step.\nHand back when it is complete.`;
		return ["relay_handoff", {
			handoff_id: id, collab_id: run.collab, sender_agent: target === "claude" ? "codex" : "claude", target_agent: target,
			request_text: request, status, created_at: h.start, accepted_at: status === "pending" || status === "deferred" ? null : iso(Date.parse(h.start) + 4000),
			deferred_at: status === "deferred" ? iso(Date.parse(h.start) + 4000) : null, resolved_at: h.end ?? null,
			last_activity_at: h.end ?? iso(Date.parse(h.start) + (status === "pending" ? 0 : 4000)), capture_status: h.handback !== undefined ? "ok" : null,
			chain_id: chain, round_number: h.round ?? 1, root_request_text: request, handback_text: h.handback ?? null,
			orchestrator_status: h.verdict ? "processed" : "idle", handoff_step: h.step, workflow_id: run.wf, phase_run_id: phaseRun,
			evaluator_verdict: h.verdict ?? null, evaluator_evaluated_at: h.verdictAt ?? null,
		}];
	}
	addPhase(run, p) { this.insert(this.phaseRows(run, p)); }
	addHandoff(run, h) { this.insert([this.handoffRow(run, run.phaseRuns.at(-1), run.chains.at(-1), h)]); }
	events(run, list) {
		appendFileSync(path.join(this.runDir(run), "events.jsonl"), list.map((e) => `${JSON.stringify(e)}\n`).join(""));
	}
	mountLog(run, agent, atMs = Date.now()) {
		const f = path.join(this.runDir(run), `mount-${agent}.log`);
		appendFileSync(f, "\u001b[2J\u001b[H\u001b[1m> \u001b[0m working\r\n");
		utimesSync(f, atMs / 1000, atMs / 1000);
		return f;
	}

	/** A Claude Code main session: `records` are [atIso, item | item[]] with item {text}|{tool,input}|{result}|{raw}. */
	claude(run, records, o = {}) {
		const sid = o.sid ?? randomUUID();
		const file = path.join(this.home, ".claude", "projects", claudeFolder(run.wt), `${sid}.jsonl`);
		return this.writeSession(file, claudeLines(run, sid, records, { head: o.head ?? true, created: o.created, side: false }), records, o, sid);
	}
	/** Its subagent: `<project>/<session id>/subagents/agent-<id>.jsonl`, the layout the base code skips. */
	claudeSub(run, sid, records, o = {}) {
		const file = path.join(this.home, ".claude", "projects", claudeFolder(run.wt), sid, "subagents", `agent-${randomBytes(4).toString("hex")}.jsonl`);
		return this.writeSession(file, claudeLines(run, sid, records, { head: false, side: true }), records, o, sid);
	}
	codex(run, records, o = {}) {
		const sid = o.sid ?? randomUUID();
		const created = o.created ?? records[0]?.[0] ?? ago(1);
		const d = created.slice(0, 10).split("-");
		const file = path.join(this.home, ".codex", "sessions", ...d, `rollout-${created.slice(0, 19).replace(/:/g, "-")}-${sid}.jsonl`);
		return this.writeSession(file, codexLines(run, sid, records, { created, meta: o.meta }), records, o, sid);
	}
	writeSession(file, lines, records, o, sid) {
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, lines.map((l) => `${l}\n`).join("") + (o.tail ?? ""));
		const last = Date.parse(o.mtime ?? records.at(-1)?.[0] ?? ago(0));
		utimesSync(file, last / 1000, last / 1000);
		return { file, sid };
	}
	append(file, lines, atIso = ago(0)) {
		appendFileSync(file, lines.map((l) => `${l}\n`).join(""));
		utimesSync(file, Date.parse(atIso) / 1000, Date.parse(atIso) / 1000);
	}

	/** The plan-execution ledger of one plan in a run's worktree. */
	ledger(run, slug, lines, o = {}) {
		const dir = path.join(run.wt, ".ai-whisper", "plan-execution", slug);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(run.wt, ".ai-whisper", "plan-execution", ".gitignore"), "*\n");
		const first = o.first ?? `# Plan-execution ledger — plan: ${o.plan ?? `docs/superpowers/plans/${slug}.md`}`;
		writeFileSync(path.join(dir, "progress.md"), [first, "", "## Departures from the plan", "", "None so far.", "", "## Log", "", "Build base: 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b", "Baseline: pnpm test — green", ...lines, ""].join("\n"));
		const at = Date.parse(o.at ?? ago(5)) / 1000;
		utimesSync(path.join(dir, "progress.md"), at, at);
		utimesSync(dir, at, at);
		return dir;
	}
	plan(root, slug, body) {
		const f = path.join(root, "docs", "superpowers", "plans", `${slug}.md`);
		mkdirSync(path.dirname(f), { recursive: true });
		writeFileSync(f, body);
		return f;
	}

	/** Every file under a folder with its content hash and modification time. */
	snapshot(dir = this.root, skip = (p) => /state\.db-(wal|shm)$/.test(p)) {
		const out = {};
		const walk = (d) => {
			for (const e of readdirSync(d, { withFileTypes: true })) {
				const p = path.join(d, e.name);
				if (skip(p)) continue;
				if (e.isDirectory()) { out[`${p}/`] = "dir"; walk(p); }
				else if (e.isFile()) out[p] = `${createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16)} ${lstatSync(p).mtimeMs}`;
				else out[p] = "other";
			}
		};
		walk(dir);
		return out;
	}

	/** Processes carrying this world's state root in their environment (hosts, brokers and agents it launched). */
	strays() {
		if (process.platform !== "linux") return [];
		const mark = `AI_WHISPER_STATE_ROOT=${this.state}\0`;
		return readdirSync("/proc").filter((n) => /^\d+$/.test(n) && Number(n) !== process.pid).map(Number).filter((pid) => {
			try { return `${readFileSync(`/proc/${pid}/environ`, "latin1")}\0`.includes(mark); } catch { return false; }
		});
	}
	async cleanup() {
		for (const db of this.dbs) { try { db.close(); } catch {} }
		for (const c of this.children) { try { c.kill("SIGKILL"); } catch {} }
		for (let i = 0; i < 10; i++) {
			const pids = this.strays();
			if (pids.length === 0) break;
			for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} }
			await sleep(100);
		}
		for (let i = 0; i < 5; i++) {
			try { rmSync(this.root, { recursive: true, force: true }); return; } catch { await sleep(200); }
		}
	}
}

export const PHASES = ["spec-refining", "plan-writing", "plan-execution", "code-review"];

export function parseOk(r, what) {
	if (r.timedOut) fail(`${what} did not end within its time limit`);
	if (r.code !== 0) fail(`${what} exited ${r.code ?? r.signal}: ${(r.err || r.out).trim().split("\n")[0]}`);
	try { return JSON.parse(r.out); } catch { return fail(`${what} printed no JSON: ${show(r.out)}`); }
}
/** Waits for a probe to give a truthy value; undefined when it does not. */
export async function until(probe, timeoutMs = 20_000, pollMs = 150) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		const v = await probe();
		if (v) return v;
		if (Date.now() > end) return undefined;
		await sleep(pollMs);
	}
}
/** Confirms the fabricated runs read as the states the check means (existing fields only). */
export function setupStates(list, expected) {
	for (const [name, [state, phase]] of Object.entries(expected)) {
		const r = list.by[name];
		setup(r, `run ${name} is not listed`);
		setup(r.state === state, `run ${name} should read ${state}, reads ${r.state}`);
		if (phase !== undefined) setup(r.phase === phase, `run ${name} should be in ${phase}, is in ${r.phase}`);
	}
}

const items = (x) => (Array.isArray(x) ? x : [x]);
export function claudeLine(run, sid, at, x, side = false) {
	const base = { parentUuid: randomUUID(), isSidechain: side, userType: "external", cwd: run.wt, sessionId: sid, version: "2.1.80", gitBranch: `feat/${run.name}`, ...(side ? { agentId: "a1b2c3d4" } : {}) };
	const list = items(x);
	if (list[0].raw) return JSON.stringify(list[0].raw);
	if (list[0].result !== undefined) {
		return JSON.stringify({ ...base, type: "user", message: { role: "user", content: [{ tool_use_id: "toolu_01", type: "tool_result", content: list[0].result }] }, uuid: randomUUID(), timestamp: at });
	}
	const content = list.map((i) => i.text !== undefined ? { type: "text", text: i.text } : { type: "tool_use", id: `toolu_${randomBytes(6).toString("hex")}`, name: i.tool, input: i.input ?? {} });
	return JSON.stringify({ ...base, message: { model: "claude", id: `msg_${randomBytes(6).toString("hex")}`, type: "message", role: "assistant", content, stop_reason: null, usage: { input_tokens: 3, output_tokens: 20 } }, type: "assistant", uuid: randomUUID(), timestamp: at });
}
function claudeLines(run, sid, records, o) {
	const lines = [];
	const first = o.created ?? records[0]?.[0] ?? ago(1);
	if (o.head) lines.push(JSON.stringify({ parentUuid: null, isSidechain: false, userType: "external", cwd: run.wt, sessionId: sid, version: "2.1.80", type: "user", message: { role: "user", content: "whisper: a handoff is waiting" }, uuid: randomUUID(), timestamp: first }));
	for (const [at, x] of records) lines.push(claudeLine(run, sid, at, x, o.side));
	return lines;
}
export function codexLine(at, i) {
	if (i.raw) return JSON.stringify(i.raw);
	if (i.result !== undefined) return JSON.stringify({ timestamp: at, type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: i.result } });
	if (i.text !== undefined) return JSON.stringify({ timestamp: at, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: i.text }] } });
	return JSON.stringify({ timestamp: at, type: "response_item", payload: { type: "function_call", name: i.tool, arguments: JSON.stringify(i.input ?? {}), call_id: "c1" } });
}
function codexLines(run, sid, records, o) {
	const lines = [JSON.stringify({ timestamp: o.created, type: "session_meta", payload: { id: sid, timestamp: o.created, cwd: run.wt, originator: "codex_cli_rs", cli_version: "0.90.0", source: "cli", ...(o.meta ?? {}) } })];
	for (const [at, x] of records) for (const i of items(x)) lines.push(codexLine(at, i));
	return lines;
}
/** A plan with these task ids as `### Task <id>: …` headings. */
export const planOf = (ids) => `# Topic Plan\n\n**Goal:** Build it.\n\n**Spec:** \`docs/spec.md\`\n\n## Global Constraints\n\n- Keep it small.\n\n---\n\n${ids.map((i) => `### Task ${i}: part ${i}\n\n- [ ] Write the test\n- [ ] Make it pass\n`).join("\n")}`;
export const seq = (n, from = 1) => Array.from({ length: n }, (_, i) => String(i + from));
export const complete = (id) => `Task ${id}: complete (commits 1a2b3c4..5d6e7f8, review clean)`;
export const baseLine = (id) => `Task ${id}: base 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b`;
