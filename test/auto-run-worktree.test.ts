import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	prepareWorktree,
	resolveSpec,
	validateRunName,
} from "../packages/cli/src/auto-run/worktree.ts";

const dirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function sha(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function makeRepo(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "aiw-auto-wt-")));
	dirs.push(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.name", "test");
	git(dir, "config", "user.email", "test@example.com");
	git(dir, "config", "commit.gpgsign", "false");
	writeFileSync(join(dir, ".gitignore"), ".worktrees/\n");
	writeFileSync(join(dir, "README.md"), "hello\n");
	git(dir, "add", ".");
	git(dir, "commit", "-q", "-m", "init");
	return dir;
}

function commitSpec(repo: string, rel: string, text: string): void {
	mkdirSync(join(repo, rel, ".."), { recursive: true });
	writeFileSync(join(repo, rel), text);
	git(repo, "add", rel);
	git(repo, "commit", "-q", "-m", `add ${rel}`);
}

function snapshot(repo: string) {
	return {
		status: git(repo, "status", "--porcelain"),
		head: git(repo, "rev-parse", "HEAD"),
	};
}

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("validateRunName", () => {
	it("refuses names that are not safe path segments", () => {
		for (const bad of ["../x", "Has Space", "UPPER", "", "-lead", "a/b"]) {
			expect(() => validateRunName(bad)).toThrow();
		}
		expect(() => validateRunName("ok-name-1")).not.toThrow();
		expect(() => validateRunName("a".repeat(64))).toThrow();
	});
});

describe("resolveSpec", () => {
	it("accepts absolute, relative and @-prefixed paths and returns a repo-relative path", () => {
		const repo = makeRepo();
		commitSpec(repo, "docs/spec.md", "version 1");
		const sub = join(repo, "docs");
		const abs = resolveSpec({ cwd: repo, spec: join(repo, "docs/spec.md") });
		const rel = resolveSpec({ cwd: repo, spec: "docs/spec.md" });
		const at = resolveSpec({ cwd: sub, spec: "@spec.md" });
		for (const r of [abs, rel, at]) {
			expect(realpathSync(r.repoRoot)).toBe(realpathSync(repo));
			expect(r.specPath).toBe("docs/spec.md");
			expect(r.bytes.toString()).toBe("version 1");
			expect(r.sha256).toBe(sha("version 1"));
		}
	});

	it("refuses a path outside the repo, a missing file and a directory", () => {
		const repo = makeRepo();
		const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), "aiw-out-")));
		dirs.push(outsideDir);
		const outside = join(outsideDir, "spec.md");
		writeFileSync(outside, "x");
		expect(() => resolveSpec({ cwd: repo, spec: outside })).toThrow(outside);
		expect(() => resolveSpec({ cwd: repo, spec: "nope.md" })).toThrow(
			join(repo, "nope.md"),
		);
		mkdirSync(join(repo, "adir"));
		expect(() => resolveSpec({ cwd: repo, spec: "adir" })).toThrow(
			join(repo, "adir"),
		);
	});
});

describe("prepareWorktree", () => {
	function input(repo: string, specPath: string, text: string) {
		return {
			repoRoot: repo,
			name: "run1",
			branch: "auto-run/run1",
			base: "main",
			specPath,
			specBytes: Buffer.from(text),
		};
	}

	it("refuses when the worktree folder exists", () => {
		const repo = makeRepo();
		commitSpec(repo, "spec.md", "version 1");
		mkdirSync(join(repo, ".worktrees", "run1"), { recursive: true });
		const before = snapshot(repo);
		expect(() => prepareWorktree(input(repo, "spec.md", "version 1"))).toThrow(
			/run1/,
		);
		expect(snapshot(repo)).toEqual(before);
	});

	it("refuses when the branch exists", () => {
		const repo = makeRepo();
		commitSpec(repo, "spec.md", "version 1");
		git(repo, "branch", "auto-run/run1");
		const before = snapshot(repo);
		expect(() => prepareWorktree(input(repo, "spec.md", "version 1"))).toThrow(
			/auto-run\/run1/,
		);
		expect(existsSync(join(repo, ".worktrees", "run1"))).toBe(false);
		expect(snapshot(repo)).toEqual(before);
	});

	it("commits nothing when the base already holds identical bytes", () => {
		const repo = makeRepo();
		commitSpec(repo, "docs/spec.md", "version 1");
		const before = snapshot(repo);
		const result = prepareWorktree(input(repo, "docs/spec.md", "version 1"));
		expect(result.specCommitted).toBe(false);
		expect(git(repo, "rev-parse", "auto-run/run1")).toBe(result.baseCommit);
		expect(result.baseCommit).toBe(before.head);
		expect(realpathSync(result.worktree)).toBe(
			realpathSync(join(repo, ".worktrees", "run1")),
		);
		expect(snapshot(repo)).toEqual(before);
	});

	it("copies and commits a spec the base does not contain", () => {
		const repo = makeRepo();
		const before = snapshot(repo);
		const result = prepareWorktree(input(repo, "docs/new.md", "fresh"));
		expect(result.specCommitted).toBe(true);
		expect(result.baseCommit).toBe(before.head);
		expect(readFileSync(join(result.worktree, "docs/new.md"), "utf8")).toBe(
			"fresh",
		);
		expect(git(result.worktree, "log", "-1", "--format=%s")).toBe(
			"docs(spec): docs/new.md for auto-run run1",
		);
		expect(git(result.worktree, "status", "--porcelain")).toBe("");
		expect(git(repo, "rev-parse", "auto-run/run1")).not.toBe(result.baseCommit);
		expect(snapshot(repo)).toEqual(before);
	});

	it("replaces an older revision held by the base", () => {
		const repo = makeRepo();
		commitSpec(repo, "spec.md", "version 1");
		writeFileSync(join(repo, "spec.md"), "version 2");
		const before = snapshot(repo);
		expect(before.status).toContain("spec.md");
		const result = prepareWorktree(input(repo, "spec.md", "version 2"));
		expect(result.specCommitted).toBe(true);
		const text = readFileSync(join(result.worktree, "spec.md"));
		expect(sha(text.toString())).toBe(sha("version 2"));
		expect(snapshot(repo)).toEqual(before);
		expect(readFileSync(join(repo, "spec.md"), "utf8")).toBe("version 2");
	});
});
