import { execFile } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultTrustConfig, grantFolderTrust, type TrustConfig } from "../packages/cli/src/auto-run/trust.ts";

const execFileAsync = promisify(execFile);

let root: string;
let config: TrustConfig;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "auto-run-trust-"));
	config = {
		claudeJson: join(root, "claude.json"),
		codexToml: join(root, "codex", "config.toml"),
		lockDir: join(root, "locks"),
	};
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

interface ClaudeFile {
	projects: Record<string, Record<string, unknown>>;
	[key: string]: unknown;
}

const readClaude = (): ClaudeFile => JSON.parse(readFileSync(config.claudeJson, "utf8")) as ClaudeFile;

describe("defaultTrustConfig", () => {
	it("points at the real provider configs and the state-root lock dir", () => {
		const cfg = defaultTrustConfig();
		expect(cfg.claudeJson).toBe(join(homedir(), ".claude.json"));
		expect(cfg.codexToml).toBe(join(homedir(), ".codex", "config.toml"));
		expect(cfg.lockDir.endsWith(join("locks"))).toBe(true);
	});
});

describe("grantFolderTrust", () => {
	it("adds a claude project entry and keeps existing projects and keys", () => {
		writeFileSync(
			config.claudeJson,
			JSON.stringify({ theme: "dark", projects: { "/old": { hasTrustDialogAccepted: true, allowedTools: ["x"] } } }),
		);
		grantFolderTrust(["/new"], config);
		const cfg = readClaude();
		expect(cfg.theme).toBe("dark");
		expect(cfg.projects["/old"]).toEqual({ hasTrustDialogAccepted: true, allowedTools: ["x"] });
		expect(cfg.projects["/new"]).toEqual({ hasTrustDialogAccepted: true });
	});

	it("sets hasTrustDialogAccepted on an existing entry that had it false", () => {
		writeFileSync(config.claudeJson, JSON.stringify({ projects: { "/p": { hasTrustDialogAccepted: false, keep: 1 } } }));
		grantFolderTrust(["/p"], config);
		expect(readClaude().projects["/p"]).toEqual({ hasTrustDialogAccepted: true, keep: 1 });
	});

	it("appends a codex table once and does not duplicate it on a second call", () => {
		mkdirSync(join(root, "codex"), { recursive: true });
		writeFileSync(config.codexToml, 'model = "x"\n');
		grantFolderTrust(["/p"], config);
		grantFolderTrust(["/p"], config);
		const text = readFileSync(config.codexToml, "utf8");
		expect(text).toContain('model = "x"');
		expect(text.split('[projects."/p"]').length - 1).toBe(1);
		expect(text).toContain('trust_level = "trusted"');
	});

	describe("existing codex project table", () => {
		const seed = (text: string): void => {
			mkdirSync(join(root, "codex"), { recursive: true });
			writeFileSync(config.codexToml, text);
		};
		const read = (): string => readFileSync(config.codexToml, "utf8");

		it("turns an untrusted table into a trusted one and leaves the rest byte-identical", () => {
			seed('model = "x"\n\n[projects."/p"]\ntrust_level = "untrusted"\nnote = 1\n\n[projects."/q"]\ntrust_level = "untrusted"\n');
			grantFolderTrust(["/p"], config);
			expect(read()).toBe('model = "x"\n\n[projects."/p"]\ntrust_level = "trusted"\nnote = 1\n\n[projects."/q"]\ntrust_level = "untrusted"\n');
		});

		it("does not rewrite a table that is already trusted", () => {
			const text = '[projects."/p"]\ntrust_level = "trusted"  # mine\n';
			seed(text);
			const old = new Date(Date.now() - 60_000);
			utimesSync(config.codexToml, old, old);
			grantFolderTrust(["/p"], config);
			expect(read()).toBe(text);
			expect(statSync(config.codexToml).mtimeMs).toBe(old.getTime());
		});

		it("adds trust_level to a table that has none", () => {
			seed('[projects."/p"]\nother = true\n\n[projects."/q"]\ntrust_level = "untrusted"\n');
			grantFolderTrust(["/p"], config);
			expect(read()).toBe('[projects."/p"]\ntrust_level = "trusted"\nother = true\n\n[projects."/q"]\ntrust_level = "untrusted"\n');
		});

		it("reads past a multi-line array whose continuation lines start with [ to the table's trust_level", () => {
			const before = '[projects."/p"]\npaths = [\n  ["a", "b"],\n  [ "c" ], # ] not the end\n  "]",\n]\n';
			seed(`${before}trust_level = "untrusted"\n\n[projects."/q"]\ntrust_level = "untrusted"\n`);
			grantFolderTrust(["/p"], config);
			expect(read()).toBe(`${before}trust_level = "trusted"\n\n[projects."/q"]\ntrust_level = "untrusted"\n`);
		});

		it("does not take a [ line inside a multi-line string for a table header", () => {
			const before = "[projects.\"/p\"]\nnote = '''\n[projects.\"/q\"]\ntrust_level = \"trusted\"\n'''\n";
			seed(`${before}trust_level = "untrusted"\n`);
			grantFolderTrust(["/p"], config);
			expect(read()).toBe(`${before}trust_level = "trusted"\n`);
		});

		/** The file's table headers: a duplicate project table would show up as a second one. */
		const headers = (text: string): string[] => text.split("\n").filter((line) => line.trim().startsWith("["));

		for (const [label, header] of [
			["a trailing comment", '[projects."/work/topic"] # operator comment'],
			["whitespace inside the brackets", '[ projects . "/work/topic" ]'],
			["a literal-quoted key", "[projects.'/work/topic']"],
			["an escaped character in the basic-quoted key", '[projects."\\u002Fwork/topic"]'],
		] as const) {
			it(`updates the existing table whose header has ${label} instead of adding a second one`, () => {
				seed(`model = "x"\n\n${header}\ntrust_level = "untrusted"\nnote = 1\n`);
				grantFolderTrust(["/work/topic"], config);
				expect(read()).toBe(`model = "x"\n\n${header}\ntrust_level = "trusted"\nnote = 1\n`);
				expect(headers(read())).toEqual([header]);
			});
		}

		it("does not take a header for another folder, or a nested table, for the folder's table", () => {
			seed('[projects."/work/topic/sub"]\ntrust_level = "untrusted"\n\n[projects."/work/topic".extra]\nx = 1\n');
			grantFolderTrust(["/work/topic"], config);
			expect(read()).toBe(
				'[projects."/work/topic/sub"]\ntrust_level = "untrusted"\n\n[projects."/work/topic".extra]\nx = 1\n\n[projects."/work/topic"]\ntrust_level = "trusted"\n',
			);
		});

		it("keeps a CRLF file's line endings when it replaces, inserts or appends, with one table per folder", () => {
			const crlf = (text: string): string => text.replace(/\n/g, "\r\n");
			seed(crlf('model = "x"\n\n[projects."/a"] \ntrust_level = "untrusted"\n\n[projects."/b"]\nnote = 1\n'));
			grantFolderTrust(["/a", "/b", "/c"], config);
			expect(read()).toBe(
				crlf(
					'model = "x"\n\n[projects."/a"] \ntrust_level = "trusted"\n\n[projects."/b"]\ntrust_level = "trusted"\nnote = 1\n\n[projects."/c"]\ntrust_level = "trusted"\n',
				),
			);
			expect(read()).not.toMatch(/[^\r]\n/);
			grantFolderTrust(["/a", "/b", "/c"], config);
			expect(headers(read()).map((h) => h.trim())).toEqual(['[projects."/a"]', '[projects."/b"]', '[projects."/c"]']);
		});

		it("does not throw on a \\U escape beyond Unicode in a header, and treats it as no match", () => {
			seed('[projects."\\U00110000"]\ntrust_level = "untrusted"\n');
			expect(() => grantFolderTrust(["/p"], config)).not.toThrow();
			expect(read()).toBe('[projects."\\U00110000"]\ntrust_level = "untrusted"\n\n[projects."/p"]\ntrust_level = "trusted"\n');
		});

		it("still ends the table body at a [[array-of-tables]] header", () => {
			seed('[projects."/p"]\nother = true\n\n[[profiles]]\ntrust_level = "untrusted"\n');
			grantFolderTrust(["/p"], config);
			expect(read()).toBe('[projects."/p"]\ntrust_level = "trusted"\nother = true\n\n[[profiles]]\ntrust_level = "untrusted"\n');
		});
	});

	it("creates both files when they do not exist", () => {
		grantFolderTrust(["/p"], config);
		expect(readClaude().projects["/p"]).toEqual({ hasTrustDialogAccepted: true });
		expect(readFileSync(config.codexToml, "utf8")).toContain('[projects."/p"]');
		expect(existsSync(join(config.lockDir, "trust.lock"))).toBe(false);
	});

	it("breaks a lock older than 30 seconds", () => {
		const lock = join(config.lockDir, "trust.lock");
		mkdirSync(lock, { recursive: true });
		const old = new Date(Date.now() - 60_000);
		utimesSync(lock, old, old);
		grantFolderTrust(["/p"], config);
		expect(readClaude().projects["/p"]).toBeDefined();
		expect(existsSync(lock)).toBe(false);
	});

	it("keeps the mode of existing config files and creates new ones 0600", () => {
		mkdirSync(join(root, "codex"), { recursive: true });
		writeFileSync(config.claudeJson, "{}", { mode: 0o600 });
		writeFileSync(config.codexToml, 'model = "x"\n', { mode: 0o640 });
		grantFolderTrust(["/p"], config);
		expect(statSync(config.claudeJson).mode & 0o777).toBe(0o600);
		expect(statSync(config.codexToml).mode & 0o777).toBe(0o640);

		const fresh: TrustConfig = { ...config, claudeJson: join(root, "new.json"), codexToml: join(root, "new", "c.toml") };
		grantFolderTrust(["/p"], fresh);
		expect(statSync(fresh.claudeJson).mode & 0o777).toBe(0o600);
		expect(statSync(fresh.codexToml).mode & 0o777).toBe(0o600);
	});

	it("writes through a symlinked config and leaves the link in place", () => {
		const real = join(root, "dotfiles");
		mkdirSync(real);
		mkdirSync(join(root, "codex"), { recursive: true });
		writeFileSync(join(real, "claude.json"), "{}");
		writeFileSync(join(real, "config.toml"), "");
		symlinkSync(join(real, "claude.json"), config.claudeJson);
		symlinkSync(join(real, "config.toml"), config.codexToml);
		grantFolderTrust(["/p"], config);
		expect(lstatSync(config.claudeJson).isSymbolicLink()).toBe(true);
		expect(lstatSync(config.codexToml).isSymbolicLink()).toBe(true);
		expect(readFileSync(join(real, "claude.json"), "utf8")).toContain('"/p"');
		expect(readFileSync(join(real, "config.toml"), "utf8")).toContain('[projects."/p"]');
	});

	it("ten concurrent grants for ten paths all land", async () => {
		const child = join(import.meta.dirname, "fixtures", "auto-run", "grant-trust-child.ts");
		const tsx = join(import.meta.dirname, "..", "node_modules", ".bin", "tsx");
		const folders = Array.from({ length: 10 }, (_, i) => `/work/tree-${i}`);
		await Promise.all(
			folders.map((folder) =>
				execFileAsync(process.execPath, ["--import", "tsx", child, config.claudeJson, config.codexToml, config.lockDir, folder], {
					env: { ...process.env, PATH: `${join(tsx, "..")}:${process.env.PATH ?? ""}` },
				}),
			),
		);
		const claude = readClaude();
		const codex = readFileSync(config.codexToml, "utf8");
		for (const folder of folders) {
			expect(claude.projects[folder]?.hasTrustDialogAccepted).toBe(true);
			expect(codex).toContain(`[projects."${folder}"]`);
		}
	}, 60_000);
});
