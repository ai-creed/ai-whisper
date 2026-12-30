// One small adapter each for `claude -p` and `codex exec`: start or resume a session, return its last message.
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { detectUsageLimit } from "../quota.ts";
import { HarnessFailure } from "../types.ts";
import type { Sandbox, SandboxCommand } from "./sandbox.ts";
import type { Vendor } from "./transcripts.ts";

export interface SeatModel { model: string; /** Null leaves the CLI's default. */ effort: string | null }

export function agentArgs(vendor: Vendor, seat: SeatModel, resume: string | null): string[] {
	if (vendor === "claude") {
		return [
			"-p", "--output-format", "stream-json", "--verbose", "--model", seat.model, ...(seat.effort ? ["--effort", seat.effort] : []),
			...(resume ? ["--resume", resume] : []),
			"--dangerously-skip-permissions", "--strict-mcp-config", "--disallowedTools", "WebFetch,WebSearch",
		];
	}
	return [
		"exec", ...(resume ? ["resume", resume] : ["--subagents"]), "--json", "--skip-git-repo-check", "--model", seat.model, ...(seat.effort ? ["--effort", seat.effort] : []),
		"--web-search", "disabled", "--dangerously-bypass-approvals-and-sandbox", "-",
	];
}

export type TurnResult =
	| { kind: "ok"; sessionId: string; text: string }
	| { kind: "limit"; sessionId: string | null; detail: string }
	| { kind: "error"; sessionId: string | null; detail: string }
	| { kind: "timeout"; sessionId: string | null };

class StreamReader {
	sessionId: string | null = null;
	text: string | null = null;
	finished = false;
	error: string | null = null;
	constructor(private readonly vendor: Vendor) {}
	feed(line: string): void {
		if (!line.startsWith("{")) return;
		let ev: Record<string, unknown>;
		try { ev = JSON.parse(line) as Record<string, unknown>; } catch { return; }
		if (this.vendor === "claude") {
			if (ev.type === "system" && ev.subtype === "init" && typeof ev.session_id === "string") this.sessionId = ev.session_id;
			if (ev.type !== "result") return;
			this.finished = true;
			const text = typeof ev.result === "string" ? ev.result : "";
			if (typeof ev.session_id === "string") this.sessionId = ev.session_id;
			if (ev.subtype === "success" && ev.is_error !== true) { this.text = text; this.error = null; }
			else { this.text = null; this.error = text || String(ev.subtype); }
			return;
		}
		const item = (ev.item ?? {}) as Record<string, unknown>;
		if (ev.type === "thread.started" && typeof ev.thread_id === "string") this.sessionId = ev.thread_id;
		if (ev.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string") this.text = item.text;
		if (ev.type === "turn.completed") { this.finished = true; this.error = null; }
		if (ev.type === "error" || ev.type === "turn.failed") {
			const message = (ev.error as { message?: unknown } | undefined)?.message ?? ev.message;
			this.error = typeof message === "string" ? message : ev.type;
		}
	}
}

export interface TurnInput {
	vendor: Vendor;
	seat: SeatModel;
	resume: string | null;
	prompt: string;
	sandbox: Sandbox;
	/** The agent CLI; `args` come from `agentArgs`. */
	command: Omit<SandboxCommand, "args">;
	logBase: string;
	timeoutMs: number;
}

export async function runTurn(input: TurnInput): Promise<TurnResult> {
	const w = input.sandbox.wrap({ ...input.command, args: agentArgs(input.vendor, input.seat, input.resume) });
	const out = createWriteStream(`${input.logBase}.jsonl`, { flags: "a" });
	const err = createWriteStream(`${input.logBase}.stderr.log`, { flags: "a" });
	for (const s of [out, err]) s.on("error", (e) => process.stderr.write(`eval: log stream error ignored: ${e.message}\n`));
	const reader = new StreamReader(input.vendor);
	// Its own process group, so a stop also reaches the tools the agent started.
	const child = spawn(w.cmd, w.args, { cwd: w.cwd, env: w.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
	const kill = (signal: NodeJS.Signals): void => { if (child.pid !== undefined) try { process.kill(-child.pid, signal); } catch { /* already gone */ } };
	const onExit = (): void => kill("SIGKILL");
	process.once("exit", onExit);
	let timedOut = false;
	const timer = setTimeout(() => { timedOut = true; kill("SIGTERM"); setTimeout(() => kill("SIGKILL"), 10_000).unref(); }, input.timeoutMs);
	let stderrTail = "";
	child.stderr.on("data", (d: Buffer) => { err.write(d); stderrTail = (stderrTail + d.toString()).slice(-4000); });
	const lines = createInterface({ input: child.stdout });
	const drained = new Promise<void>((resolve) => lines.once("close", resolve));
	lines.on("line", (l) => { out.write(`${l}\n`); reader.feed(l); });
	child.stdin.on("error", () => undefined); // the CLI may exit before reading the prompt; its exit says why
	child.stdin.end(input.prompt);
	try {
		const code = await new Promise<number | null>((resolve, reject) => {
			child.once("error", (e) => reject(new HarnessFailure(`could not start ${w.cmd}: ${e.message}`, e)));
			child.once("close", resolve);
		});
		await drained;
		const { sessionId } = reader;
		if (reader.finished && reader.error === null && reader.text !== null && sessionId !== null) return { kind: "ok", sessionId, text: reader.text };
		if (timedOut) return { kind: "timeout", sessionId };
		const detail = reader.error ?? (stderrTail.trim() || `exit ${code ?? "by signal"} without a result`);
		const limit = detectUsageLimit(detail) ?? detectUsageLimit(stderrTail);
		return limit !== null ? { kind: "limit", sessionId, detail: limit } : { kind: "error", sessionId, detail };
	} finally {
		clearTimeout(timer);
		process.removeListener("exit", onExit);
		kill("SIGKILL"); // background tools must not outlive the turn
		out.end(); err.end();
	}
}
