import { describe, expect, it } from "vitest";
import { spawnMount } from "../packages/cli/src/commands/auto-run/host.ts";
import { createFakePty } from "./helpers/fake-pty.ts";

function setup() {
	const calls: string[] = [];
	const ensureInputs: Array<{ unixTerminalPath: string }> = [];
	const spawnCalls: Array<{ file: string; args: string[] | string; cwd: string | undefined }> = [];
	const term = createFakePty();
	const mount = spawnMount("claude", "/repo/.worktrees/topic", { PATH: "/usr/bin" }, {
		ensureSpawnHelper: (input) => {
			calls.push("ensure");
			ensureInputs.push(input);
			return null;
		},
		spawn: (file, args, options) => {
			calls.push("spawn");
			spawnCalls.push({ file, args, cwd: options.cwd });
			return term as never;
		},
	});
	return { calls, ensureInputs, spawnCalls, term, mount };
}

describe("auto-run host spawnMount", () => {
	it("repairs node-pty's spawn-helper before it spawns the mount", () => {
		const { calls, ensureInputs, spawnCalls } = setup();

		expect(calls).toEqual(["ensure", "spawn"]);
		expect(ensureInputs).toHaveLength(1);
		expect(
			ensureInputs[0]!.unixTerminalPath.replaceAll("\\", "/").endsWith("node-pty/lib/unixTerminal.js"),
		).toBe(true);
		expect(spawnCalls[0]!.file).toBe(process.execPath);
		expect(spawnCalls[0]!.args).toEqual(
			expect.arrayContaining(["collab", "mount", "claude", "--workspace", "/repo/.worktrees/topic"]),
		);
		expect(spawnCalls[0]!.cwd).toBe("/repo/.worktrees/topic");
	});

	it("forwards write, onData, onExit and kill to the spawned terminal", () => {
		const { term, mount } = setup();
		const data: string[] = [];
		const exits: Array<{ exitCode: number }> = [];

		mount.write("hello\r");
		mount.onData((chunk) => data.push(chunk));
		mount.onExit((e) => exits.push(e));
		term.emitData("output");
		term.emitExit(3);
		mount.kill("SIGTERM");

		expect(term.writes).toEqual(["hello\r"]);
		expect(data).toEqual(["output"]);
		expect(exits).toEqual([{ exitCode: 3 }]);
		expect(term.kills).toEqual(["SIGTERM"]);
	});
});
