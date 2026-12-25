import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withCommittedWal } from "../packages/cli/src/auto-run/wal-overlay.ts";
import { signWalHeader } from "./helpers/wal-header.ts";

const WAL_HEADER = 32;
const FRAME_HEADER = 24;

let dir: string;
let files: number;

beforeEach(() => {
	dir = mkdtempSync(path.join(os.tmpdir(), "wal-"));
	files = 0;
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

const newFile = () => path.join(dir, `${files++}.db`);

/** mulberry32: the same cases on every run. */
function random(seed: number): (below: number) => number {
	return (below) => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * below);
	};
}

interface Pair {
	main: Buffer;
	wal: Buffer;
}

/** The two files a process would leave after `write`, with the first rows already in the main file. */
function databaseOf(
	pageSize: number,
	write: (db: Database.Database, addRows: (count: number) => void) => void,
): Pair {
	const next = random(pageSize);
	const file = newFile();
	const db = new Database(file);
	try {
		db.pragma(`page_size = ${pageSize}`);
		db.pragma("journal_mode = WAL");
		db.pragma("synchronous = OFF");
		db.pragma("wal_autocheckpoint = 0");
		db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, bytes BLOB)");
		const insert = db.prepare("INSERT INTO t (bytes) VALUES (?)");
		const addRows = db.transaction((count: number) => {
			for (let i = 0; i < count; i++)
				insert.run(Buffer.alloc(1 + next(2000), 1 + next(255)));
		});
		addRows(200);
		db.pragma("wal_checkpoint(TRUNCATE)");
		write(db, addRows);
		return { main: readFileSync(file), wal: readFileSync(`${file}-wal`) };
	} finally {
		db.close();
	}
}

/** The main file after SQLite itself has recovered the WAL and copied it in. */
function settledBySqlite({ main, wal }: Pair): Buffer {
	const file = newFile();
	writeFileSync(file, main);
	writeFileSync(`${file}-wal`, wal);
	const db = new Database(file);
	try {
		db.pragma("synchronous = OFF");
		db.pragma("wal_checkpoint(TRUNCATE)");
	} finally {
		db.close();
	}
	return readFileSync(file);
}

/** Buffers are compared as a whole: a diff of two databases would take minutes to print. */
function expectAsSqlite(pair: Pair, label: string): Buffer {
	const overlaid = withCommittedWal(pair.main, pair.wal);
	expect(overlaid.equals(settledBySqlite(pair)), label).toBe(true);
	return overlaid;
}

const grown = (pageSize: number) =>
	databaseOf(pageSize, (_db, addRows) => {
		for (const count of [1, 12, 5]) addRows(count);
	});

describe.each([512, 4096, 65536])(
	"a WAL laid over a database with pages of %i bytes",
	(pageSize) => {
		const frameSize = FRAME_HEADER + pageSize;

		it("gives the database SQLite gives, when it grew, changed and shrank in the WAL", () => {
			const pair = grown(pageSize);
			const overlaid = expectAsSqlite(pair, "grown");
			expect(overlaid.length).toBeGreaterThan(pair.main.length);

			const changed = databaseOf(pageSize, (db) => {
				db.exec("UPDATE t SET bytes = x'00' WHERE id = 3");
			});
			const updated = expectAsSqlite(changed, "changed");
			expect(updated.equals(changed.main)).toBe(false);

			const shrunk = databaseOf(pageSize, (db) => {
				db.exec("DELETE FROM t WHERE id > 1; VACUUM");
			});
			expect(expectAsSqlite(shrunk, "shrunk").length).toBeLessThan(
				shrunk.main.length,
			);
		});

		it("ignores frames that a restarted WAL left from before", () => {
			let before = 0;
			const pair = databaseOf(pageSize, (db, addRows) => {
				addRows(40);
				db.pragma("wal_checkpoint(RESTART)");
				before = db.pragma("page_count", { simple: true }) as number;
				db.exec("DELETE FROM t WHERE id = 2");
			});
			expect(before * pageSize).toBe(pair.main.length);
			const salts = (frame: number) =>
				pair.wal
					.subarray(WAL_HEADER + frame * frameSize)
					.subarray(8, 16)
					.toString("hex");
			const last = (pair.wal.length - WAL_HEADER) / frameSize - 1;
			expect(salts(last)).not.toBe(salts(0));
			const overlaid = expectAsSqlite(pair, "restarted");
			expect(overlaid.equals(pair.main)).toBe(false);
		});

		it("stops where SQLite stops in a WAL that was cut short or damaged", () => {
			const { main, wal } = grown(pageSize);
			const next = random(7);
			const frames = (wal.length - WAL_HEADER) / frameSize;
			const cuts = [
				WAL_HEADER,
				WAL_HEADER + frameSize - 1,
				wal.length - frameSize,
				...Array.from(
					{ length: 6 },
					() => WAL_HEADER + next(frames * frameSize),
				),
			];
			const found = new Set<number>();
			for (const cut of cuts) {
				const pair = { main, wal: wal.subarray(0, cut) };
				found.add(expectAsSqlite(pair, `cut at ${cut}`).length);
			}
			for (let i = 0; i < 9; i++) {
				const at = WAL_HEADER + next(frames * frameSize);
				const damaged = Buffer.from(wal);
				damaged[at]! ^= 1 + next(255);
				const pair = { main, wal: damaged };
				found.add(expectAsSqlite(pair, `damaged at ${at}`).length);
			}
			// Some cases kept a part of the WAL, so they were not all the main file alone.
			expect(found.size).toBeGreaterThan(1);
		});
	},
);

describe("a WAL that SQLite takes for an empty one adds nothing", () => {
	it.each<[string, (wal: Buffer) => Buffer]>([
		["no bytes", (wal) => wal.subarray(0, 0)],
		["half a header", (wal) => wal.subarray(0, 16)],
		["a header short of one byte", (wal) => wal.subarray(0, 31)],
		["a header alone", (wal) => wal.subarray(0, 32)],
		["an unknown magic number", (wal) => (wal.writeUInt32BE(0x377f0684, 0), wal)],
		["a damaged header", (wal) => ((wal[12]! ^= 0xff), wal)],
	])("%s", (_name, damage) => {
		const { main, wal } = grown(4096);
		expect(expectAsSqlite({ main, wal }, "whole").equals(main)).toBe(false);
		const damaged = { main, wal: damage(wal) };
		expect(expectAsSqlite(damaged, "damaged").equals(main)).toBe(true);
	});
});

describe("a WAL that cannot be the database's own is an error", () => {
	const errorOf = (run: () => unknown): { code?: string; message?: string } => {
		try {
			run();
		} catch (error) {
			return error as { code?: string };
		}
		return {};
	};

	it("an unknown format version, as for SQLite", () => {
		const pair = grown(4096);
		pair.wal.writeUInt32BE(3007001, 4);
		signWalHeader(pair.wal);
		expect(errorOf(() => settledBySqlite(pair)).code).toBe("SQLITE_CANTOPEN");
		expect(errorOf(() => withCommittedWal(pair.main, pair.wal))).toMatchObject({
			code: "SQLITE_CANTOPEN",
			message: "the database's -wal has the unknown format version 3007001",
		});
	});

	it("another page size", () => {
		const { main } = grown(4096);
		const { wal } = grown(512);
		expect(errorOf(() => withCommittedWal(main, wal))).toMatchObject({
			code: "SQLITE_CORRUPT",
			message: "the -wal beside the database belongs to one with another page size",
		});
	});
});
