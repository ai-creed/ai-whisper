import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCli } from "../packages/cli/src/create-cli.ts";
import {
	kept,
	removeFixtureDirs,
	seed,
	type Seeded,
} from "./helpers/auto-run-remove-fixture.ts";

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
	const logSpy = vi
		.spyOn(console, "log")
		.mockImplementation((...parts: unknown[]) => {
			out += `${parts.join(" ")}\n`;
		});
	const errorSpy = vi
		.spyOn(console, "error")
		.mockImplementation((...parts: unknown[]) => {
			err += `${parts.join(" ")}\n`;
		});
	const writeSpy = vi
		.spyOn(process.stdout, "write")
		.mockImplementation((chunk: unknown) => {
			out += String(chunk);
			return true;
		});
	const errWriteSpy = vi
		.spyOn(process.stderr, "write")
		.mockImplementation((chunk: unknown) => {
			err += String(chunk);
			return true;
		});
	try {
		await createCli().parseAsync(["node", "whisper", "auto-run", ...args]);
		return { out, err, exitCode: Number(process.exitCode ?? 0) };
	} finally {
		logSpy.mockRestore();
		errorSpy.mockRestore();
		writeSpy.mockRestore();
		errWriteSpy.mockRestore();
		process.exitCode = previousExitCode;
	}
}

describe("whisper auto-run remove", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;
	let s: Seeded;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "aiw-rm-cli-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
		s = seed({ cli: true });
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
		removeFixtureDirs();
	});

	it("prints the removed line", async () => {
		expect(await runCli("remove", s.name, "--expect-head", s.head)).toEqual({
			out: `Removed auto-run ${s.name}: worktree ${s.wt}, branch ${s.branch}.\n`,
			err: "",
			exitCode: 0,
		});
		expect(existsSync(s.wt)).toBe(false);
	});

	it("--json prints exactly the four fields on one line", async () => {
		expect(
			(await runCli("remove", s.name, "--expect-head", s.head, "--json")).out,
		).toBe(
			`{"schemaVersion":1,"id":"${s.runId}","name":"${s.name}","removed":true}\n`,
		);
	});

	it("--pretty indents the same object", async () => {
		const { out } = await runCli(
			"remove",
			s.name,
			"--expect-head",
			s.head,
			"--json",
			"--pretty",
		);
		expect(out).toBe(
			`${JSON.stringify({ schemaVersion: 1, id: s.runId, name: s.name, removed: true }, null, "\t")}\n`,
		);
	});

	it("--pretty without --json exits 1 and removes nothing", async () => {
		const r = await runCli(
			"remove",
			s.name,
			"--expect-head",
			s.head,
			"--pretty",
		);
		expect(r.exitCode).toBe(1);
		expect(r.out).toBe("");
		expect(r.err).toContain("--pretty only works with --json");
		kept(s);
	});

	it("resolves the run by name and by id", async () => {
		const other = seed({ cli: true });
		expect(
			(await runCli("remove", other.runId, "--expect-head", other.head))
				.exitCode,
		).toBe(0);
		expect(existsSync(other.wt)).toBe(false);
		expect(
			(await runCli("remove", s.name, "--expect-head", s.head)).exitCode,
		).toBe(0);
	});

	it("a refusal prints the reason on stderr, nothing on stdout, exit 3", async () => {
		expect(
			await runCli("remove", "nope", "--expect-head", s.head, "--json"),
		).toEqual({
			out: "",
			err: "No auto-run named nope.\n",
			exitCode: 3,
		});
		writeFileSync(path.join(s.wt, "new.txt"), "x");
		const r = await runCli("remove", s.name, "--expect-head", s.head);
		expect(r.exitCode).toBe(3);
		expect(r.out).toBe("");
		expect(r.err).toContain("new.txt");
		kept(s);
	});

	it("an error exits 1 with the message on stderr", async () => {
		expect(await runCli("remove", s.name, "--expect-head", "main")).toEqual({
			out: "",
			err: "--expect-head must be a full commit id (40 or 64 hex characters).\n",
			exitCode: 1,
		});
	});

	it("without --expect-head fails as commander does and removes nothing", async () => {
		const exit = vi.spyOn(process, "exit").mockImplementation(() => {
			throw new Error("exit");
		});
		await expect(runCli("remove", s.name)).rejects.toThrow("exit");
		expect(exit).toHaveBeenCalledWith(1);
		exit.mockRestore();
		kept(s);
	});
});
