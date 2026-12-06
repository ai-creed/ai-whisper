import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The removed agent's name may appear only in these tracked files (plus
// anything under docs/). Every other file imports it from removed-agent.ts.
const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const REMOVED_NAME = /ezio/i;

function gitLsFiles(...args: string[]): string[] {
	return execFileSync("git", ["ls-files", "-z", ...args], { cwd: REPO_ROOT, encoding: "utf8" })
		.split("\0")
		.filter((f) => f.length > 0);
}

const ALLOWLIST = [
	"CHANGELOG.md",
	"README.md",
	"packages/cli/README.md",
	"packages/shared/src/removed-agent.ts",
	"test/removed-agent-cli.test.ts",
	"test/removed-agent-migration.test.ts",
	"test/removed-agent-guard.test.ts",
	...gitLsFiles("test/fixtures/removed-agent"),
].sort();

function readUtf8(rel: string): string | undefined {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path.join(REPO_ROOT, rel)));
	} catch {
		return undefined;
	}
}

describe("removed agent name guard", () => {
	it("appears only in the allowlisted files outside docs/", () => {
		const matches = gitLsFiles()
			.filter((f) => !f.startsWith("docs/"))
			.filter((f) => {
				const text = readUtf8(f);
				return text !== undefined && REMOVED_NAME.test(text);
			})
			.sort();
		expect(matches).toEqual(ALLOWLIST);
	});
});
