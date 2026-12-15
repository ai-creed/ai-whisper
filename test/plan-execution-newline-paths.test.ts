import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { git, makeRepo, read, run } from "./helpers/plan-execution.ts";

/** Every path under dir (`.git` excluded), with each file's bytes. */
function listing(dir: string, prefix = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir).sort()) {
		if (name === ".git") continue;
		const p = join(dir, name);
		const rel = `${prefix}${name}`;
		if (statSync(p).isDirectory()) {
			out.push(`${rel}/`, ...listing(p, `${rel}/`));
		} else {
			out.push(`${rel}: ${read(p)}`);
		}
	}
	return out;
}

/**
 * Every script, from `cwd`, against a plan and spec reached by the given
 * relative paths: each must refuse with its setup code.
 */
function expectAllRefuse(cwd: string, plan: string, spec: string) {
	const calls: [string, string[], number][] = [
		["workspace", [plan], 2],
		["run-check", [plan, "final", "true"], 125],
		["task-brief", [plan, "3"], 2],
		["task-brief", [plan, "3", spec], 2],
		["task-brief", [plan, "3", plan], 2],
	];
	for (const out of [spec, plan]) {
		for (const opts of [[], ["--task", "3"], ["--checks", "final"]]) {
			calls.push(["review-package", [...opts, plan, "HEAD~1", "HEAD", out], 2]);
		}
	}
	for (const [script, args, code] of calls) {
		const r = run(script, ["-C", cwd, ...args], undefined, undefined, 10000);
		expect(r.status, `${script} ${args.join(" ")} from ${cwd}`).toBe(code);
	}
}

describe("paths holding a newline", () => {
	it.each([
		["one newline", "r\n"],
		["two newlines", "r\n\n"],
	])(
		"a repository whose name ends in %s is refused from its root, a subdirectory and a symlink",
		(_n, name) => {
			const parent = realpathSync(mkdtempSync(join(tmpdir(), "aiw-pe-nlr-")));
			// a sibling the truncated root would name
			mkdirSync(join(parent, "r"));
			writeFileSync(join(parent, "r", "keep.txt"), "sibling\n");
			const repo = makeRepo(undefined, join(parent, name));
			git(repo, "commit", "-q", "--allow-empty", "-m", "task");
			mkdirSync(join(repo, "sub"));
			symlinkSync(repo, join(parent, "link"));
			const before = listing(parent);
			const repoMsg = run("repo", [], repo);
			expect(repoMsg.status).toBe(2);
			expect(repoMsg.stdout).toBe("");
			expect(repoMsg.stderr).toContain(
				"paths containing a newline are not supported",
			);
			expectAllRefuse(repo, "docs/plan.md", "docs/spec.md");
			expectAllRefuse(join(repo, "sub"), "../docs/plan.md", "../docs/spec.md");
			expectAllRefuse(join(parent, "link"), "docs/plan.md", "docs/spec.md");
			expect(listing(parent)).toEqual(before);
		},
	);

	it("a plan under a directory whose name ends in a newline is refused, typed or through a symlink", () => {
		const repo = makeRepo();
		git(repo, "commit", "-q", "--allow-empty", "-m", "task");
		mkdirSync(join(repo, "docs", "x\n"));
		writeFileSync(
			join(repo, "docs", "x\n", "plan.md"),
			read(join(repo, "docs/plan.md")),
		);
		symlinkSync(join(repo, "docs", "x\n"), join(repo, "lnk"));
		mkdirSync(join(repo, "sub"));
		const before = listing(repo);
		expectAllRefuse(repo, "docs/x\n/plan.md", "docs/spec.md");
		expectAllRefuse(
			join(repo, "sub"),
			"../docs/x\n/plan.md",
			"../docs/spec.md",
		);
		expectAllRefuse(repo, "lnk/plan.md", "docs/spec.md");
		expect(listing(repo)).toEqual(before);
	});
});
