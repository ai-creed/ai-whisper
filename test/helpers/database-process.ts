import { execFileSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("database-process.mjs", import.meta.url));
const ANSWER_WITHIN_MS = 10_000;

/** A process of its own that can hold a database open, as whisper's daemon does. */
export interface DatabaseProcess {
	/**
	 * Runs JavaScript in the process and waits for it without giving up the thread, so a test can let
	 * the process act in the middle of a synchronous read. In scope are `open()`, which opens the
	 * database in WAL mode with no automatic checkpoints; `connect()`, which only makes the
	 * connection; `db`, the connection an earlier run made; and `between(work)`, which sets what the
	 * process does over and over, about once a millisecond, until the next run.
	 */
	run(code: string): void;
	/** Ends the process at once, whatever it has open. */
	kill(): Promise<void>;
}

const running = new Set<DatabaseProcess>();

export async function killDatabaseProcesses(): Promise<void> {
	await Promise.all([...running].map((process) => process.kill()));
}

export function startDatabaseProcess(file: string): DatabaseProcess {
	const folder = mkdtempSync(path.join(os.tmpdir(), "dbp-"));
	const child = spawn(process.execPath, [SCRIPT, file, folder], {
		stdio: "inherit",
	});
	const gone = new Promise<void>((resolve) =>
		child.once("exit", () => resolve()),
	);
	let sent = 0;
	const started: DatabaseProcess = {
		run(code) {
			const name = path.join(folder, String(sent++));
			writeFileSync(`${name}.tmp`, code);
			renameSync(`${name}.tmp`, `${name}.js`);
			const deadline = performance.now() + ANSWER_WITHIN_MS;
			while (!existsSync(`${name}.done`)) {
				if (performance.now() > deadline)
					throw new Error(`The database process did not answer: ${code}`);
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
			}
			const failure = readFileSync(`${name}.done`, "utf8");
			if (failure) throw new Error(`In the database process: ${failure}`);
		},
		async kill() {
			running.delete(started);
			child.kill("SIGKILL");
			await gone;
			rmSync(folder, { recursive: true, force: true });
		},
	};
	running.add(started);
	return started;
}

/** One entry per file or folder: name, size, mtime in nanoseconds, content. */
export type Snapshot = string[][];

const SNAPSHOT_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const list = (root) => ["", ...fs.readdirSync(root, { recursive: true }).sort()].map((name) => {
	const file = path.join(root, name);
	const stat = fs.statSync(file, { bigint: true });
	const content = stat.isDirectory() ? "" : fs.readFileSync(file, "base64");
	return [name, String(stat.size), String(stat.mtimeNs), content];
});
process.stdout.write(JSON.stringify(process.argv.slice(1).flatMap(list)));
`;

/**
 * Everything under the folders. Another process reads it, so that nothing this process does to a
 * `-shm`, such as closing it, can take part in what the snapshot shows.
 */
export function snapshotFromOutside(...roots: string[]): Snapshot {
	return JSON.parse(
		execFileSync(process.execPath, ["-e", SNAPSHOT_SCRIPT, ...roots], {
			encoding: "utf8",
			maxBuffer: 256 * 1024 * 1024,
		}),
	) as Snapshot;
}
