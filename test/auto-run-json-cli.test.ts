import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendRunEvent, writeRunRecord, type RunRecord } from "../packages/cli/src/auto-run/run-store.ts";
import { createCli } from "../packages/cli/src/create-cli.ts";

interface CliResult {
	out: string;
	err: string;
	exitCode: number;
}

async function runCli(...args: string[]): Promise<CliResult> {
	const previousExitCode = process.exitCode;
	process.exitCode = undefined;
	let out = "";
	let err = "";
	const logSpy = vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
		out += `${parts.join(" ")}\n`;
	});
	const errorSpy = vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
		err += `${parts.join(" ")}\n`;
	});
	const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
		out += String(chunk);
		return true;
	});
	try {
		await createCli().parseAsync(["node", "whisper", "auto-run", ...args]);
		return { out, err, exitCode: Number(process.exitCode ?? 0) };
	} finally {
		logSpy.mockRestore();
		errorSpy.mockRestore();
		writeSpy.mockRestore();
		process.exitCode = previousExitCode;
	}
}

function seedRun(over: Partial<RunRecord> = {}): void {
	const runId = "ar_20261129120000_0a1";
	const record: RunRecord = {
		runId,
		name: "broken",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/broken",
		branch: "feat/broken",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: "2026-11-29T12:00:00.000Z",
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: null,
		...over,
	};
	writeRunRecord(record);
	appendRunEvent(runId, {
		at: "2026-11-29T12:00:00.000Z",
		type: "setup_failed",
		detail: "pnpm install exited 1",
	});
}

describe("auto-run list flags", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-json-cli-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	it("list --json with no runs", async () => {
		expect(await runCli("list", "--json")).toEqual({
			out: '{"schemaVersion":1,"runs":[]}\n',
			err: "",
			exitCode: 0,
		});
	});

	it("list --json and --pretty carry the same data", async () => {
		seedRun();
		const compact = await runCli("list", "--json");
		const pretty = await runCli("list", "--json", "--pretty");
		expect(JSON.parse(pretty.out)).toEqual(JSON.parse(compact.out));
		expect(pretty.out.split("\n").length).toBeGreaterThan(2);
		expect(compact.exitCode).toBe(0);
		expect(pretty.exitCode).toBe(0);
	});

	it("list without flags keeps its text", async () => {
		expect(await runCli("list")).toEqual({ out: "No auto-runs.\n", err: "", exitCode: 0 });
	});

	it.each([[["list", "--json"]], [["list"]]])(
		"%j fails with nothing on stdout when the database cannot be read",
		async (args) => {
			// A run with a workflowId is what makes the reader open the database.
			seedRun({ workflowId: "w-1" });
			writeFileSync(path.join(root, "state.db"), "not a database");
			const result = await runCli(...args);
			expect(result.out).toBe("");
			expect(result.err).not.toBe("");
			expect(result.exitCode).toBe(1);
		},
	);

	it("list --pretty without --json is refused", async () => {
		const result = await runCli("list", "--pretty");
		expect(result.out).toBe("");
		expect(result.err).toContain("--pretty");
		expect(result.err).toContain("--json");
		expect(result.exitCode).toBe(1);
	});
});
