import {
	closeSync,
	openSync,
	readFileSync,
	readSync,
	realpathSync,
	statSync,
	type BigIntStats,
} from "node:fs";
import Database from "better-sqlite3";
import { getSharedSqlitePath } from "../runtime/state-root.js";
import { isHeldExclusively } from "./exclusive-holder.js";
import { createStateReader, sleepSync } from "./state-reader.js";
import { WAL_HEADER_BYTES, walHeaderOf, withCommittedWal } from "./wal-overlay.js";

/** As long as a connection of its own would wait for a lock. */
const GIVE_UP_AFTER_MS = 2000;
const RETRY_MS = 10;
const COMMITS_FOLLOWED = 2;
/** Some Linux kernels stamp files with a clock that moves in steps of up to 10 ms. */
const FILE_CLOCK_STEP_MS = 20;
/** What one readFileSync call takes. */
const MAX_FILE_BYTES = 2n ** 31n - 1n;

/** Bytes 18 and 19 of the file header: 2 in a WAL database, 1 in one with a rollback journal. */
const JOURNAL_VERSION_AT = [18, 19] as const;

function ifPresent<T>(missing: T, read: () => T): T {
	try {
		return read();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return missing;
		throw error;
	}
}

function readStart(file: string, bytes: number): Buffer {
	return ifPresent(Buffer.alloc(0), () => {
		const fd = openSync(file, "r");
		try {
			const start = Buffer.alloc(bytes);
			return start.subarray(0, readSync(fd, start, 0, bytes, 0));
		} finally {
			closeSync(fd);
		}
	});
}

/** Changes with every write to the file. */
function identityOf(file: string, stat: BigIntStats): string {
	if (stat.size > MAX_FILE_BYTES) {
		throw new Error(
			`${file} has ${stat.size} bytes; auto-run list and show can read a database of up to 2 GiB`,
		);
	}
	return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
}

function look(file: string) {
	const main = statSync(file, { bigint: true });
	const wal = statSync(`${file}-wal`, { bigint: true, throwIfNoEntry: false });
	const age = Date.now() - Number(main.mtimeMs);
	return {
		main: identityOf(file, main),
		/** Another write could still get the same time. */
		mainIsFresh: age >= 0 && age < FILE_CLOCK_STEP_MS,
		wal: wal ? identityOf(`${file}-wal`, wal) : null,
		walHeader: walHeaderOf(readStart(`${file}-wal`, WAL_HEADER_BYTES)),
		/** SQLite's own sign that a rollback journal has to be played back. */
		hasHotJournal: Boolean(readStart(`${file}-journal`, 1)[0]),
	};
}

/**
 * A copy in memory of what the database holds now, made with plain reads: SQLite cannot open the
 * files of a WAL database without writing to the `-shm`, or creating one. Throws a busy error when
 * another process keeps the database locked, or changes it too often to get a copy.
 *
 * The main file is read before the WAL. A checkpoint copies pages from the WAL into the main file,
 * so the WAL still holds every page that was read half written, unless SQLite has since begun to
 * write the WAL from the front again, and its header shows that.
 */
export function readDatabaseImage(sqlitePath: string): Database.Database {
	// SQLite keeps the `-wal` beside the file itself, not beside a symbolic link to it.
	const file = realpathSync(sqlitePath);
	const giveUpAt = performance.now() + GIVE_UP_AFTER_MS;
	let commitsToFollow = COMMITS_FOLLOWED;
	for (;;) {
		if (!isHeldExclusively(file)) {
			const before = look(file);
			const main = readFileSync(file);
			const wal = ifPresent(Buffer.alloc(0), () => readFileSync(`${file}-wal`));
			const after = look(file);

			const walHeader = walHeaderOf(wal);
			const sameWal = before.walHeader === walHeader && after.walHeader === walHeader;
			// Without a WAL nothing tells that the main file was written meanwhile but the file itself.
			const sameMain =
				walHeader !== null || (before.main === after.main && !before.mainIsFresh);
			if (sameWal && sameMain && !before.hasHotJournal && !after.hasHotJournal) {
				// A commit after the read does no harm, so a process that never pauses is not waited for.
				if (before.wal === after.wal || commitsToFollow === 0) {
					return openInMemory(withCommittedWal(main, wal));
				}
				commitsToFollow -= 1;
				continue;
			}
		}
		if (performance.now() >= giveUpAt) {
			throw new Database.SqliteError("database is locked", "SQLITE_BUSY");
		}
		sleepSync(RETRY_MS);
	}
}

function openInMemory(bytes: Buffer): Database.Database {
	// A database in memory has no WAL, and SQLite refuses to open one that says it does.
	for (const offset of JOURNAL_VERSION_AT) if (bytes[offset] === 2) bytes[offset] = 1;
	return new Database(bytes, { readonly: true });
}

/**
 * For a command that must leave whisper's files exactly as they are. All its reads see the database
 * as it was at the first one. Not for a process that has the database open itself: closing a file it
 * read would drop that connection's locks.
 */
export function createSnapshotReader(
	sqlitePath: string = getSharedSqlitePath(),
): ReturnType<typeof createStateReader> {
	let image: Database.Database | null = null;
	return createStateReader(sqlitePath, () => (image ??= readDatabaseImage(sqlitePath)));
}
