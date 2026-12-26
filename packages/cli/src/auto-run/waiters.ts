import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runDir } from "./run-store.js";
import { isHostAlive } from "./wait.js";

export interface WaiterRecord {
	pid: number;
	startTime: string;
	origin: string | null;
	at: string;
}

export type WaiterAlive = (waiter: Pick<WaiterRecord, "pid" | "startTime">) => boolean;

export const defaultWaiterAlive: WaiterAlive = ({ pid, startTime }) =>
	isHostAlive({ pid, startTime });

function waitersDir(runId: string): string {
	return path.join(runDir(runId), "waiters");
}

// The record only reports who is waiting; failing to delete one must not change what `wait` returns.
function tryRemove(file: string): void {
	try {
		rmSync(file, { force: true });
	} catch {
		// A record left behind stops counting once its process exits.
	}
}

/** Never creates the run's folder: `auto-run remove` may have just deleted it. */
function makeWaitersDir(dir: string): void {
	try {
		mkdirSync(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
}

/** Records a waiter and returns its remover. A record that cannot be written is skipped. */
export function writeWaiter(runId: string, record: WaiterRecord): () => void {
	const dir = waitersDir(runId);
	const target = path.join(dir, `${record.pid}-${randomBytes(4).toString("hex")}.json`);
	const tmp = `${target}.tmp`;
	try {
		makeWaitersDir(dir);
		writeFileSync(tmp, `${JSON.stringify(record)}\n`);
		renameSync(tmp, target);
	} catch {
		tryRemove(tmp);
	}
	return () => tryRemove(target);
}

function parseWaiter(file: string): WaiterRecord | null {
	try {
		const value = JSON.parse(readFileSync(file, "utf8")) as Partial<WaiterRecord> | null;
		if (
			typeof value?.pid !== "number" ||
			!Number.isInteger(value.pid) ||
			value.pid <= 0 ||
			typeof value.startTime !== "string" ||
			typeof value.at !== "string" ||
			(value.origin !== null && typeof value.origin !== "string")
		) {
			return null;
		}
		return value as WaiterRecord;
	} catch {
		return null;
	}
}

/** The readable records of a run, in file name order. */
function readWaiters(runId: string): { file: string; waiter: WaiterRecord }[] {
	const dir = waitersDir(runId);
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	return names
		.filter((name) => name.endsWith(".json"))
		.sort()
		.flatMap((name) => {
			const file = path.join(dir, name);
			const waiter = parseWaiter(file);
			return waiter ? [{ file, waiter }] : [];
		});
}

export function pruneDeadWaiters(runId: string, alive: WaiterAlive): void {
	for (const { file, waiter } of readWaiters(runId)) {
		if (!alive(waiter)) tryRemove(file);
	}
}

export function readSupervisor(
	runId: string,
	alive: WaiterAlive,
): { origin: string | null; since: string } | null {
	let newest: WaiterRecord | null = null;
	for (const { waiter } of readWaiters(runId)) {
		if (newest !== null && waiter.at < newest.at) continue;
		if (alive(waiter)) newest = waiter;
	}
	return newest && { origin: newest.origin, since: newest.at };
}
