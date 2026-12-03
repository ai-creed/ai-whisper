/**
 * Usage-limit detection for provider terminal output, shared by the auto-run host and the eval kit.
 */

// Colour codes vanish; cursor moves become a space so words on either side stay apart.
// eslint-disable-next-line no-control-regex -- matching terminal escape sequences is the point
const SGR = /\x1b\[[0-9;]*m/g;
// eslint-disable-next-line no-control-regex -- matching terminal escape sequences is the point
const OTHER_ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]/g;
// Anchored to the CLIs' own wording (claude 2.1.x builds `You've hit your ${kind} limit` / `You've reached your ${model}
// limit`; codex prints `You've hit your usage limit`). Agents write about rate limits in task code, so bare phrases
// such as "usage limit reached" or "limit will reset at" do not count, and the qualifier list excludes "rate".
const LIMIT = /you['’]ve (?:hit|reached) your (?:session |weekly |daily |monthly |opus |sonnet |fable |haiku |usage credit |usage )?limit\b|claude(?: ai)? usage limit reached|\b\d+-hour limit reached/i;
const RESET_HINT = /(?:try again at|resets?(?: at)?)\s+[^.\n·∙⠀-⣿[]{1,40}/i;
// Where the CLI's message ends and unrelated terminal output (spinner frames, ai-whisper status lines) begins.
const CLUTTER = /\[ai-whisper\]|[⠀-⣿]/;

/** Terminal output as plain text: colours removed, other escape sequences turned into a space. */
export function cleanTerminalText(text: string): string {
	return text.replace(SGR, "").replace(OTHER_ESCAPES, " ").replace(/[ \t]+/g, " ");
}

/** The limit message with its reset hint, or null. */
export function detectUsageLimit(text: string): string | null {
	const t = cleanTerminalText(text);
	const m = LIMIT.exec(t);
	if (!m) return null;
	let rest = t.slice(m.index, m.index + 300);
	const cut = CLUTTER.exec(rest);
	if (cut) rest = rest.slice(0, cut.index);
	const head = (rest.split("\n")[0] ?? m[0]).trim();
	const hint = RESET_HINT.exec(rest);
	const detail = hint && !head.includes(hint[0].trim()) ? `${head} (${hint[0].trim()})` : head;
	return detail.slice(0, 200);
}

/** Streams terminal output; remembers the first limit message seen, including one split across chunks. */
export class UsageLimitWatcher {
	private tail = "";
	private matched = false;
	private after = 0;
	/** Keeps reading a little past the first match, so a reset hint printed a moment later is part of the detail. */
	feed(chunk: string): void {
		if (this.matched) {
			if (this.after >= 400) return;
			this.after += chunk.length;
			this.tail += chunk;
			return;
		}
		this.tail = (this.tail + chunk).slice(-4000);
		if (detectUsageLimit(this.tail) !== null) this.matched = true;
	}
	get hit(): string | null {
		return this.matched ? detectUsageLimit(this.tail) : null;
	}
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
// Reset-hint formats here are NOT verified against real CLI output. Only the shapes the minimum brief lists and the
// unverified test-fixture strings recorded in docs/smoke-tests/auto-run-limit-spike.md (Q2, UNRESOLVED) are read;
// anything else returns null so the host falls back to its fixed retry.
const RESET_TIME = /(?:try again at|resets?(?: at)?)\s+(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*)\))?/i;
const DAY_MS = 86_400_000;
/**
 * A reset time this recently past is kept rather than rolled to the next day. Providers name the reset
 * only to the minute and can show the limit again just after it, or repaint the old message.
 */
export const RECENT_RESET_WINDOW_MS = 15 * 60_000;

interface ZoneParts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	weekday: number;
}

function zoneParts(ms: number, timeZone: string | undefined): ZoneParts {
	const fmt = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hourCycle: "h23",
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "numeric",
		minute: "numeric",
		weekday: "short",
	});
	const p: Record<string, string> = {};
	for (const part of fmt.formatToParts(new Date(ms))) p[part.type] = part.value;
	return {
		year: Number(p.year),
		month: Number(p.month),
		day: Number(p.day),
		hour: Number(p.hour),
		minute: Number(p.minute),
		weekday: WEEKDAYS.indexOf((p.weekday ?? "").slice(0, 3).toLowerCase()),
	};
}

/** The instant at which the zone's wall clock reads the given date and time. */
function zonedInstant(timeZone: string | undefined, year: number, month: number, day: number, hour: number, minute: number): number {
	const wall = Date.UTC(year, month - 1, day, hour, minute);
	let guess = wall;
	for (let i = 0; i < 3; i++) {
		const z = zoneParts(guess, timeZone);
		const shown = Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute);
		const next = guess + (wall - shown);
		if (next === guess) break;
		guess = next;
	}
	return guess;
}

/**
 * Epoch ms of the reset time in a limit message: its next occurrence, or one that passed at most
 * RECENT_RESET_WINDOW_MS ago. Null when none parses.
 */
export function parseResetTime(detail: string, nowMs: number): number | null {
	const m = RESET_TIME.exec(detail);
	if (!m) return null;
	// A date this parser does not read ("on Dec 3", "Dec 3", "3 Dec") would make the next-occurrence rule wrong.
	if (/^\s*(?:on\b|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\d)/i.test(detail.slice(m.index + m[0].length))) return null;
	const [, weekdayText, hourText, minuteText, meridiem, zone] = m;
	let hour = Number(hourText);
	const minute = minuteText === undefined ? 0 : Number(minuteText);
	if (minute > 59) return null;
	if (meridiem) {
		if (hour < 1 || hour > 12) return null;
		hour = (hour % 12) + (meridiem.toLowerCase() === "pm" ? 12 : 0);
	} else if (minuteText === undefined || hour > 23) {
		return null;
	}
	const weekday = weekdayText ? WEEKDAYS.indexOf(weekdayText.toLowerCase()) : null;
	try {
		const tz = zone || undefined;
		const now = zoneParts(nowMs, tz);
		for (let ahead = -1; ahead <= 7; ahead++) {
			const date = new Date(Date.UTC(now.year, now.month - 1, now.day) + ahead * DAY_MS);
			if (weekday !== null && date.getUTCDay() !== weekday) continue;
			const at = zonedInstant(tz, date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute);
			if (at >= nowMs - RECENT_RESET_WINDOW_MS) return at;
		}
	} catch {
		return null;
	}
	return null;
}

const REPAINT_WINDOW_MS = 60_000;

export interface SeenLimit {
	detail: string;
	seenAtMs: number;
	resetAtMs: number | null;
}

/** Like UsageLimitWatcher, but reports each separate limit message once, so a later limit is seen after take(). */
export class RearmingLimitWatcher {
	private inner = new UsageLimitWatcher();
	private pending: { detail: string; seenAtMs: number; lastSeenAtMs: number } | null = null;
	// Tail of the previous chunk, so a repaint split across chunks is still seen while a limit is pending.
	private carry = "";
	private last: { detail: string; atMs: number } | null = null;

	feed(chunk: string, nowMs: number): void {
		this.inner.feed(chunk);
		if (this.pending) this.refreshPending(chunk, nowMs);
		else this.carry = "";
		const hit = this.inner.hit;
		if (hit === null) return;
		if (this.pending) {
			// The reset hint can arrive after the first match; keep the fuller text.
			this.pending.detail = hit;
			return;
		}
		const last = this.last;
		if (last && nowMs - last.atMs <= REPAINT_WINDOW_MS && (hit.startsWith(last.detail) || last.detail.startsWith(hit))) {
			last.atMs = nowMs;
			this.inner = new UsageLimitWatcher();
			return;
		}
		this.pending = { detail: hit, seenAtMs: nowMs, lastSeenAtMs: nowMs };
		this.carry = "";
	}

	/** The inner watcher stops reading after the first match, so repaints of a pending limit are scanned here. */
	private refreshPending(chunk: string, nowMs: number): void {
		const pending = this.pending;
		if (!pending) return;
		const carry = detectUsageLimit(this.carry) === null ? this.carry : "";
		this.carry = chunk.slice(-60);
		const seen = detectUsageLimit(carry + chunk);
		if (seen !== null && (seen.startsWith(pending.detail) || pending.detail.startsWith(seen))) pending.lastSeenAtMs = nowMs;
	}

	/** A limit seen since the last take(); null otherwise. Clears on take. */
	take(): SeenLimit | null {
		const p = this.pending;
		if (!p) return null;
		this.pending = null;
		this.last = { detail: p.detail, atMs: p.lastSeenAtMs };
		this.inner = new UsageLimitWatcher();
		return { detail: p.detail, seenAtMs: p.seenAtMs, resetAtMs: parseResetTime(p.detail, p.seenAtMs) };
	}
}
