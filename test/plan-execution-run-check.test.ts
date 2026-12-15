import {
	chmodSync,
	existsSync,
	mkdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	git,
	makeRepo,
	read,
	run,
	taskRepo,
} from "./helpers/plan-execution.ts";

describe("run-check script", () => {
	it("run-check appends output and exit code", () => {
		const { repo, ws } = taskRepo();
		const ok = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			"echo CHECK-ONE",
		]);
		expect(ok.status).toBe(0);
		const bad = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			"echo CHECK-TWO >&2; exit 7",
		]);
		expect(bad.status).toBe(7);
		expect(bad.stdout).toContain("check exit 7: echo CHECK-TWO >&2; exit 7");
		expect(read(join(ws, "task-3-checks.log"))).toBe(
			"=== check: echo CHECK-ONE ===\nCHECK-ONE\n=== exit: 0 ===\n" +
				"=== check: echo CHECK-TWO >&2; exit 7 ===\nCHECK-TWO\n=== exit: 7 ===\n",
		);
	});

	it("labels pick the log file and a bad label is refused", () => {
		const { repo, ws } = taskRepo();
		for (const label of ["baseline", "final", "fix"]) {
			expect(
				run("run-check", ["-C", repo, "docs/plan.md", label, "true"]).status,
			).toBe(0);
			expect(existsSync(join(ws, `${label}-checks.log`))).toBe(true);
		}
		expect(
			run("run-check", ["-C", repo, "docs/plan.md", "nonsense", "true"]).status,
		).toBe(125);
		expect(existsSync(join(ws, "nonsense-checks.log"))).toBe(false);
		expect(run("run-check", ["-C", repo, "docs/plan.md", "3"]).status).toBe(
			125,
		);
	});

	it("an interrupted run leaves its check line with no exit line", () => {
		const { repo, ws } = taskRepo();
		const log = join(ws, "task-3-checks.log");
		// The command kills the run-check process that started it, partway.
		const cut = "echo PARTIAL-OUT; kill -TERM $PPID; sleep 5";
		const r = run("run-check", ["-C", repo, "docs/plan.md", "3", cut]);
		expect(r.status).not.toBe(0);
		expect(read(log)).toBe(`=== check: ${cut} ===\n`);
		expect(
			run("run-check", ["-C", repo, "docs/plan.md", "3", "echo AGAIN"]).status,
		).toBe(0);
		expect(read(log)).toBe(
			`=== check: ${cut} ===\n` +
				"=== check: echo AGAIN ===\nAGAIN\n=== exit: 0 ===\n",
		);
	});

	it("the command reads end-of-file from stdin", () => {
		const { repo, ws } = taskRepo();
		const r = run(
			"run-check",
			["-C", repo, "docs/plan.md", "3", "cat; echo READ-DONE"],
			undefined,
			"STDIN-LEAK\n",
		);
		expect(r.status).toBe(0);
		expect(read(join(ws, "task-3-checks.log"))).toBe(
			"=== check: cat; echo READ-DONE ===\nREAD-DONE\n=== exit: 0 ===\n",
		);
	});

	it("a workspace that cannot be created is one prompt setup error", () => {
		const repo = makeRepo();
		git(repo, "commit", "-q", "--allow-empty", "-m", "task");
		writeFileSync(join(repo, ".ai-whisper"), "a file, not a directory\n");
		const started = Date.now();
		const calls: [string, string[], number][] = [
			["workspace", ["docs/plan.md"], 1],
			["run-check", ["docs/plan.md", "final", "touch RAN"], 125],
			["task-brief", ["docs/plan.md", "3"], 2],
			["review-package", ["docs/plan.md", "HEAD~1", "HEAD"], 2],
		];
		for (const [script, args, code] of calls) {
			const r = run(script, ["-C", repo, ...args], undefined, undefined, 3000);
			expect(r.status, script).toBe(code);
			expect(r.stderr, script).toContain(
				"workspace: cannot create the workspace directory",
			);
			expect(r.stderr.trim().split("\n").length, script).toBeLessThanOrEqual(2);
		}
		expect(Date.now() - started).toBeLessThan(8000);
		expect(existsSync(join(repo, "RAN"))).toBe(false);
	});

	it("a log that cannot be written is a setup error, before or after the command", () => {
		const { repo, ws } = taskRepo();
		const log = join(ws, "task-3-checks.log");
		mkdirSync(log);
		const before = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			"touch RAN",
		]);
		expect(before.status).toBe(125);
		expect(before.stderr).toContain("run-check:");
		expect(existsSync(join(repo, "RAN"))).toBe(false);
		rmSync(log, { recursive: true });
		// the command runs and exits 0, but its result cannot be appended
		const after = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			`rm -f '${log}'; mkdir '${log}'; touch RAN`,
		]);
		expect(after.status).toBe(125);
		expect(after.stderr).toMatch(/run-check: .*exited 0.*not saved/);
		expect(existsSync(join(repo, "RAN"))).toBe(true);
	});

	it("output that cannot be copied into the log is a setup error with no exit line", () => {
		const { repo, ws } = taskRepo();
		const cmd = `printf "PAY%s\\n" LOAD; mv '${ws}'/.run-check.* saved-output`;
		const r = run("run-check", ["-C", repo, "docs/plan.md", "final", cmd]);
		expect(r.status).toBe(125);
		expect(r.stderr).toMatch(/run-check: .*exited 0.*not saved/);
		expect(read(join(ws, "final-checks.log"))).toBe(`=== check: ${cmd} ===\n`);
		expect(read(join(repo, "saved-output"))).toBe("PAYLOAD\n");
	});

	// File modes do not bind root, so the workspace stays writable there.
	it.skipIf(process.getuid?.() === 0)(
		"a workspace with no room for a temporary file is a setup error",
		() => {
			const { repo, ws } = taskRepo();
			chmodSync(ws, 0o555);
			try {
				const r = run("run-check", [
					"-C",
					repo,
					"docs/plan.md",
					"3",
					"touch RAN",
				]);
				expect(r.status).toBe(125);
				expect(existsSync(join(repo, "RAN"))).toBe(false);
			} finally {
				chmodSync(ws, 0o755);
			}
		},
	);
});
