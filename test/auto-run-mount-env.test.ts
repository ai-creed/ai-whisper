import { describe, expect, it } from "vitest";
import { buildMountEnv } from "../packages/cli/src/auto-run/mount-env.ts";

const SOURCE: NodeJS.ProcessEnv = {
	PATH: "/usr/bin",
	HOME: "/home/u",
	ANTHROPIC_API_KEY: "sk-test",
	AI_WHISPER_STATE_ROOT: "/state",
	AI_WHISPER_AGENT: "claude",
	AI_WHISPER_COLLAB: "collab_x",
	AI_WHISPER_NOTICE_PATH: "/n",
	AI_WHISPER_CHARACTER: "c",
	AI_WHISPER_CHARACTER_ROLE: "r",
	CLAUDECODE: "1",
	CLAUDE_CODE_ENTRYPOINT: "cli",
	CLAUDE_CODE_SSE_PORT: "123",
	CLAUDE_CODE_CHILD_SESSION: "1",
	CODEX_SANDBOX: "seatbelt",
	CODEX_SANDBOX_NETWORK_DISABLED: "1",
	AI_WHISPER_DUO: "1",
	AI_WHISPER_AUTO_RUN_ID: "old",
};

describe("buildMountEnv", () => {
	it("removes the seat, nesting and notice-path variables", () => {
		const env = buildMountEnv(SOURCE, "run_1");
		for (const key of [
			"AI_WHISPER_AGENT",
			"AI_WHISPER_COLLAB",
			"AI_WHISPER_NOTICE_PATH",
			"AI_WHISPER_CHARACTER",
			"AI_WHISPER_CHARACTER_ROLE",
			"CLAUDECODE",
			"CLAUDE_CODE_ENTRYPOINT",
			"CLAUDE_CODE_SSE_PORT",
			"CLAUDE_CODE_CHILD_SESSION",
			"CODEX_SANDBOX",
			"CODEX_SANDBOX_NETWORK_DISABLED",
		]) {
			expect(env, key).not.toHaveProperty(key);
		}
	});

	it("keeps credentials, PATH and the state root", () => {
		const env = buildMountEnv(SOURCE, "run_1");
		expect(env.PATH).toBe("/usr/bin");
		expect(env.HOME).toBe("/home/u");
		expect(env.ANTHROPIC_API_KEY).toBe("sk-test");
		expect(env.AI_WHISPER_STATE_ROOT).toBe("/state");
	});

	it("sets AI_WHISPER_DUO to 0", () => {
		expect(buildMountEnv(SOURCE, "run_1").AI_WHISPER_DUO).toBe("0");
	});

	it("sets AI_WHISPER_AUTO_RUN_ID to the run id, replacing an inherited one", () => {
		expect(buildMountEnv(SOURCE, "run_1").AI_WHISPER_AUTO_RUN_ID).toBe("run_1");
	});

	it("does not mutate its input", () => {
		const copy = { ...SOURCE };
		buildMountEnv(SOURCE, "run_1");
		expect(SOURCE).toEqual(copy);
	});
});
