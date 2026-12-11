// Drop AI_WHISPER_* variables inherited from the caller (e.g. a mounted
// session running `pnpm test`) so production env fallbacks resolve the same
// way in every run. Tests that need one set it themselves, after this runs.

// test/eval-grade.test.ts reads this at module load as a deliberate path
// override for the eval toolchain, so it has to survive.
const KEPT_NAMES: ReadonlySet<string> = new Set(["AI_WHISPER_EVAL_TOOLCHAIN"]);

export function clearInheritedWhisperEnv(
	env: NodeJS.ProcessEnv = process.env,
): void {
	for (const name of Object.keys(env)) {
		if (name.startsWith("AI_WHISPER_") && !KEPT_NAMES.has(name)) {
			delete env[name];
		}
	}
}

clearInheritedWhisperEnv();
