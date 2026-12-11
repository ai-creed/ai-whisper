import { describe, expect, it } from "vitest";
import { clearInheritedWhisperEnv } from "./setup-env.ts";

describe("clearInheritedWhisperEnv", () => {
	it("removes inherited AI_WHISPER_* keys", () => {
		const env: NodeJS.ProcessEnv = {
			AI_WHISPER_COLLAB: "collab_123",
			AI_WHISPER_AGENT: "claude",
			AI_WHISPER_STATE_ROOT: "/tmp/state",
		};

		clearInheritedWhisperEnv(env);

		expect(env).toEqual({});
	});

	it("keeps AI_WHISPER_EVAL_TOOLCHAIN with its value", () => {
		const env: NodeJS.ProcessEnv = {
			AI_WHISPER_COLLAB: "collab_123",
			AI_WHISPER_EVAL_TOOLCHAIN: "/opt/toolchain/node_modules",
		};

		clearInheritedWhisperEnv(env);

		expect(env).toEqual({
			AI_WHISPER_EVAL_TOOLCHAIN: "/opt/toolchain/node_modules",
		});
	});

	it("leaves unrelated keys untouched", () => {
		const env: NodeJS.ProcessEnv = {
			PATH: "/usr/bin:/bin",
			FORCE_COLOR: "3",
			MY_AI_WHISPER_COLLAB: "not-a-prefix-match",
			AI_WHISPER_AGENT: "codex",
		};

		clearInheritedWhisperEnv(env);

		expect(env).toEqual({
			PATH: "/usr/bin:/bin",
			FORCE_COLOR: "3",
			MY_AI_WHISPER_COLLAB: "not-a-prefix-match",
		});
	});
});
