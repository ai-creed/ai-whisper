const ORIGIN_PATTERN = /^[\x20-\x7e]{1,200}$/;

/** The caller's opaque tag for who ran a command; a value that does not fit is dropped, not cut. */
export function readOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
	const value = env.AI_WHISPER_ORIGIN;
	return value !== undefined && ORIGIN_PATTERN.test(value) ? value : null;
}
