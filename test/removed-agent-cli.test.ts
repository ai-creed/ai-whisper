// The removed agent is rejected everywhere a user can name an agent, with one
// message. Runners are mocked so a rejected parse can never mount, tell,
// start or install anything for real.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	agentTypes,
	findRemovedRoleBinding,
	isRemovedAgentName,
	rejectRemovedAgent,
	relayTargets,
	REMOVED_AGENT_HALT_REASON,
	REMOVED_AGENT_MESSAGE,
	REMOVED_AGENT_NAME,
	RemovedAgentError,
	type AgentType,
} from "@ai-whisper/shared";

const mocks = vi.hoisted(() => ({
	runCollabMount: vi.fn(async () => {}),
	runCollabReconnect: vi.fn(async () => ({})),
	runCollabTell: vi.fn(async () => null),
	runWorkflowStart: vi.fn(async () => ({ workflowId: "wf" })),
	runSkillInstall: vi.fn(async () => ({ results: [], installedAt: [] as string[] })),
}));

vi.mock("../packages/cli/src/commands/collab/mount.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	runCollabMount: mocks.runCollabMount,
}));
vi.mock("../packages/cli/src/commands/collab/reconnect.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	runCollabReconnect: mocks.runCollabReconnect,
}));
vi.mock("../packages/cli/src/commands/collab/tell.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	runCollabTell: mocks.runCollabTell,
}));
vi.mock("../packages/cli/src/commands/workflow/start.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	runWorkflowStart: mocks.runWorkflowStart,
}));
vi.mock("../packages/cli/src/commands/skill/install.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	runSkillInstall: mocks.runSkillInstall,
}));

import { createCli } from "../packages/cli/src/create-cli.ts";
import {
	parseAgentArgument,
	parseCompanionAgentArg,
} from "../packages/cli/src/runtime/agent-argument.ts";

type TellModule = typeof import("../packages/cli/src/commands/collab/tell.ts");
type InstallModule = typeof import("../packages/cli/src/commands/skill/install.ts");

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Command = ReturnType<typeof createCli>;

/** exitOverride + captured stderr on every (sub)command. */
function prepareCli(cli: Command): string[] {
	const err: string[] = [];
	const walk = (c: Command) => {
		c.exitOverride();
		c.configureOutput({
			writeErr: (s: string) => err.push(s),
			writeOut: () => {},
		});
		c.commands.forEach(walk);
	};
	walk(cli);
	return err;
}

describe("removed-agent module", () => {
	it("spells the name, message and halt reason exactly", () => {
		expect(REMOVED_AGENT_NAME).toBe("ezio");
		expect(REMOVED_AGENT_MESSAGE).toBe(
			"ezio was removed in ai-whisper v0.20.0 (ai-ezio is sunset). Use claude, codex, cursor or agy.",
		);
		expect(REMOVED_AGENT_HALT_REASON).toBe(
			"ezio was removed in ai-whisper v0.20.0; start a new workflow with claude, codex, cursor or agy",
		);
	});

	it("matches the name case- and whitespace-insensitively", () => {
		expect(isRemovedAgentName(" EZIO ")).toBe(true);
		expect(isRemovedAgentName("claude")).toBe(false);
		expect(() => rejectRemovedAgent("Ezio")).toThrow(RemovedAgentError);
		expect(() => rejectRemovedAgent("Ezio")).toThrow(REMOVED_AGENT_MESSAGE);
		expect(() => rejectRemovedAgent("codex")).not.toThrow();
	});

	it("findRemovedRoleBinding returns the first unsupported role binding", () => {
		expect(
			findRemovedRoleBinding({ implementer: "claude", reviewer: "codex" }),
		).toBeNull();
		expect(
			findRemovedRoleBinding({ implementer: "ezio", reviewer: "gpt" }),
		).toEqual({ role: "implementer", value: "ezio" });
		expect(
			findRemovedRoleBinding({ implementer: "claude", reviewer: "gpt" }),
		).toEqual({ role: "reviewer", value: "gpt" });
	});

	it("agentTypes and relayTargets no longer list the removed agent", () => {
		expect(agentTypes).toEqual(["codex", "claude", "agy", "cursor"]);
		expect(relayTargets).toEqual(["codex", "claude", "agy", "cursor", "pull"]);
	});
});

describe("CLI rejects the removed agent at parse time", () => {
	beforeEach(() => {
		for (const fn of Object.values(mocks)) fn.mockClear();
	});

	it.each([
		[["collab", "mount", "ezio"]],
		[["collab", "reconnect", "ezio"]],
		[["collab", "tell", "--target", "ezio", "hi"]],
		[
			[
				"workflow",
				"start",
				"--type",
				"spec-driven-development",
				"--spec",
				"s.md",
				"--implementer",
				"ezio",
			],
		],
		[
			[
				"workflow",
				"start",
				"--type",
				"spec-driven-development",
				"--spec",
				"s.md",
				"--reviewer",
				"ezio",
			],
		],
		[["skill", "install", "--target", "ezio"]],
		[["auto-run", "start", "--spec", "s.md", "--name", "n", "--implementer", "ezio"]],
		[["auto-run", "start", "--spec", "s.md", "--name", "n", "--reviewer", "EZIO"]],
	])("whisper %j", async (argv) => {
		const cli = createCli();
		const err = prepareCli(cli);
		await expect(cli.parseAsync(["node", "whisper", ...argv])).rejects.toBeTruthy();
		expect(err.join("")).toContain(REMOVED_AGENT_MESSAGE);
		for (const fn of Object.values(mocks)) expect(fn).not.toHaveBeenCalled();
	});

	it.each(["EZIO", "Ezio", " ezio "])(
		"parseAgentArgument rejects %j",
		(value) => {
			expect(() => parseAgentArgument(value)).toThrow(REMOVED_AGENT_MESSAGE);
		},
	);

	it("auto-run start keeps the choices error for other unknown agents", async () => {
		const cli = createCli();
		const err = prepareCli(cli);
		await expect(
			cli.parseAsync([
				"node", "whisper", "auto-run", "start", "--spec", "s.md", "--name", "n", "--implementer", "gpt",
			]),
		).rejects.toBeTruthy();
		expect(err.join("")).toContain("Allowed choices are claude, codex.");
		expect(err.join("")).not.toContain(REMOVED_AGENT_MESSAGE);
	});

	it("parseAgentArgument returns other names unchanged", () => {
		expect(parseAgentArgument("gpt")).toBe("gpt");
	});
});

describe("runners reject the removed agent for API callers", () => {
	let prevHome: string | undefined;
	let prevXdg: string | undefined;
	let home: string;
	let xdg: string;

	beforeEach(() => {
		prevHome = process.env.HOME;
		prevXdg = process.env.XDG_CONFIG_HOME;
		const root = mkdtempSync(join(tmpdir(), "aiw-removed-agent-"));
		home = join(root, "home");
		xdg = join(root, "xdg");
		process.env.HOME = home;
		process.env.XDG_CONFIG_HOME = xdg;
	});

	afterEach(() => {
		if (prevHome === undefined) delete process.env.HOME;
		else process.env.HOME = prevHome;
		if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = prevXdg;
	});

	it("runCollabTell rejects the removed agent", async () => {
		const { runCollabTell } = await vi.importActual<TellModule>(
			"../packages/cli/src/commands/collab/tell.ts",
		);
		await expect(
			runCollabTell({
				cwd: home,
				target: "ezio" as AgentType,
				instruction: "hi",
				artifactPaths: [],
				now: "2026-12-06T00:00:00Z",
			}),
		).rejects.toThrow(REMOVED_AGENT_MESSAGE);
	});

	it("runSkillInstall rejects the removed agent", async () => {
		const { runSkillInstall } = await vi.importActual<InstallModule>(
			"../packages/cli/src/commands/skill/install.ts",
		);
		await expect(
			runSkillInstall({ target: "ezio" as AgentType }),
		).rejects.toThrow(REMOVED_AGENT_MESSAGE);
	});

	it("runSkillInstall --target all installs into exactly four agent dirs", async () => {
		const { runSkillInstall } = await vi.importActual<InstallModule>(
			"../packages/cli/src/commands/skill/install.ts",
		);
		const result = await runSkillInstall({
			target: "all",
			bundledSkillsDir: join(repoRoot, "packages/cli/skills"),
		});
		const targets = new Set(result.results.map((r) => r.target));
		expect([...targets].sort()).toEqual(["agy", "claude", "codex", "cursor"]);
		for (const dir of [
			join(home, ".claude", "skills"),
			join(home, ".codex", "skills"),
			join(home, ".cursor", "skills"),
			join(home, ".gemini", "config", "skills"),
		]) {
			expect(readdirSync(dir).length).toBeGreaterThan(0);
		}
		expect(existsSync(join(xdg, "ai-ezio"))).toBe(false);
	});
});

describe("companion-agent rejects the removed agent", () => {
	it("parseCompanionAgentArg throws the removal message", () => {
		expect(() => parseCompanionAgentArg("ezio")).toThrow(RemovedAgentError);
		expect(() => parseCompanionAgentArg("ezio")).toThrow(REMOVED_AGENT_MESSAGE);
	});

	it("the entry point exits non-zero with the removal message", () => {
		const result = spawnSync(
			process.execPath,
			["--import", "tsx", "packages/cli/src/bin/companion-agent.ts", "ezio"],
			{
				cwd: repoRoot,
				env: { ...process.env, AI_WHISPER_BROKER_SQLITE: "" },
				encoding: "utf8",
			},
		);
		expect(result.status).not.toBe(0);
		expect(result.stderr).toContain(REMOVED_AGENT_MESSAGE);
	});
});
