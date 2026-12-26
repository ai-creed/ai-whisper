import { statSync } from "node:fs";
import Database from "better-sqlite3";
import { isBusy } from "./state-reader.js";

/**
 * True when another process holds the database so that nobody else may read it. The check asks
 * SQLite for exclusive locking mode: it then wants the lock on the database file before it touches a
 * `-wal` or `-shm`, and a read-only connection never gets that lock. So nothing is ever opened, but
 * the refusal is a busy error only when someone holds the file.
 *
 * Not for a process that has the database open itself: SQLite answers it with a busy error too.
 */
export function isHeldExclusively(file: string): boolean {
	// Beside an empty database file, even a read-only connection deletes the `-wal`.
	if (statSync(file).size === 0) return false;
	const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
	try {
		db.pragma("locking_mode = EXCLUSIVE");
		db.prepare("SELECT name FROM sqlite_master LIMIT 1").get();
		return false;
	} catch (error) {
		return isBusy(error);
	} finally {
		db.close();
	}
}
