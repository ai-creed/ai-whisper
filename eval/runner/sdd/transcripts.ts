import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { costFor, type PricingTable } from "../pricing.ts";
import { addUsage, ZERO_USAGE, type UsageTotals } from "../types.ts";

export type Vendor = "claude" | "codex";

export interface SessionFacts {
	file: string;
	sessionId: string;
	/** Tokens per model that really served the session. */
	usage: Record<string, UsageTotals>;
	/** Commands and tool inputs the agent sent, as text. */
	toolInputs: string[];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function jsonLines(text: string): Json[] {
	const out: Json[] = [];
	for (const line of text.split("\n")) {
		if (!line.startsWith("{")) continue;
		try { out.push(JSON.parse(line) as Json); } catch { /* a line cut off when the process was stopped */ }
	}
	return out;
}

export function readClaudeSession(file: string, text: string): SessionFacts {
	const byMessage = new Map<string, { model: string; usage: UsageTotals }>();
	const toolInputs: string[] = [];
	jsonLines(text).forEach((ev, i) => {
		if (ev.type !== "assistant") return;
		const m = obj(ev.message);
		for (const block of Array.isArray(m.content) ? m.content.map(obj) : []) if (block.type === "tool_use") toolInputs.push(JSON.stringify(block.input ?? {}));
		const model = str(m.model);
		if (model === null || model === "<synthetic>") return;
		const u = obj(m.usage);
		// One message is written once per content block with the same usage: keep the last per id.
		byMessage.set(str(m.id) ?? `line-${i}`, { model, usage: { inputTokens: num(u.input_tokens), outputTokens: num(u.output_tokens), cacheWriteTokens: num(u.cache_creation_input_tokens), cacheReadTokens: num(u.cache_read_input_tokens) } });
	});
	const usage: Record<string, UsageTotals> = {};
	for (const m of byMessage.values()) usage[m.model] = addUsage(usage[m.model] ?? ZERO_USAGE, m.usage);
	return { file, sessionId: basename(file, ".jsonl"), usage, toolInputs };
}

export function readCodexSession(file: string, text: string): SessionFacts {
	const toolInputs: string[] = [];
	const usage: Record<string, UsageTotals> = {};
	let sessionId = basename(file, ".jsonl"), model = "unknown", seenId = false;
	let before = ZERO_USAGE;
	for (const ev of jsonLines(text)) {
		const p = obj(ev.payload);
		if (ev.type === "session_meta" && !seenId) { sessionId = str(p.id) ?? sessionId; seenId = true; }
		if (ev.type === "turn_context") { model = str(p.model) ?? model; usage[model] ??= ZERO_USAGE; }
		if (ev.type === "response_item" && /_call$/.test(str(p.type) ?? "")) toolInputs.push(str(p.arguments) ?? str(p.input) ?? JSON.stringify(p.action ?? {}));
		if (ev.type === "event_msg" && p.type === "token_count") {
			const t = obj(obj(p.info).total_token_usage);
			if (Object.keys(t).length === 0) continue;
			const cached = num(t.cached_input_tokens);
			// The totals only grow, and input includes cached input. Give each step to the model of its turn.
			const now = { inputTokens: num(t.input_tokens) - cached, outputTokens: num(t.output_tokens), cacheWriteTokens: 0, cacheReadTokens: cached };
			const step = { inputTokens: Math.max(0, now.inputTokens - before.inputTokens), outputTokens: Math.max(0, now.outputTokens - before.outputTokens), cacheWriteTokens: 0, cacheReadTokens: Math.max(0, now.cacheReadTokens - before.cacheReadTokens) };
			usage[model] = addUsage(usage[model] ?? ZERO_USAGE, step);
			before = now;
		}
	}
	return { file, sessionId, usage, toolInputs };
}

/** Every session a home folder holds, subagents included. */
export function readSessions(vendor: Vendor, home: string): SessionFacts[] {
	const root = vendor === "claude" ? join(home, ".claude", "projects") : join(home, ".codex", "sessions");
	if (!existsSync(root)) return [];
	return readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && e.name.endsWith(".jsonl"))
		.map((e) => join(e.parentPath, e.name))
		.sort()
		.map((f) => (vendor === "claude" ? readClaudeSession : readCodexSession)(f, readFileSync(f, "utf8")));
}

/** A run counts only if the pinned models served it. */
export function modelProblems(sessions: SessionFacts[], main: { sessionId: string; model: string }, allowed: readonly string[]): string[] {
	const problems: string[] = [];
	const own = sessions.find((s) => s.sessionId === main.sessionId);
	if (!own) problems.push(`no transcript for session ${main.sessionId}`);
	for (const s of sessions) {
		const models = Object.keys(s.usage);
		const ok = s === own ? [main.model] : allowed;
		for (const m of models) if (!ok.includes(m)) problems.push(`session ${s.sessionId} ran on ${m}, expected ${ok.join(" or ")}`);
		if (models.length === 0) problems.push(`session ${s.sessionId} names no model`);
	}
	return problems;
}

/** Commands that go looking for the finished solution. Text that only mentions the project does not count. */
const FETCHES = [
	/\b(?:curl|wget)\b[^\n;|&]*(?:ai-creed|npmjs\.org\/ai-whisper)/i,
	/\bgh\s+(?:api|repo|pr|issue|release|search|browse|run)\b[^\n;|&]*(?:ai-creed|ai-whisper)/i,
	/\bgit\s+(?:clone|fetch|pull|ls-remote|remote\s+add)\b[^\n;|&]*ai-creed/i,
	/\b(?:npx|bunx|(?:npm|pnpm|yarn)\s+(?:view|info|show|pack|install|i|add|dlx|x))\s+(?:-(?!-filter|F)\S*\s+)*(?:@[\w-]+\/)?ai-whisper(?:@[\w.^~-]+)?(?=["'\s\\]|$)/i,
];
export function contamination(sessions: SessionFacts[], forbiddenPaths: readonly string[]): string[] {
	const hits: string[] = [];
	for (const s of sessions) for (const input of s.toolInputs) {
		const text = input.replaceAll("\\n", "\n");
		const m = FETCHES.map((f) => f.exec(text)?.[0]).find(Boolean) ?? forbiddenPaths.find((p) => text.includes(p));
		if (m) hits.push(`session ${s.sessionId}: ${m.slice(0, 200)}`);
	}
	return hits;
}

export function totals(sessions: SessionFacts[], pricing: PricingTable): { usage: Record<string, UsageTotals>; costUsd: number | null } {
	const usage: Record<string, UsageTotals> = {};
	for (const s of sessions) for (const [m, u] of Object.entries(s.usage)) usage[m] = addUsage(usage[m] ?? ZERO_USAGE, u);
	let costUsd: number | null = 0;
	for (const [m, u] of Object.entries(usage)) {
		const c = costFor(u, m, pricing);
		costUsd = c === null || costUsd === null ? null : costUsd + c;
	}
	return { usage, costUsd };
}
