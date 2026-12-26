// The process behind database-process.ts: runs the `<n>.js` files of its folder in order and answers
// each with `<n>.done`, which holds the error if there was one.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const Database = createRequire(import.meta.url)("better-sqlite3");
const [, , file, folder] = process.argv;
const parent = process.ppid;

// Kept here, because a connection that nothing refers to is collected, which closes it.
let db = null;
const connect = () => (db = new Database(file));
const open = () => {
	connect();
	db.pragma("journal_mode = WAL");
	db.pragma("wal_autocheckpoint = 0");
	return db;
};

let work = () => {};
const between = (next) => (work = next);

for (let n = 0; process.ppid === parent; ) {
	const name = path.join(folder, String(n));
	if (!existsSync(`${name}.js`)) {
		work();
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
		continue;
	}
	let failure = "";
	try {
		const code = readFileSync(`${name}.js`, "utf8");
		new Function("db", "open", "connect", "between", code)(db, open, connect, between);
	} catch (error) {
		failure = String(error?.stack ?? error);
	}
	writeFileSync(`${name}.tmp`, failure);
	renameSync(`${name}.tmp`, `${name}.done`);
	n += 1;
}
