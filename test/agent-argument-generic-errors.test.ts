// Unknown (non-removed) agent names keep today's generic errors. Nothing is
// mocked here: every case runs the real validation layer. The removed-name
// cases live in test/removed-agent-cli.test.ts (vi.mock is file-scoped).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { openDatabase } from "@ai-whisper/broker";
import { REMOVED_AGENT_MESSAGE, type AgentType } from "@ai-whisper/shared";
import { createCli } from "../packages/cli/src/create-cli.ts";
import { runCollabMount } from "../packages/cli/src/commands/collab/mount.ts";
import { runCollabReconnect } from "../packages/cli/src/commands/collab/reconnect.ts";
import { runCollabTell } from "../packages/cli/src/commands/collab/tell.ts";
import { runSkillInstall } from "../packages/cli/src/commands/skill/install.ts";
import { runWorkflowStart } from "../packages/cli/src/commands/workflow/start.ts";
import {
	parseAgentArgument,
	parseCompanionAgentArg,
} from "../packages/cli/src/runtime/agent-argument.ts";
import { getSharedSqlitePath } from "../packages/cli/src/runtime/state-root.ts";
import { seedActiveCollab, seedBoundBinding } from "./helpers/seed-mount-collab.ts";
import {
	bootBroker,
	COLLAB,
	stopBrokers,
	T0,
} from "./helpers/notice-path-broker.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMPANION_USAGE =
	"companion-agent requires a target argument: codex, claude, agy, or cursor";

const okBroker = async () =>
	({ pidAlive: true, httpReachable: true, ok: true }) as never;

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

function attachClaimCount(agentType: string): number {
	const db = openDatabase(getSharedSqlitePath());
	try {
		const row = db
			.prepare("SELECT COUNT(*) AS n FROM attach_claim WHERE agent_type = ?")
			.get(agentType) as { n: number };
		return row.n;
	} finally {
		db.close();
	}
}

describe("unknown agent names keep their generic errors", () => {
	let prevStateRoot: string | undefined;
	let prevHome: string | undefined;
	let prevXdg: string | undefined;
	let workspaceRoot: string;

	beforeEach(() => {
		prevStateRoot = process.env.AI_WHISPER_STATE_ROOT;
		prevHome = process.env.HOME;
		prevXdg = process.env.XDG_CONFIG_HOME;
		const root = mkdtempSync(join(tmpdir(), "aiw-agent-arg-"));
		process.env.AI_WHISPER_STATE_ROOT = join(root, "state");
		mkdirSync(join(root, "state"), { recursive: true });
		process.env.HOME = join(root, "home");
		process.env.XDG_CONFIG_HOME = join(root, "xdg");
		workspaceRoot = join(root, "ws");
		mkdirSync(workspaceRoot, { recursive: true });
	});

	afterEach(async () => {
		const restore = (key: string, value: string | undefined) => {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		};
		restore("AI_WHISPER_STATE_ROOT", prevStateRoot);
		restore("HOME", prevHome);
		restore("XDG_CONFIG_HOME", prevXdg);
		await stopBrokers();
	});

	it("parseAgentArgument passes an unknown name through unchanged", () => {
		expect(parseAgentArgument("gpt")).toBe("gpt");
	});

	describe("collab mount", () => {
		function mount(target: string, createRuntime: ReturnType<typeof vi.fn>) {
			return runCollabMount({
				workspaceRoot,
				target: target as AgentType,
				now: new Date().toISOString(),
				resolveCurrentTty: () => "/dev/ttys999",
				assessBroker: okBroker,
				isPidAlive: () => false,
				duoFlag: false,
				createRuntime: createRuntime as never,
			});
		}
		const fakeRuntime = () =>
			vi.fn(() => ({ start: async () => {}, stop: async () => {} }));

		it("control: codex reaches the runtime", async () => {
			seedActiveCollab(workspaceRoot, { recovery: "normal" });
			const createRuntime = fakeRuntime();
			await mount("codex", createRuntime);
			expect(createRuntime).toHaveBeenCalledTimes(1);
		});

		it("gpt fails attach-claim schema validation", async () => {
			seedActiveCollab(workspaceRoot, { recovery: "normal" });
			const createRuntime = fakeRuntime();
			const err = await mount("gpt", createRuntime).catch((e: unknown) => e);
			expect(err).toBeInstanceOf(ZodError);
			const issue = (err as ZodError).issues[0] as unknown as {
				path: unknown;
				code: unknown;
				received: unknown;
				options: unknown;
			};
			expect(issue.path).toEqual(["agentType"]);
			expect(issue.code).toBe("invalid_enum_value");
			expect(issue.received).toBe("gpt");
			expect(issue.options).toEqual(["codex", "claude", "agy", "cursor"]);
			expect(createRuntime).not.toHaveBeenCalled();
			expect(attachClaimCount("gpt")).toBe(0);
			expect((err as Error).message).not.toContain(REMOVED_AGENT_MESSAGE);
		});
	});

	describe("collab reconnect", () => {
		function reconnect(
			target: string,
			startMountedSession: ReturnType<typeof vi.fn>,
		) {
			return runCollabReconnect({
				workspaceRoot,
				target: target as AgentType,
				now: new Date().toISOString(),
				resolveCurrentTty: () => "/dev/ttys999",
				startMountedSession: startMountedSession as never,
			});
		}

		function seedRecovered(): void {
			const collabId = seedActiveCollab(workspaceRoot, { recovery: "recovered" });
			seedBoundBinding(collabId, "codex");
		}

		it("control: codex reaches startMountedSession", async () => {
			seedRecovered();
			const startMountedSession = vi.fn(async () => {});
			await reconnect("codex", startMountedSession);
			expect(startMountedSession).toHaveBeenCalledTimes(1);
			expect(startMountedSession).toHaveBeenCalledWith(
				expect.objectContaining({ target: "codex" }),
			);
		});

		it("gpt has no remembered binding", async () => {
			seedRecovered();
			const startMountedSession = vi.fn(async () => {});
			const err = (await reconnect("gpt", startMountedSession).catch(
				(e: unknown) => e,
			)) as Error;
			expect(err.message).toBe("undefined has no remembered binding to reconnect.");
			expect(err.message).not.toContain(REMOVED_AGENT_MESSAGE);
			expect(startMountedSession).not.toHaveBeenCalled();
			expect(attachClaimCount("gpt")).toBe(0);
		});
	});

	describe("workflow start", () => {
		it("implementer gpt is not bound", async () => {
			const broker = bootBroker();
			await expect(
				runWorkflowStart({
					broker,
					collabId: COLLAB,
					workflowType: "spec-driven-development",
					specPath: "docs/spec.md",
					implementer: "gpt" as AgentType,
					reviewer: "codex",
					now: T0,
				}),
			).rejects.toThrow(
				"createWorkflow: role implementer maps to agent gpt which is not bound on collab collab_np",
			);
		});

		it("reviewer gpt is not bound", async () => {
			const broker = bootBroker();
			await expect(
				runWorkflowStart({
					broker,
					collabId: COLLAB,
					workflowType: "spec-driven-development",
					specPath: "docs/spec.md",
					implementer: "claude",
					reviewer: "gpt" as AgentType,
					now: T0,
				}),
			).rejects.toThrow(
				"createWorkflow: role reviewer maps to agent gpt which is not bound on collab collab_np",
			);
		});
	});

	it("runCollabTell rejects gpt with the invalid-target message", async () => {
		await expect(
			runCollabTell({
				cwd: workspaceRoot,
				target: "gpt" as AgentType,
				instruction: "hi",
				artifactPaths: [],
				now: T0,
			}),
		).rejects.toThrow('Invalid target "gpt". Must be one of: codex, claude, agy, cursor.');
	});

	describe("skill install", () => {
		it("the --target parser rejects gpt with commander's choices text", async () => {
			const cli = createCli();
			const err = prepareCli(cli);
			await expect(
				cli.parseAsync(["node", "whisper", "skill", "install", "--target", "gpt"]),
			).rejects.toBeTruthy();
			const stderr = err.join("");
			expect(stderr).toContain("Allowed choices are claude, codex, cursor, agy, all.");
			expect(stderr).not.toContain(REMOVED_AGENT_MESSAGE);
			expect(existsSync(join(process.env.HOME!, ".claude"))).toBe(false);
		});

		it("runSkillInstall rejects gpt", async () => {
			await expect(
				runSkillInstall({ target: "gpt" as AgentType }),
			).rejects.toThrow(
				'Invalid --target value "gpt". Expected one of: claude, codex, cursor, agy, all.',
			);
		});
	});

	describe("companion-agent", () => {
		it("parseCompanionAgentArg rejects gpt and a missing argument", () => {
			expect(() => parseCompanionAgentArg("gpt")).toThrow(COMPANION_USAGE);
			expect(() => parseCompanionAgentArg(undefined)).toThrow(COMPANION_USAGE);
		});

		it("the entry point exits non-zero with the usage message for gpt", () => {
			const result = spawnSync(
				process.execPath,
				["--import", "tsx", "packages/cli/src/bin/companion-agent.ts", "gpt"],
				{
					cwd: repoRoot,
					env: { ...process.env, AI_WHISPER_BROKER_SQLITE: "" },
					encoding: "utf8",
				},
			);
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain(COMPANION_USAGE);
			expect(result.stderr).not.toContain(REMOVED_AGENT_MESSAGE);
		});
	});
});
