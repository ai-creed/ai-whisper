import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withCommittedWal } from "../packages/cli/src/auto-run/wal-overlay.ts";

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
	expect(overlaid?.equals(settledBySqlite(pair)), label).toBe(true);
	return overlaid!;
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

it("an empty WAL adds nothing", () => {
	const { main } = grown(4096);
	expect(withCommittedWal(main, Buffer.alloc(0))!.equals(main)).toBe(true);
});

describe("a WAL that cannot be verified", () => {
	const isKnown = ({ main, wal }: Pair) => withCommittedWal(main, wal) !== null;

	it.each<[string, (pair: Pair) => void]>([
		["an unknown magic number", ({ wal }) => wal.writeUInt32BE(0x377f0684, 0)],
		["another format version", ({ wal }) => wal.writeUInt32BE(3007001, 4)],
		["a damaged header", ({ wal }) => (wal[12]! ^= 0xff)],
		["another page size", ({ main }) => main.writeUInt16BE(8192, 16)],
	])("%s gives no database", (_name, damage) => {
		const pair = grown(4096);
		expect(isKnown(pair)).toBe(true);
		damage(pair);
		expect(isKnown(pair)).toBe(false);
	});

	it("a part of a header, or of a database, gives none either", () => {
		const { main, wal } = grown(4096);
		expect(isKnown({ main, wal: wal.subarray(0, 31) })).toBe(false);
		expect(isKnown({ main: main.subarray(0, 50), wal })).toBe(false);
	});
});
