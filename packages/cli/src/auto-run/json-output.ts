export const AUTO_RUN_JSON_SCHEMA_VERSION = 1;

export interface JsonFlags {
	json?: boolean;
	pretty?: boolean;
}

export function checkJsonFlags(flags: JsonFlags): void {
	if (flags.pretty && !flags.json) {
		throw new Error("--pretty only works with --json: add --json, or drop --pretty.");
	}
}

export function renderAutoRunJson(payload: object, pretty = false): string {
	return JSON.stringify(
		{ schemaVersion: AUTO_RUN_JSON_SCHEMA_VERSION, ...payload },
		null,
		pretty ? "\t" : undefined,
	);
}
