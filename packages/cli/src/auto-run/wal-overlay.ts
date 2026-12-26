import Database from "better-sqlite3";

/** The checksums of a WAL are over little-endian words, or over big-endian ones. */
const MAGIC_LITTLE_ENDIAN = 0x377f0682;
const MAGIC_BIG_ENDIAN = 0x377f0683;
const FORMAT_VERSION = 3007000;
export const WAL_HEADER_BYTES = 32;
const FRAME_HEADER_BYTES = 24;
const DATABASE_HEADER_BYTES = 100;

type Sums = [number, number];

function pageSizeOf(database: Buffer): number {
	const stored = database.readUInt16BE(16);
	// 65536 does not fit the field, which holds 1 for it.
	return stored === 1 ? 65536 : stored;
}

/** Continues the WAL's running checksum over a part of it. */
function addToChecksum(sums: Sums, wal: Buffer, from: number, bytes: number): void {
	const littleEndian = wal.readUInt32BE(0) === MAGIC_LITTLE_ENDIAN;
	const word = (at: number): number =>
		littleEndian ? wal.readUInt32LE(at) : wal.readUInt32BE(at);
	let [sum0, sum1] = sums;
	for (let at = from; at < from + bytes; at += 8) {
		sum0 = (sum0 + word(at) + sum1) >>> 0;
		sum1 = (sum1 + word(at + 4) + sum0) >>> 0;
	}
	sums[0] = sum0;
	sums[1] = sum1;
}

const isChecksum = (sums: Sums, wal: Buffer, at: number): boolean =>
	sums[0] === wal.readUInt32BE(at) && sums[1] === wal.readUInt32BE(at + 4);

/**
 * The header of a `-wal`, which changes whenever SQLite starts to write the file from the front
 * again. Null when SQLite takes the WAL for an empty one, whatever else the file holds.
 */
export function walHeaderOf(wal: Buffer): string | null {
	if (wal.length < WAL_HEADER_BYTES) return null;
	const magic = wal.readUInt32BE(0);
	if (magic !== MAGIC_LITTLE_ENDIAN && magic !== MAGIC_BIG_ENDIAN) return null;
	const sums: Sums = [0, 0];
	addToChecksum(sums, wal, 0, 24);
	return isChecksum(sums, wal, 24) ? wal.toString("hex", 0, WAL_HEADER_BYTES) : null;
}

/**
 * The database a main file and its `-wal` hold together, as SQLite's own recovery reads them
 * (https://sqlite.org/fileformat2.html#the_write_ahead_log).
 *
 * Frames count up to the last commit before the first frame that does not belong: one left from
 * before the WAL was restarted has other salts, and a torn one fails the running checksum.
 */
export function withCommittedWal(main: Buffer, wal: Buffer): Buffer {
	if (main.length < DATABASE_HEADER_BYTES || walHeaderOf(wal) === null) return main;
	const version = wal.readUInt32BE(4);
	if (version !== FORMAT_VERSION) {
		throw new Database.SqliteError(
			`the database's -wal has the unknown format version ${version}`,
			"SQLITE_CANTOPEN",
		);
	}
	const pageSize = wal.readUInt32BE(8);
	if (pageSize !== pageSizeOf(main)) {
		throw new Database.SqliteError(
			"the -wal beside the database belongs to one with another page size",
			"SQLITE_CORRUPT",
		);
	}

	const sums: Sums = [wal.readUInt32BE(24), wal.readUInt32BE(28)];
	/** Where the newest committed content of each page starts in the WAL. */
	const committed = new Map<number, number>();
	let pageCount: number | null = null;
	let uncommitted: Array<[page: number, at: number]> = [];
	const frameBytes = FRAME_HEADER_BYTES + pageSize;
	for (
		let frame = WAL_HEADER_BYTES;
		frame + frameBytes <= wal.length;
		frame += frameBytes
	) {
		const page = wal.readUInt32BE(frame);
		const content = frame + FRAME_HEADER_BYTES;
		const sameSalts = wal.compare(wal, 16, 24, frame + 8, frame + 16) === 0;
		if (page === 0 || !sameSalts) break;
		addToChecksum(sums, wal, frame, 8);
		addToChecksum(sums, wal, content, pageSize);
		if (!isChecksum(sums, wal, frame + 16)) break;
		uncommitted.push([page, content]);
		// Only the last frame of a transaction says how many pages the database then has.
		const pagesAfterCommit = wal.readUInt32BE(frame + 4);
		if (pagesAfterCommit === 0) continue;
		for (const [number, at] of uncommitted) committed.set(number, at);
		uncommitted = [];
		pageCount = pagesAfterCommit;
	}
	if (pageCount === null) return main;

	const database = Buffer.alloc(pageCount * pageSize);
	main.copy(database);
	for (const [page, at] of committed) {
		if (page > pageCount) continue;
		wal.copy(database, (page - 1) * pageSize, at, at + pageSize);
	}
	return database;
}
