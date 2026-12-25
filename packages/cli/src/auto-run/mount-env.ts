const REMOVED_KEYS = [
	"AI_WHISPER_AGENT",
	"AI_WHISPER_COLLAB",
	"AI_WHISPER_NOTICE_PATH",
	"AI_WHISPER_CHARACTER",
	"AI_WHISPER_CHARACTER_ROLE",
	"AI_WHISPER_ORIGIN",
	"CLAUDECODE",
	"CLAUDE_CODE_ENTRYPOINT",
	"CLAUDE_CODE_CHILD_SESSION",
];

const REMOVED_PREFIXES = ["CLAUDE_CODE_SSE_", "CODEX_SANDBOX"];

/**
 * Environment for the two mounts an auto-run starts: strips the seat, nesting
 * and notice-path variables of the shell that launched the run, and marks the
 * mounts as belonging to this run.
 */
export function buildMountEnv(source: NodeJS.ProcessEnv, runId: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(source)) {
		if (REMOVED_KEYS.includes(key)) continue;
		if (REMOVED_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
		env[key] = value;
	}
	env.AI_WHISPER_DUO = "0";
	env.AI_WHISPER_AUTO_RUN_ID = runId;
	return env;
}
