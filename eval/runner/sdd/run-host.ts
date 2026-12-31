// Runs the phase driver's turns for real: folders, sandbox, limits, transcripts.
import { appendFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RunLimitError, type SddHost, type TurnReply, type TurnRequest } from "../arms/single-sdd.ts";
import type { PricingTable } from "../pricing.ts";
import { QuotaExhaustedError } from "../quota.ts";
import { HarnessFailure, type UsageTotals } from "../types.ts";
import { runTurn, type SeatModel, type TurnResult } from "./agents.ts";
import { CONTINUE_PROMPT, type Role } from "./prompts.ts";
import type { RepoTask } from "./repo-task.ts";
import { execIn, type Bind, type Sandbox } from "./sandbox.ts";
import { contamination, modelProblems, readSessions, totals, type SessionFacts, type Vendor } from "./transcripts.ts";
import { copyTree, createHome, createWorkspace, installAndBuild } from "./workspace.ts";

export interface Login { claudeToken: { name: "CLAUDE_CODE_OAUTH_TOKEN" | "ANTHROPIC_API_KEY"; value: string } | null; codexAuthFile: string | null }

export interface RunHostInput {
	task: RepoTask;
	vendor: Vendor;
	seats: Record<Role, SeatModel>;
	repoRoot: string;
	/** Everything the run needs on disk; the sandbox hides all of it but the bound folders. */
	work: string;
	/** Logs and transcripts, kept after the run. */
	runDir: string;
	sandbox: Sandbox;
	path: string;
	/** The agent CLI as the sandbox sees it, and extra folders it needs. */
	command: string;
	commandBinds: Bind[];
	/** Its folder must be among `commandBinds`. */
	proxySocket: string | null;
	caFile: string | null;
	login: Login;
	pricing: PricingTable;
	/** Tests replace the install; everything else uses the default. */
	install?: (dir: string, log: (text: string) => void) => void;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
}

const LIMIT_RETRY_MS = 20 * 60_000;
const LIMIT_RETRIES = 36; // 12 hours: longer than a 5-hour window, shorter than a weekly one
const ERROR_RETRIES = 2;

export interface RunFacts {
	invalid: string[];
	usage: Record<string, UsageTotals>;
	costUsd: number | null;
	sessions: number;
	limitWaitSeconds: number;
	uncommitted: string[];
}

/** Where every session sees its home. Short, because whisper's own tests put sockets under it and a socket path has about 100 bytes. */
export const SESSION_HOME = "/mnt/home";

export class RunHost implements SddHost {
	readonly workspace: string;
	readonly template: string;
	private readonly facts: SessionFacts[] = [];
	private readonly invalid: string[] = [];
	private readonly mainSession = new Map<string, string>();
	private readonly turns = new Map<string, number>();
	private readonly now: () => number;
	private deadline = Number.POSITIVE_INFINITY;
	private waitedMs = 0;

	constructor(private readonly input: RunHostInput) {
		this.workspace = join(input.work, "project");
		this.template = join(input.work, "template");
		this.now = input.now ?? Date.now;
	}

	prepare(): void {
		const { input } = this;
		mkdirSync(join(input.runDir, "turns"), { recursive: true });
		createWorkspace({ repoRoot: input.repoRoot, task: input.task, dest: this.workspace });
		(input.install ?? installAndBuild)(this.workspace, (text) => appendFileSync(join(input.runDir, "install.log"), text));
		copyTree(this.workspace, this.template);
		for (const d of [this.workspace, this.template]) input.sandbox.own(d);
		this.home("builder", true);
		this.deadline = this.now() + input.task.limits.runSeconds * 1000;
	}

	private home(label: string, create = false): string {
		const home = join(this.input.work, "homes", label);
		if (create) { createHome({ vendor: this.input.vendor, home, skillsDir: join(this.input.repoRoot, "packages", "cli", "skills") }); this.input.sandbox.own(home); }
		return home;
	}
	private reviewCopy(label: string): string { return join(this.input.work, "reviews", label); }

	private env(): Record<string, string> {
		const { input } = this;
		const env: Record<string, string> = { PATH: input.path, HOME: SESSION_HOME, USER: "builder", LANG: "C.UTF-8", TERM: "dumb" };
		if (input.caFile) Object.assign(env, { NODE_EXTRA_CA_CERTS: input.caFile, SSL_CERT_FILE: input.caFile, CODEX_CA_CERTIFICATE: input.caFile });
		if (input.vendor === "claude") {
			// The skill's table says `sonnet` and `opus`. Pin both aliases, and the small model, to the campaign's two ids.
			const builder = input.seats.builder.model;
			Object.assign(env, {
				ANTHROPIC_DEFAULT_SONNET_MODEL: builder, ANTHROPIC_DEFAULT_OPUS_MODEL: input.seats.reviewer.model, ANTHROPIC_DEFAULT_HAIKU_MODEL: builder,
				CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", DISABLE_AUTOUPDATER: "1",
			});
			if (input.login.claudeToken) env[input.login.claudeToken.name] = input.login.claudeToken.value;
		}
		return env;
	}

	private binds(req: { role: Role; label: string }): Bind[] {
		// A reviewer's copy appears at the builder's path, so absolute paths in the builder's report still work.
		return [{ from: req.role === "builder" ? this.workspace : this.reviewCopy(req.label), to: this.workspace }, { from: this.home(req.label), to: SESSION_HOME }, ...this.input.commandBinds];
	}

	private async once(req: TurnRequest, resume: string | null, prompt: string): Promise<TurnResult> {
		const { input } = this;
		const auth = join(this.home(req.label), ".codex", "auth.json");
		const shared = input.vendor === "codex" ? input.login.codexAuthFile : null;
		if (shared) { cpSync(shared, auth); input.sandbox.own(auth); }
		const timeoutMs = Math.max(1000, Math.min(input.task.limits.sessionSeconds * 1000, this.deadline - this.now()));
		const n = (this.turns.get(req.label) ?? 0) + 1;
		this.turns.set(req.label, n);
		try {
			return await runTurn({
				vendor: input.vendor, seat: input.seats[req.role], resume, prompt, sandbox: input.sandbox, timeoutMs,
				command: { cmd: input.command, cwd: this.workspace, env: this.env(), binds: this.binds(req), proxySocket: input.proxySocket },
				logBase: join(input.runDir, "turns", `${req.label}-${n}`),
			});
		} finally {
			// Codex may have renewed the login; the next session needs the new one.
			if (shared && existsSync(auth)) cpSync(auth, shared);
		}
	}

	async turn(req: TurnRequest): Promise<TurnReply> {
		const { input } = this;
		if (req.role === "reviewer" && req.resume === null) {
			copyTree(this.workspace, this.reviewCopy(req.label));
			this.home(req.label, true);
		}
		const started = this.now();
		let { resume, prompt } = req, limits = 0, errors = 0;
		for (;;) {
			if (this.now() >= this.deadline) throw new RunLimitError(`${req.phase}: the run reached its time limit`);
			const r = await this.once(req, resume, prompt);
			this.log({ event: "turn", label: req.label, phase: req.phase, round: req.round, kind: r.kind, sessionId: r.sessionId, seconds: Math.round((this.now() - started) / 1000), ...("detail" in r ? { detail: r.detail } : {}) });
			if (r.sessionId !== null && !this.mainSession.has(req.label)) this.mainSession.set(req.label, r.sessionId);
			if (r.kind === "ok") return { sessionId: r.sessionId, text: r.text };
			if (r.kind === "timeout") throw new RunLimitError(`${req.phase}: ${this.now() >= this.deadline ? "the run" : "a session"} reached its time limit`);
			if (r.kind === "limit") {
				if (++limits > LIMIT_RETRIES) throw new QuotaExhaustedError(input.vendor, r.detail);
				const before = this.now();
				await (input.sleep ?? ((ms) => new Promise<void>((done) => { setTimeout(done, ms); })))(LIMIT_RETRY_MS);
				const waited = this.now() - before;
				this.waitedMs += waited;
				this.deadline += waited; // an account limit says nothing about the workflow
			} else if (++errors > ERROR_RETRIES) throw new HarnessFailure(`${req.label}: ${r.detail}`);
			if (r.sessionId !== null) { resume = r.sessionId; prompt = CONTINUE_PROMPT; }
		}
	}

	private git(...args: string[]): string {
		const bind = { from: this.workspace, to: this.workspace };
		const r = execIn(this.input.sandbox, { cmd: "git", args, cwd: this.workspace, env: { PATH: this.input.path, HOME: "/nonexistent", LANG: "C.UTF-8" }, binds: [bind], proxySocket: null }, 120);
		if (r.status !== 0) throw new HarnessFailure(`git ${args.join(" ")}: ${r.stderr.trim()}`);
		return r.stdout.trim();
	}
	head(): string { return this.git("rev-parse", "HEAD"); }
	tag(name: string): void { this.git("tag", "-f", name); }
	log(event: Record<string, unknown>): void {
		appendFileSync(join(this.input.runDir, "events.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
	}

	/** Reads and keeps a session's transcripts, then removes its home, which holds the login. */
	private collect(label: string, role: Role): void {
		const { input } = this;
		const home = this.home(label);
		const sessions = readSessions(input.vendor, home);
		const main = this.mainSession.get(label);
		if (main !== undefined) this.invalid.push(...modelProblems(sessions, { sessionId: main, model: input.seats[role].model }, [input.seats.builder.model, input.seats.reviewer.model]));
		this.facts.push(...sessions);
		sessions.forEach((s, i) => cpSync(s.file, join(input.runDir, "transcripts", label, `${i}-${s.sessionId}.jsonl`)));
		rmSync(home, { recursive: true, force: true });
	}

	reviewDone(label: string): void {
		this.collect(label, "reviewer");
		rmSync(this.reviewCopy(label), { recursive: true, force: true });
	}

	/** Call once, after the driver returned or failed. */
	finish(): RunFacts {
		const { input } = this;
		for (const label of this.mainSession.keys()) if (existsSync(this.home(label))) this.collect(label, label === "builder" ? "builder" : "reviewer");
		this.invalid.push(...contamination(this.facts, [input.repoRoot]));
		const { usage, costUsd } = totals(this.facts, input.pricing);
		const status = this.git("status", "--porcelain").split("\n").filter(Boolean);
		return { invalid: this.invalid, usage, costUsd, sessions: this.facts.length, limitWaitSeconds: Math.round(this.waitedMs / 1000), uncommitted: status };
	}
}
