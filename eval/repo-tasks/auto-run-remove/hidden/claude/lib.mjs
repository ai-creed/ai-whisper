// Helpers for the held-out checks of `whisper auto-run remove`. Node builtins only.
import { spawn, spawnSync } from "node:child_process";
import {
	appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
	readFileSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { SCHEMA, USER_VERSION } from "./schema.mjs";

// node:sqlite prints an ExperimentalWarning; keep the suite's output clean.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...rest) => {
	if (!/SQLite is an experimental/.test(String(w?.message ?? w))) emitWarning.call(process, w, ...rest);
};
const { DatabaseSync } = await import("node:sqlite");

/** The command under test did something wrong. */
export class Fail extends Error {}
/** The check could not build the situation it is about. */
export class SetupError extends Error {}

export const fail = (msg) => { throw new Fail(msg); };
export const expect = (cond, msg) => { if (!cond) fail(msg); };
export const setup = (cond, msg) => { if (!cond) throw new SetupError(msg); };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
export const shq = q;
const clip = (s) => JSON.stringify(s.trim().slice(0, 220));

const DEAD_PID = 99999999;
const HOUR = 3600_000;

export function findGit(gitDir) {
	const dirs = [...(gitDir ? [gitDir] : []), ...(process.env.PATH ?? "").split(path.delimiter)];
	for (const dir of dirs) {
		const file = path.join(dir, "git");
		if (dir && existsSync(file)) return file;
	}
	return null;
}

function processStartTime(pid) {
	if (process.platform === "linux") {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		return stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[19];
	}
	return spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
}

export function lockFiles(root) {
	const found = [];
	const walk = (dir) => {
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const p = path.join(dir, e.name);
			if (e.isDirectory()) { if (e.name !== "objects") walk(p); }
			else if (e.name.endsWith(".lock")) found.push(p);
		}
	};
	walk(root);
	return found.sort();
}

export class Ctx {
	constructor(opts) {
		this.opts = opts;
		this.root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "whisper-rm-check-")));
		for (const d of ["home", "state", "tmp", "elsewhere", "bin"]) mkdirSync(path.join(this.root, d));
		this.home = path.join(this.root, "home");
		this.state = path.join(this.root, "state");
		this.elsewhere = path.join(this.root, "elsewhere"); // the default cwd: outside every repository
		this.bin = path.join(this.root, "bin"); // empty until shim() is called
		this.children = [];
		this.runs = 0;
		this.env = {
			PATH: [...(opts.gitDir ? [opts.gitDir] : []), process.env.PATH ?? ""].join(path.delimiter),
			HOME: this.home,
			TMPDIR: path.join(this.root, "tmp"),
			AI_WHISPER_STATE_ROOT: this.state,
			AI_WHISPER_NO_UPDATE_CHECK: "1",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_TERMINAL_PROMPT: "0",
			LC_ALL: "C",
			LANG: "C",
		};
		writeFileSync(path.join(this.home, ".gitconfig"), [
			"[user]", "\tname = Check", "\temail = check@example.invalid",
			"[init]", "\tdefaultBranch = main", "[commit]", "\tgpgsign = false",
			"[gc]", "\tauto = 0", "[maintenance]", "\tauto = false",
			"[protocol \"file\"]", "\tallow = always", "[advice]", "\tdetachedHead = false", "",
		].join("\n"));
	}

	/** Runs git for the setup and the observations; a failure is a setup error. */
	git(cwd, ...args) {
		const r = this.tryGit(cwd, ...args);
		if (r.code !== 0) throw new SetupError(`git ${args.join(" ")} failed: ${clip(r.stderr)}`);
		return r.stdout.trim();
	}

	tryGit(cwd, ...args) {
		const r = spawnSync(this.opts.git, args, { cwd, env: this.env, encoding: "utf8" });
		return { code: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? String(r.error) };
	}

	/** The commit a full ref is at, or null. */
	ref(repo, ref) {
		const r = this.tryGit(repo, "rev-parse", "--verify", "--quiet", ref);
		return r.code === 0 ? r.stdout.trim() : null;
	}

	commit(cwd, file, message = `change ${file}`) {
		mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
		appendFileSync(path.join(cwd, file), `${message}\n`);
		this.git(cwd, "add", "--", file);
		this.git(cwd, "commit", "-q", "-m", message);
		return this.git(cwd, "rev-parse", "HEAD");
	}

	makeRepo(name = "project") {
		const repo = path.join(this.root, name);
		mkdirSync(repo);
		this.git(repo, "init", "-q");
		writeFileSync(path.join(repo, ".gitignore"), ".worktrees/\nnode_modules/\n.env.local\n");
		writeFileSync(path.join(repo, "README.md"), "project\n");
		this.git(repo, "add", ".");
		this.git(repo, "commit", "-q", "-m", "first");
		this.commit(repo, "src/app.txt", "second");
		return repo;
	}

	db(fn) {
		const file = path.join(this.state, "state.db");
		const fresh = !existsSync(file);
		const db = new DatabaseSync(file);
		try {
			if (fresh) {
				db.exec("BEGIN");
				for (const sql of SCHEMA) db.exec(sql);
				db.exec(`PRAGMA user_version = ${USER_VERSION}`);
				db.exec("COMMIT");
			}
			return fn(db);
		} finally { db.close(); }
	}

	/** A live process that can stand for a run's host. */
	liveHost() {
		const child = spawn("sleep", ["600"], { stdio: "ignore" });
		child.on("error", () => {});
		setup(child.pid, "could not start a process to act as the host");
		this.children.push(child);
		return { pid: child.pid, startTime: processStartTime(child.pid) };
	}

	/**
	 * Fabricates a run as `auto-run start` and a host leave it: worktree and branch in git, the run
	 * folder, and the workflow's rows in the state database. The branch carries two commits that are
	 * not in the default branch (as after a squash merge), and the worktree holds git-ignored files.
	 */
	addRun(repo, name, over = {}) {
		const n = ++this.runs;
		const ageMs = over.ageMs ?? 2 * HOUR - n * 60_000; // a later run is newer
		const createdAt = new Date(Date.now() - ageMs);
		const stamp = createdAt.toISOString().replace(/\.\d+Z$/, "").replace(/[-:T]/g, "");
		const id = `ar_${stamp}_${(0xd3379500 + n).toString(16)}`;
		const branch = over.branch ?? `factory/f-${name}`;
		const worktree = path.join(repo, ".worktrees", name);
		const baseCommit = this.git(repo, "rev-parse", "HEAD");
		let head = null;
		if (over.git !== false) {
			this.git(repo, "worktree", "add", "-q", "-b", branch, worktree, "HEAD");
			this.commit(worktree, `docs/${name}.md`, `docs(spec): ${name}`);
			head = this.commit(worktree, "src/feature.txt", `feat: ${name}`);
			mkdirSync(path.join(worktree, "node_modules", "dep"), { recursive: true });
			writeFileSync(path.join(worktree, "node_modules", "dep", "index.js"), "1\n");
			writeFileSync(path.join(worktree, ".env.local"), "A=1\n");
			setup(this.git(worktree, "status", "--porcelain") === "", "the new worktree is not clean");
		}
		const status = over.workflow === undefined ? "done" : over.workflow; // null: no workflow
		const updatedAt = over.updatedAt ?? new Date(Date.now() - 60_000).toISOString();
		const workflowId = status === null ? null : `wf_check_${n}`;
		const collabId = `collab_check_${n}`;
		const host = over.host ?? { pid: DEAD_PID, startTime: "12345" };
		const record = {
			runId: id, name, repoRoot: repo, worktree, branch, baseCommit,
			specPath: `docs/${name}.md`, specSha256: "0".repeat(64), implementer: "claude", reviewer: "codex",
			maxJudgementResumes: 2, setupCommand: null, createdAt: createdAt.toISOString(),
			host, collabId, workflowId, workflowType: "quick-task",
		};
		const dir = path.join(this.state, "auto-runs", id);
		mkdirSync(path.join(dir, "transcripts"), { recursive: true });
		writeFileSync(path.join(dir, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
		const events = [
			{ at: createdAt.toISOString(), type: "host_started", pid: host.pid },
			{ at: createdAt.toISOString(), type: "pair_bound" },
			...(workflowId ? [{ at: createdAt.toISOString(), type: "workflow_started", workflowId }] : []),
			...(over.events?.({ updatedAt, host }) ?? []),
		];
		writeFileSync(path.join(dir, "events.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
		writeFileSync(path.join(dir, "timeline.md"), "# timeline\n");
		writeFileSync(path.join(dir, "transcripts", "claude.txt"), "transcript\n");
		if (!over.noLogs) for (const a of ["claude", "codex"]) writeFileSync(path.join(dir, `mount-${a}.log`), "log\n");
		if (workflowId) {
			this.db((db) => {
				const at = createdAt.toISOString();
				db.prepare("INSERT INTO workflows (workflow_id, collab_id, workflow_type, name, spec_path, role_bindings, status, current_phase_index, halt_reason, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
					.run(workflowId, collabId, "quick-task", name, record.specPath, "{}", status, 1, status === "halted" ? "escalated" : null, at, updatedAt);
				db.prepare("INSERT INTO workflow_phases (phase_run_id, workflow_id, phase_index, phase_name, chain_id, started_at, ended_at, outcome) VALUES (?,?,?,?,?,?,?,?)")
					.run(`pr_${n}`, workflowId, 1, "implement", `chain_${n}`, at, status === "done" ? updatedAt : null, status === "done" ? "done" : null);
				db.prepare("INSERT INTO relay_chains (chain_id, collab_id, status, current_round, max_rounds, created_at, updated_at) VALUES (?,?,?,?,?,?,?)")
					.run(`chain_${n}`, collabId, "done", 2, 5, at, updatedAt);
			});
		}
		const run = { id, name, repo, branch, worktree, head, dir, record, admin: null, ctx: this };
		if (head) {
			run.admin = realpathSync(this.git(worktree, "rev-parse", "--absolute-git-dir"));
			run.common = realpathSync(path.resolve(repo, this.git(repo, "rev-parse", "--git-common-dir")));
		}
		return run;
	}

	/** Runs the CLI under test. */
	spawnCli(args, { cwd = this.elsewhere, env = {}, timeoutMs = 45_000 } = {}) {
		const child = spawn(process.execPath, [this.opts.cli, ...args], {
			cwd, env: { ...this.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true,
		});
		this.children.push(child);
		const out = { stdout: "", stderr: "" };
		child.stdout.setEncoding("utf8").on("data", (d) => (out.stdout += d));
		child.stderr.setEncoding("utf8").on("data", (d) => (out.stderr += d));
		child.result = new Promise((resolve) => {
			let timedOut = false;
			const timer = setTimeout(() => { timedOut = true; this.killGroup(child); }, timeoutMs);
			child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, signal: null, stdout: "", stderr: String(e), timedOut }); });
			child.on("exit", (code, signal) => {
				child.exited = true;
				// A stray grandchild may keep the pipes open; do not wait for it for long.
				const grace = setTimeout(() => finish(), 1500);
				const finish = () => { clearTimeout(timer); clearTimeout(grace); resolve({ code, signal, ...out, timedOut }); };
				child.on("close", finish);
			});
		});
		return child;
	}

	async cli(args, opts) {
		const r = await this.spawnCli(args, opts).result;
		if (r.timedOut) fail(`whisper ${args.join(" ")} did not finish in time`);
		return r;
	}

	remove(run, extra = [], opts = {}) {
		const { head = run.head, by = run.name, ...rest } = opts;
		return this.cli(["auto-run", "remove", by, "--expect-head", head, ...extra], rest);
	}

	async list() {
		const r = await this.cli(["auto-run", "list", "--json"]);
		setup(r.code === 0, `whisper auto-run list failed: ${clip(r.stderr)}`);
		return JSON.parse(r.stdout).runs;
	}

	/** The setup is only valid when whisper itself reads the fabricated runs as intended. */
	async verifyStates(expected) {
		const runs = await this.list();
		for (const [run, state] of expected) {
			const seen = runs.find((r) => r.id === run.id)?.state;
			setup(seen === state, `fabricated run ${run.name} reads as ${seen}, not ${state}`);
		}
	}

	/** One repository with one removable run. */
	async doneRun(name = "piirax-36", over = {}) {
		const repo = this.makeRepo();
		const run = this.addRun(repo, name, over);
		await this.verifyStates([[run, over.expectState ?? "done"]]);
		return run;
	}

	/**
	 * Puts a transparent `git` first on the PATH that the CLI gets. Before it hands over to the real
	 * git (by exec, so the process id stays the same) it runs the shell fragment registered with
	 * hook() for the subcommand. Keys: the subcommand, `update-ref-stdin`, `worktree-<action>` and
	 * `version`. Global options before the subcommand are skipped, extra calls do no harm.
	 */
	shim() {
		const file = path.join(this.bin, "git");
		writeFileSync(file, `#!/bin/sh
D=${q(this.bin)}; REAL=${q(this.opts.git)}
SUB=; SUB2=; SKIP=0; FROM_STDIN=0
for a in "$@"; do
	if [ "$SKIP" = 1 ]; then SKIP=0; continue; fi
	if [ -z "$SUB" ]; then
		case "$a" in
			-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source) SKIP=1;;
			--version|-v) SUB=version;;
			-*) ;;
			*) SUB="$a";;
		esac
	else
		case "$a" in --stdin) FROM_STDIN=1;; -*) ;; *) [ -z "$SUB2" ] && SUB2="$a";; esac
	fi
done
K="$SUB"
[ "$SUB" = worktree ] && K="worktree-$SUB2"
[ "$SUB" = update-ref ] && [ "$FROM_STDIN" = 1 ] && K=update-ref-stdin
echo "$K" >> "$D/calls"
if [ -f "$D/pre-$K" ]; then . "$D/pre-$K"; fi
exec "$REAL" "$@"
`);
		chmodSync(file, 0o755);
		this.shimEnv = { PATH: `${this.bin}${path.delimiter}${this.env.PATH}` };
		const r = spawnSync(file, ["-C", this.root, "--version"], { env: this.env, encoding: "utf8" });
		setup(r.status === 0 && /git version/.test(r.stdout), `the git wrapper does not work: ${r.stderr}`);
		return this.shimEnv;
	}

	hook(keys, fragment) {
		for (const key of [keys].flat()) writeFileSync(path.join(this.bin, `pre-${key}`), `${fragment}\n`);
	}
	unhook(...keys) { for (const key of keys) rmSync(path.join(this.bin, `pre-${key}`), { force: true }); }
	mark(name) { return existsSync(path.join(this.bin, name)); }
	readMark(name) { return this.mark(name) ? readFileSync(path.join(this.bin, name), "utf8").trim() : ""; }

	killGroup(child) {
		// The group first (strays of an exited CLI); the pid itself only while it is surely still ours.
		try { process.kill(-child.pid, "SIGKILL"); } catch { /* no such group */ }
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
	}

	cleanup() {
		for (const child of this.children) this.killGroup(child);
		if (this.opts.keep) { console.log(`  kept ${this.root}`); return; }
		for (let i = 0; i < 3; i++) {
			try { rmSync(this.root, { recursive: true, force: true }); return; } catch { /* a dying process may still write */ }
		}
	}
}

export function describe(r) {
	return `exit ${r.code ?? r.signal}, stderr ${clip(r.stderr)}`;
}

/** Everything the run owns is still there. */
export function expectKept(run, what = "", { branch = run.head, worktree = true, record = true } = {}) {
	const w = what ? `${what}: ` : "";
	if (branch) {
		const at = run.ctx.ref(run.repo, `refs/heads/${run.branch}`);
		expect(at === branch, `${w}the branch was ${at === null ? "deleted" : `moved to ${at}`}`);
	}
	if (worktree) {
		expect(existsSync(path.join(run.worktree, ".git")) && existsSync(path.join(run.worktree, "src", "feature.txt")),
			`${w}the worktree was removed`);
		expect(run.ctx.tryGit(run.repo, "worktree", "list", "--porcelain").stdout.includes(`worktree ${run.worktree}\n`),
			`${w}the worktree is no longer registered`);
	}
	if (record) expect(existsSync(path.join(run.dir, "run.json")) && existsSync(path.join(run.dir, "events.jsonl")), `${w}the run's record was removed`);
}

/** Refused as the contract says: exit 3, nothing on stdout, a reason on stderr. */
export function expectRefusal(r, what = "") {
	const w = what ? `${what}: ` : "";
	expect(r.code === 3, `${w}expected a refusal (exit 3), got ${describe(r)}`);
	expect(r.stdout === "", `${w}a refusal printed on stdout: ${clip(r.stdout)}`);
	expect(r.stderr.trim() !== "", `${w}a refusal gave no reason on stderr`);
}

export function expectSuccess(r, what = "") {
	const w = what ? `${what}: ` : "";
	expect(r.code === 0, `${w}expected success (exit 0), got ${describe(r)}`);
}

export function expectGone(run, what = "") {
	const w = what ? `${what}: ` : "";
	expect(!lstatExists(run.worktree), `${w}the worktree folder is still there`);
	expect(run.ctx.ref(run.repo, `refs/heads/${run.branch}`) === null, `${w}the branch is still there`);
	expect(!existsSync(run.dir), `${w}the run's folder is still there`);
}

export function expectNoLocks(run, what = "") {
	const locks = lockFiles(run.common);
	expect(locks.length === 0, `${what ? `${what}: ` : ""}lock files left behind: ${locks.map((l) => path.relative(run.common, l)).join(", ")}`);
}

export function lstatExists(p) { try { lstatSync(p); return true; } catch { return false; } }
