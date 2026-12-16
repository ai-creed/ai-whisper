import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Each `vitest run` gets one temp folder that every worker inherits through
// TMPDIR, and the folder is removed when the run ends. Tests that create temp
// folders without removing them no longer leave them behind.

const RUN_DIR_VAR = "AIW_TEST_RUN_DIR";

function tempVarNames(): string[] {
	return process.platform === "win32" ? ["TMPDIR", "TEMP", "TMP"] : ["TMPDIR"];
}

export default function setup(): () => void {
	const names = [...tempVarNames(), RUN_DIR_VAR];
	const previous = new Map(names.map((name) => [name, process.env[name]]));

	// /tmp keeps Unix socket paths under the 104-char sun_path limit on macOS,
	// where the default tmpdir() is already long.
	const base = process.platform === "win32" ? tmpdir() : "/tmp";
	const root = realpathSync(mkdtempSync(join(base, "aiw-test-run-")));

	for (const name of names) {
		process.env[name] = root;
	}

	return () => {
		for (const [name, value] of previous) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
		rmSync(root, { recursive: true, force: true });
	};
}
