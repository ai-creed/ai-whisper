import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { getStateRoot } from "../runtime/state-root.js";

/**
 * Both provider CLIs stop at a "trust this folder?" dialog in a directory they have never seen, so the
 * background run host grants trust in their config files before starting them in a new worktree. Several
 * hosts can do this at once, so each file edit runs under an exclusive directory lock.
 */
export interface TrustConfig {
	claudeJson: string;
	codexToml: string;
	lockDir: string;
}

const LOCK_RETRY_MS = 50;
const LOCK_TIMEOUT_MS = 10_000;
const LOCK_STALE_MS = 30_000;
const GRANT_ATTEMPTS = 3;

/** AUTO_RUN_TRUST_CLAUDE_JSON / AUTO_RUN_TRUST_CODEX_TOML redirect the config files (tests only). */
export function defaultTrustConfig(env: NodeJS.ProcessEnv = process.env): TrustConfig {
	return {
		claudeJson: env.AUTO_RUN_TRUST_CLAUDE_JSON || join(homedir(), ".claude.json"),
		codexToml: env.AUTO_RUN_TRUST_CODEX_TOML || join(homedir(), ".codex", "config.toml"),
		lockDir: join(getStateRoot(), "locks"),
	};
}

function sleepSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock<T>(lockDir: string, fn: () => T): T {
	mkdirSync(lockDir, { recursive: true });
	const lock = join(lockDir, "trust.lock");
	const deadline = Date.now() + LOCK_TIMEOUT_MS;
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			try {
				if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
					rmSync(lock, { recursive: true, force: true });
					continue;
				}
			} catch {
				continue; // lock vanished between mkdir and stat; retry immediately
			}
			if (Date.now() >= deadline) throw new Error(`timed out waiting for trust lock ${lock}`);
			sleepSync(LOCK_RETRY_MS);
		}
	}
	try {
		return fn();
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}

function writeAtomic(path: string, text: string): void {
	// Write through symlinks (dotfile managers) and keep the operator's file mode; new files are private.
	const target = existsSync(path) ? realpathSync(path) : path;
	const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600;
	mkdirSync(dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
	try {
		writeFileSync(tmp, text, { mode });
		chmodSync(tmp, mode);
		renameSync(tmp, target);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
}

type ClaudeProjects = Record<string, Record<string, unknown>>;

function readClaude(path: string): Record<string, unknown> {
	return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
}

function claudeHasAll(path: string, folders: readonly string[]): boolean {
	const projects = (readClaude(path).projects as ClaudeProjects | undefined) ?? {};
	return folders.every((folder) => projects[folder]?.hasTrustDialogAccepted === true);
}

function grantClaude(path: string, folders: readonly string[]): void {
	const cfg = readClaude(path);
	const projects = (cfg.projects as ClaudeProjects | undefined) ?? {};
	for (const folder of folders) {
		const entry = projects[folder];
		if (entry === undefined) projects[folder] = { hasTrustDialogAccepted: true };
		else entry.hasTrustDialogAccepted = true;
	}
	cfg.projects = projects;
	writeAtomic(path, `${JSON.stringify(cfg, null, 2)}\n`);
}

const codexHeader = (folder: string): string => `[projects.${JSON.stringify(folder)}]`;

function readCodex(path: string): string {
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

const TRUST_LINE = /^(\s*)trust_level\s*=\s*(.*?)\s*$/;
const TRUSTED_VALUE = /^"trusted"\s*(#.*)?$/;
const TRUSTED_LINE = 'trust_level = "trusted"';

/**
 * For each line, true when it starts outside any open multi-line array, inline table or string: only
 * such a line can be a table header or a key. Brackets inside strings and comments are not counted.
 */
function topLevelLines(lines: readonly string[]): boolean[] {
	let depth = 0;
	let multiline: '"""' | "'''" | null = null;
	return lines.map((line) => {
		const top = depth === 0 && multiline === null;
		for (let i = 0; i < line.length; i++) {
			const ch = line[i]!;
			if (multiline !== null) {
				if (multiline === '"""' && ch === "\\") i++;
				else if (line.startsWith(multiline, i)) {
					i += 2;
					multiline = null;
				}
				continue;
			}
			if (ch === "#") break;
			if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
				multiline = line.slice(i, i + 3) as '"""' | "'''";
				i += 2;
			} else if (ch === '"' || ch === "'") {
				for (i++; i < line.length && line[i] !== ch; i++) if (ch === '"' && line[i] === "\\") i++;
			} else if (ch === "[" || ch === "{") {
				depth++;
			} else if (ch === "]" || ch === "}") {
				depth = Math.max(0, depth - 1);
			}
		}
		return top;
	});
}

const BARE_KEY = /^[A-Za-z0-9_-]+/;
const BASIC_ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\" };

/** Reads a basic-quoted key starting at `text[start]` (the opening quote); returns the key and the index after it. */
function readBasicKey(text: string, start: number): { key: string; end: number } | null {
	let key = "";
	for (let i = start + 1; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === '"') return { key, end: i + 1 };
		if (ch !== "\\") {
			key += ch;
			continue;
		}
		const next = text[++i];
		if (next === undefined) return null;
		if (next === "u" || next === "U" || next === "x") {
			const length = next === "u" ? 4 : next === "U" ? 8 : 2;
			const hex = text.slice(i + 1, i + 1 + length);
			if (!/^[0-9A-Fa-f]+$/.test(hex) || hex.length !== length) return null;
			const code = Number.parseInt(hex, 16);
			// Beyond Unicode, or a surrogate: not a valid key, so not a match.
			if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
			key += String.fromCodePoint(code);
			i += length;
		} else if (next in BASIC_ESCAPES) {
			key += BASIC_ESCAPES[next];
		} else {
			return null;
		}
	}
	return null;
}

/**
 * The dotted key of a `[table]` header line, with quotes and escapes resolved, whitespace around the
 * parts and a trailing comment allowed; null for anything else (an `[[array of tables]]` included).
 */
function tableHeaderKey(raw: string): string[] | null {
	// A CRLF file's lines keep their \r after the split on \n.
	const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
	let i = 0;
	const skipSpace = (): void => {
		while (line[i] === " " || line[i] === "\t") i++;
	};
	skipSpace();
	if (line[i] !== "[" || line[i + 1] === "[") return null;
	i++;
	const key: string[] = [];
	for (;;) {
		skipSpace();
		const ch = line[i];
		if (ch === '"') {
			const part = readBasicKey(line, i);
			if (part === null) return null;
			key.push(part.key);
			i = part.end;
		} else if (ch === "'") {
			const close = line.indexOf("'", i + 1);
			if (close < 0) return null;
			key.push(line.slice(i + 1, close));
			i = close + 1;
		} else {
			const bare = BARE_KEY.exec(line.slice(i));
			if (bare === null) return null;
			key.push(bare[0]);
			i += bare[0].length;
		}
		skipSpace();
		if (line[i] === ".") {
			i++;
			continue;
		}
		if (line[i] !== "]") return null;
		i++;
		break;
	}
	skipSpace();
	return i === line.length || line[i] === "#" ? key : null;
}

function isProjectHeader(line: string, folder: string): boolean {
	const key = tableHeaderKey(line);
	return key !== null && key.length === 2 && key[0] === "projects" && key[1] === folder;
}

/** Where a folder's table body sits in the file's lines: the header index, and the trust_level line index if it has one. */
function findCodexTable(lines: readonly string[], folder: string): { header: number; trustLine: number | null } | null {
	const top = topLevelLines(lines);
	const header = lines.findIndex((line, i) => top[i] && isProjectHeader(line, folder));
	if (header < 0) return null;
	for (let i = header + 1; i < lines.length; i++) {
		if (!top[i]) continue;
		// At the top level a line can start with [ only as a [table] or [[array of tables]] header.
		if (lines[i]!.trim().startsWith("[")) break;
		if (TRUST_LINE.test(lines[i]!)) return { header, trustLine: i };
	}
	return { header, trustLine: null };
}

function codexTrusted(lines: readonly string[], folder: string): boolean {
	const table = findCodexTable(lines, folder);
	if (table === null || table.trustLine === null) return false;
	const value = TRUST_LINE.exec(lines[table.trustLine]!)![2]!;
	return TRUSTED_VALUE.test(value);
}

function codexMissing(path: string, folders: readonly string[]): string[] {
	const lines = readCodex(path).split("\n");
	return folders.filter((folder) => !codexTrusted(lines, folder));
}

function grantCodex(path: string, folders: readonly string[]): void {
	const pending = codexMissing(path, folders);
	if (pending.length === 0) return;
	let text = readCodex(path);
	// Lines are added in the file's own line ending; a replaced line keeps its own.
	const cr = text.includes("\r\n") ? "\r" : "";
	const eol = `${cr}\n`;
	for (const folder of pending) {
		const lines = text.split("\n");
		const table = findCodexTable(lines, folder);
		if (table === null) {
			text = `${text.length > 0 && !text.endsWith("\n") ? `${text}${eol}` : text}${eol}${codexHeader(folder)}${eol}${TRUSTED_LINE}${eol}`;
		} else if (table.trustLine === null) {
			lines.splice(table.header + 1, 0, `${TRUSTED_LINE}${cr}`);
			text = lines.join("\n");
		} else {
			const old = lines[table.trustLine]!;
			const indent = TRUST_LINE.exec(old)![1]!;
			lines[table.trustLine] = `${indent}${TRUSTED_LINE}${old.endsWith("\r") ? "\r" : ""}`;
			text = lines.join("\n");
		}
	}
	writeAtomic(path, text);
}

function grantWithRetry(lockDir: string, label: string, grant: () => void, landed: () => boolean): void {
	for (let attempt = 0; attempt < GRANT_ATTEMPTS; attempt++) {
		withLock(lockDir, grant);
		if (landed()) return;
	}
	throw new Error(`trust grant did not persist in ${label} after ${GRANT_ATTEMPTS} attempts`);
}

/** `path` with symlinks resolved, through its nearest existing parent when it does not exist yet. */
function resolvedPath(path: string): string {
	const tail: string[] = [];
	let current = path;
	while (!existsSync(current)) {
		const parent = dirname(current);
		if (parent === current) return path;
		tail.unshift(current.slice(parent.length).replace(/^\/+/, ""));
		current = parent;
	}
	return join(realpathSync(current), ...tail);
}

/**
 * The folders a hidden mount must find trusted: the worktree, and the broker folder every mount is
 * handed with `--add-dir`, which Claude Code also asks about. Claude shows and stores the resolved
 * path (`/private/var/...` for macOS's `/var/...` temp folder), so both spellings are trusted.
 */
export function mountTrustPaths(worktree: string, brokerTempRoot: string): string[] {
	return [...new Set([worktree, brokerTempRoot, resolvedPath(brokerTempRoot)])];
}

/** Mark each folder trusted for claude and codex. Existing entries and unrelated keys are preserved; nothing is ever removed. */
export function grantFolderTrust(paths: readonly string[], config: TrustConfig = defaultTrustConfig()): void {
	const folders = [...new Set(paths)];
	if (folders.length === 0) return;
	grantWithRetry(
		config.lockDir,
		config.claudeJson,
		() => grantClaude(config.claudeJson, folders),
		() => claudeHasAll(config.claudeJson, folders),
	);
	grantWithRetry(
		config.lockDir,
		config.codexToml,
		() => grantCodex(config.codexToml, folders),
		() => codexMissing(config.codexToml, folders).length === 0,
	);
}
