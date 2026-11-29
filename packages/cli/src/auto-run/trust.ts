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

function codexMissing(path: string, folders: readonly string[]): string[] {
	const lines = new Set(readCodex(path).split("\n").map((line) => line.trim()));
	return folders.filter((folder) => !lines.has(codexHeader(folder)));
}

function grantCodex(path: string, folders: readonly string[]): void {
	const missing = codexMissing(path, folders);
	if (missing.length === 0) return;
	let text = readCodex(path);
	for (const folder of missing) {
		text = `${text.length > 0 && !text.endsWith("\n") ? `${text}\n` : text}\n${codexHeader(folder)}\ntrust_level = "trusted"\n`;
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
