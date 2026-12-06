// The Claude PermissionRequest deny path of the turn-event shim, used in
// unattended (auto-run) mounts. Claude reads a hook's stdout only after the hook
// exits, and an exit 0 with empty stdout shows the dialog, so this path answers
// first, forwards best-effort within a 300 ms budget, and never exits 0 without
// a flushed decision. Nothing here may block the event loop (no *Sync calls)
// and it imports only node: builtins, so the watchdog can always fire; a
// compiled-output test (test/turn-event-shim-deny-compiled.test.ts) enforces it.
import { connect } from "node:net";
import { appendFile, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

export const CLAUDE_DENY_MESSAGE =
	"Denied by ai-whisper: this is an unattended run and nobody can approve this command. Do not retry it as written. Make file edits with the Edit/Write tools, put scripts in a file and run that file, and keep each Bash command short and single-purpose.";

const WATCHDOG_MS = 300;

function extractCwd(raw: string): string {
	try {
		const p = JSON.parse(raw) as Record<string, unknown>;
		return typeof p["cwd"] === "string" ? p["cwd"] : "";
	} catch {
		return "";
	}
}

// Awaited before the forward reports done, so process.exit cannot cut it off;
// the watchdog still bounds the total time.
function logArrival(logDir: string, entry: Record<string, unknown>): Promise<void> {
	const ts = String(entry["ts"]);
	return mkdir(logDir, { recursive: true })
		.then(() =>
			appendFile(
				join(logDir, `turn-events-${ts.slice(0, 10)}.jsonl`),
				JSON.stringify(entry) + "\n",
			),
		)
		.catch(() => {
			/* logging must never throw */
		});
}

// libuv's uv_stream_set_blocking, reached through the stream handle; a stdout
// that is a file or has no such handle is left as is.
function setStdoutNonBlocking(): void {
	const handle = (process.stdout as unknown as { _handle?: { setBlocking?: (b: boolean) => number } })
		._handle;
	if (typeof handle?.setBlocking === "function") handle.setBlocking(false);
}

export function runDenyPath(opts: {
	socketDir: string;
	logDir: string;
	event: string | undefined;
}): void {
	// Any crash or unplanned exit is a hook failure, which onFailure "block" denies.
	process.exitCode = 1;
	let flushed = false;
	let forwarded = false;
	const exit = () => process.exit(flushed ? 0 : 1);
	const maybeExit = () => {
		if (flushed && forwarded) exit();
	};
	// Not unref'd: it must fire while stdin is still open.
	setTimeout(exit, WATCHDOG_MS);

	const decision = JSON.stringify({
		hookSpecificOutput: {
			hookEventName: "PermissionRequest",
			decision: { behavior: "deny", message: CLAUDE_DENY_MESSAGE, interrupt: false },
		},
	});
	try {
		// Node may write a pipe stdout synchronously (Linux), so a full pipe would
		// block the event loop and the watchdog with it. A non-blocking fd makes a
		// full pipe leave the write queued, so the watchdog exits 1.
		setStdoutNonBlocking();
		process.stdout.write(decision, (err) => {
			if (err) return;
			flushed = true;
			maybeExit();
		});
	} catch {
		/* unflushed: the watchdog exits 1 */
	}

	const forwardDone = () => {
		forwarded = true;
		maybeExit();
	};
	const receivedAt = new Date().toISOString();
	let raw = "";
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", (chunk: string) => (raw += chunk));
	process.stdin.on("error", forwardDone);
	process.stdin.on("end", () => {
		void forward(raw, receivedAt, opts).then(forwardDone, forwardDone);
	});
}

async function forward(
	raw: string,
	receivedAt: string,
	opts: { socketDir: string; logDir: string; event: string | undefined },
): Promise<void> {
	const provider = "claude";
	const event = opts.event;
	const cwd = extractCwd(raw);
	const log = (socket: string, connectResult: string, bytes: number) =>
		logArrival(opts.logDir, {
			ts: receivedAt,
			provider,
			...(event ? { event } : {}),
			cwd,
			socket,
			connect: connectResult,
			bytes,
		});
	let wid = "";
	try {
		if (cwd) wid = createHash("sha256").update(await realpath(cwd)).digest("hex").slice(0, 16);
	} catch {
		wid = "";
	}
	if (!wid) {
		await log("", "error", raw.length);
		return;
	}
	const socketPath = join(opts.socketDir, `${wid}-${provider}.sock`);
	const out = JSON.stringify({ provider, ...(event ? { event } : {}), raw, receivedAt });
	await new Promise<void>((resolve) => {
		const sock = connect(socketPath);
		let settled = false;
		const done = (result: "ok" | "refused" | "error") => {
			if (settled) return;
			settled = true;
			sock.end();
			void log(socketPath, result, out.length).then(resolve);
		};
		sock.on("connect", () => {
			sock.write(out, (err) => done(err ? "error" : "ok"));
		});
		sock.on("error", (err: NodeJS.ErrnoException) => {
			done(err.code === "ECONNREFUSED" || err.code === "ENOENT" ? "refused" : "error");
		});
	});
}
