import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDatabaseImage } from "../packages/cli/src/auto-run/snapshot-reader.ts";
import { isBusy } from "../packages/cli/src/auto-run/state-reader.ts";
import {
	killDatabaseProcesses,
	snapshotFromOutside,
	startDatabaseProcess,
	type DatabaseProcess,
	type Snapshot,
} from "./helpers/database-process.ts";

/** Lets a test act between two reads of the code under test. */
const readHook = vi.hoisted(() => ({
	after: null as ((file: string) => void) | null,
}));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const readAndTell = (...args: Parameters<typeof fs.readFileSync>) => {
		const read = fs.readFileSync(...args);
		readHook.after?.(String(args[0]));
		return read;
	};
	return { ...fs, readFileSync: readAndTell };
});

const ROWS = 120;
/** Changes some pages, others than the commit before; `m.sum` follows, so a mix does not add up. */
const COMMIT_SQL =
	"BEGIN IMMEDIATE; UPDATE t SET v = v + 1, pad = randomblob(700) WHERE id % 17 = (SELECT n FROM m) % 17; UPDATE m SET n = n + 1, sum = (SELECT sum(v * id) FROM t); COMMIT";
const COMMIT = `db.exec("${COMMIT_SQL}");`;
/** When the database was last written, unless a test writes it. */
const STAMP = Date.UTC(2026, 10, 29) / 1000;

let dir: string;
let file: string;

beforeEach(() => {
	dir = mkdtempSync(path.join(os.tmpdir(), "img-"));
	file = path.join(dir, "d.db");
	const db = new Database(file);
	db.pragma("journal_mode = WAL");
	db.exec(
		"CREATE TABLE t (id INTEGER PRIMARY KEY, v INTEGER, pad BLOB); CREATE INDEX tv ON t (v); CREATE TABLE m (n INTEGER, sum INTEGER); INSERT INTO m VALUES (0, 0)",
	);
	const insert = db.prepare("INSERT INTO t (v, pad) VALUES (0, randomblob(700))");
	db.transaction(() => {
		for (let row = 0; row < ROWS; row++) insert.run();
	})();
	db.close();
	utimesSync(file, STAMP, STAMP);
});

afterEach(async () => {
	readHook.after = null;
	vi.restoreAllMocks();
	await killDatabaseProcesses();
	rmSync(dir, { recursive: true, force: true });
});

const files = () => readdirSync(dir).sort();

/** How many commits a database holds; throws when it is a mix of two states. */
function commitsIn(db: Database.Database): number {
	const { n, sum } = db.prepare("SELECT n, sum FROM m").get() as {
		n: number;
		sum: number;
	};
	const actual = db
		.prepare("SELECT count(*) AS rows, sum(v * id) AS sum FROM t NOT INDEXED")
		.get();
	expect(actual).toEqual({ rows: ROWS, sum });
	expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
	return n;
}

function commitsInImage(): number {
	const image = readDatabaseImage(file);
	try {
		return commitsIn(image);
	} finally {
		image.close();
	}
}

function errorOf(run: () => unknown): Error & { code?: string } {
	try {
		run();
	} catch (error) {
		return error as Error;
	}
	throw new Error("expected an error");
}

/** Calls `act` once, right after the code under test has read that file as a whole. */
function onceRead(suffix: string, act: () => void): void {
	readHook.after = (read) => {
		if (!read.endsWith(suffix)) return;
		readHook.after = null;
		act();
	};
}

describe("a process that acts while its database is read", () => {
	const CHECKPOINT = 'db.pragma("wal_checkpoint(PASSIVE)");';
	const RESTART = 'db.pragma("wal_checkpoint(RESTART)");';
	const TRUNCATE = 'db.pragma("wal_checkpoint(TRUNCATE)");';
	const REOPEN = "db = open();";

	let writer: DatabaseProcess;
	beforeEach(() => {
		writer = startDatabaseProcess(file);
	});

	/** Reads once while `code` runs in the other process, and compares with SQLite's own reading. */
	function expectReadBeside(suffix: string, code: string): void {
		let left: Snapshot = [];
		onceRead(suffix, () => {
			writer.run(code);
			left = snapshotFromOutside(dir);
		});
		const seen = commitsInImage();
		expect(left).not.toEqual([]);
		expect(snapshotFromOutside(dir)).toEqual(left);
		const sqlite = new Database(file, { readonly: true });
		try {
			expect(seen).toBe(commitsIn(sqlite));
		} finally {
			sqlite.close();
		}
	}

	const live: Array<[string, string]> = [
		["commits", COMMIT],
		["checkpoints", CHECKPOINT],
		["commits and checkpoints", COMMIT + CHECKPOINT],
		["writes the WAL from the front again", RESTART + COMMIT],
		["empties the WAL", TRUNCATE],
		["empties the WAL and commits", TRUNCATE + COMMIT],
		["closes the database", "db.close();"],
		["closes it, opens it and commits", `db.close(); ${REOPEN} ${COMMIT}`],
	];
	describe.each([
		["the main file", "d.db"],
		["the WAL", "d.db-wal"],
	])("after %s was read", (_name, suffix) => {
		it.each(live)("%s", (_does, code) => {
			writer.run(`${REOPEN} ${COMMIT} ${COMMIT}`);
			expectReadBeside(suffix, code);
		});
	});

	it.each([
		["opens it", REOPEN],
		["opens it and commits", `${REOPEN} ${COMMIT}`],
		["opens it, commits and closes it", `${REOPEN} ${COMMIT} db.close();`],
	])("a database that was closed: %s", (_does, code) => {
		expectReadBeside("d.db", code);
	});

	it("a process that never stops committing is not waited for", () => {
		writer.run(`${REOPEN} ${COMMIT}`);
		let reads = 0;
		readHook.after = (read) => {
			if (!read.endsWith("-wal")) return;
			reads += 1;
			// Once, because the commit after a full checkpoint writes the WAL from the front again.
			writer.run(reads === 3 ? COMMIT + CHECKPOINT : COMMIT);
		};
		expect(commitsInImage()).toBe(3);
		expect(reads).toBe(3);
	});

	it("a database that never holds still is busy, and stays as it is", () => {
		writer.run(REOPEN);
		const stats = () =>
			files().map((name) => {
				const { size, mtimeNs } = statSync(path.join(dir, name), { bigint: true });
				return [name, size, mtimeNs];
			});
		let left: unknown;
		readHook.after = (read) => {
			if (!read.endsWith("d.db")) return;
			writer.run(TRUNCATE + COMMIT);
			left = stats();
		};
		expect(isBusy(errorOf(() => readDatabaseImage(file)))).toBe(true);
		expect(stats()).toEqual(left);
		readHook.after = null;
		expect(commitsInImage()).toBeGreaterThan(1);
	});

	it("whatever it does, each read is one state, and no older than the read", () => {
		// The order of the operations is fixed by the seed; how they fall between the reads is not.
		writer.run(`
			const { writeFileSync, renameSync } = process.getBuiltinModule("node:fs");
			let seed = 20261226;
			const next = (below) => {
				seed = (seed + 0x6d2b79f5) | 0;
				let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
				t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
				return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * below);
			};
			const reopen = () => {
				db = open();
				db.pragma("cache_size = 10");
				db.pragma("synchronous = OFF");
			};
			const act = () => {
				db.exec("BEGIN IMMEDIATE");
				db.exec("UPDATE t SET v = v + 1, pad = randomblob(" + next(900) + ") WHERE id % 40 = " + next(40));
				db.exec("UPDATE m SET n = n + 1, sum = (SELECT sum(v * id) FROM t)");
				db.exec(next(6) === 0 ? "ROLLBACK" : "COMMIT");
				writeFileSync("${file}.n.tmp", String(db.prepare("SELECT n FROM m").get().n));
				renameSync("${file}.n.tmp", "${file}.n");
				const step = next(8);
				if (step < 3) db.pragma("wal_checkpoint(" + ["PASSIVE", "RESTART", "TRUNCATE"][step] + ")");
				if (step === 3) {
					db.close();
					reopen();
				}
				if (step === 4 && next(5) === 0) db.exec("VACUUM");
			};
			reopen();
			// The bursts make the collisions, and the gaps between them let a read come to an end.
			between(() => {
				for (let left = 1 + next(20); left > 0; left--) act();
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, next(20));
			});
		`);
		const committed = () => Number(readFileSync(`${file}.n`, "utf8"));
		const pause = new Int32Array(new SharedArrayBuffer(4));
		while (!files().includes("d.db.n")) Atomics.wait(pause, 0, 0, 1);
		const seen = new Set<number>();
		const until = performance.now() + 2500;
		for (let read = 0; performance.now() < until; read++) {
			const atLeast = committed();
			readHook.after = () => Atomics.wait(pause, 0, 0, read % 3);
			try {
				const commits = commitsInImage();
				expect(commits).toBeGreaterThanOrEqual(atLeast);
				seen.add(commits);
			} catch (error) {
				// On a slow machine the writer may leave no gap that is long enough.
				if (!isBusy(error)) throw error;
			} finally {
				readHook.after = null;
			}
		}
		writer.run("db = open();");
		expect(seen.size).toBeGreaterThan(1);
	}, 20_000);
});

describe("the time of the last write", () => {
	it("a second write in the same step of the file clock is not missed", () => {
		const first = readFileSync(file);
		const db = new Database(file);
		db.exec(COMMIT_SQL);
		db.close();
		const second = readFileSync(file);
		expect(second.length).toBe(first.length);
		writeFileSync(file, first);
		utimesSync(file, STAMP, STAMP);

		const now = vi.spyOn(Date, "now").mockReturnValue(STAMP * 1000 + 5);
		onceRead("d.db", () => {
			writeFileSync(file, second);
			utimesSync(file, STAMP, STAMP);
			now.mockReturnValue(STAMP * 1000 + 60);
		});
		expect(commitsInImage()).toBe(1);
	});

	it("a time in the future does not hold a read up", () => {
		vi.spyOn(Date, "now").mockReturnValue(STAMP * 1000 - 3_600_000);
		let reads = 0;
		readHook.after = (read) => (reads += Number(read.endsWith("d.db")));
		expect(commitsInImage()).toBe(0);
		expect(reads).toBe(1);
	});
});

describe("a database with a rollback journal", () => {
	beforeEach(() => {
		const db = new Database(file);
		db.pragma("journal_mode = DELETE");
		db.close();
	});

	it("is read, and gets no file beside it", () => {
		const before = snapshotFromOutside(dir);
		expect(commitsInImage()).toBe(0);
		expect(snapshotFromOutside(dir)).toEqual(before);
	});

	it("is busy while a process holds it exclusively", () => {
		startDatabaseProcess(file).run('connect().exec("BEGIN EXCLUSIVE");');
		const before = snapshotFromOutside(dir);
		expect(isBusy(errorOf(() => readDatabaseImage(file)))).toBe(true);
		expect(snapshotFromOutside(dir)).toEqual(before);
	});

	it("is busy while a journal waits to be played back", () => {
		writeFileSync(`${file}-journal`, Buffer.alloc(512, 0xd9));
		const before = snapshotFromOutside(dir);
		expect(isBusy(errorOf(() => readDatabaseImage(file)))).toBe(true);
		expect(snapshotFromOutside(dir)).toEqual(before);
	});
});

it("a -wal of 2 GiB is refused by name, and not as busy", () => {
	writeFileSync(`${file}-wal`, "");
	truncateSync(`${file}-wal`, 2 ** 31);
	const error = errorOf(() => readDatabaseImage(file));
	expect(isBusy(error)).toBe(false);
	expect(error.message).toMatch(/d\.db-wal has 2147483648 bytes; .* up to 2 GiB$/);
});
