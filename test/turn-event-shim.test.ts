import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server, type Socket } from "node:net";
import { execFileSync, spawn } from "node:child_process";
import {
	closeSync,
	constants as fsConstants,
	mkdtempSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { CLAUDE_DENY_MESSAGE } from "../packages/cli/src/bin/turn-event-shim-deny.ts";

// Workspace-id mirror so the test computes the same socket the shim will target.
function wsId(cwd: string): string {
	return createHash("sha256").update(realpathSync(cwd)).digest("hex").slice(0, 16);
}

// Node 26 supports --experimental-strip-types for running .ts files directly.
// This is the mechanism available in this repo (no tsx on PATH, no built dist
// at test time, but Node 26 is available).
const shimPath = join(
	__dirname,
	"..",
	"packages",
	"cli",
	"src",
	"bin",
	"turn-event-shim.ts",
);

describe("turn-event-shim", () => {
	let server: Server | undefined;
	afterEach(() => server?.close());

	it.each([
		{ label: "without --event", event: undefined },
		{ label: "with --event Stop", event: "Stop" },
	])("forwards the raw claude payload in an envelope to the mount socket and writes an arrival log ($label)", async ({ event }) => {
		const stateRoot = mkdtempSync(join(tmpdir(), "aiw-shim-"));
		const socketsDir = join(stateRoot, "sockets");
		const logsDir = join(stateRoot, "logs");
		const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aiw-ws-")));
		const sockPath = join(socketsDir, `${wsId(cwd)}-claude.sock`);

		const received: string[] = [];
		await new Promise<void>((resolve) => {
			mkdirSync(socketsDir, { recursive: true });
			server = createServer((conn) => {
				let buf = "";
				conn.on("data", (d) => (buf += d.toString("utf8")));
				conn.on("end", () => {
					received.push(buf);
				});
			});
			server.listen(sockPath, resolve);
		});

		const payload = JSON.stringify({
			session_id: "s1",
			cwd,
			last_assistant_message: "done",
			transcript_path: "/nope.jsonl",
		});

		await new Promise<void>((resolve, reject) => {
			const child = spawn(
				process.execPath,
				[
					"--experimental-strip-types",
					shimPath,
					"--provider",
					"claude",
					"--socket-dir",
					socketsDir,
					"--log-dir",
					logsDir,
					...(event ? ["--event", event] : []),
				],
				{ stdio: ["pipe", "inherit", "inherit"] },
			);
			child.stdin.write(payload);
			child.stdin.end();
			child.on("exit", () => resolve());
			child.on("error", reject);
		});

		// Wait briefly for the server's end event to fire after child exits.
		await new Promise((r) => setTimeout(r, 100));

		// The mount received exactly one envelope carrying the RAW provider payload;
		// normalization (incl. claude transcript read) happens mount-side in the
		// listener via the EventReceiver, NOT in the dependency-free shim.
		expect(received).toHaveLength(1);
		const envelope = JSON.parse(received[0]!) as {
			provider: string;
			raw: string;
			receivedAt: string;
		};
		expect(envelope.provider).toBe("claude");
		expect(typeof envelope.raw).toBe("string");
		expect(
			(JSON.parse(envelope.raw) as { last_assistant_message: string })
				.last_assistant_message,
		).toBe("done");
		expect(envelope.receivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
		if (event) expect(envelope).toHaveProperty("event", event);
		else expect(envelope).not.toHaveProperty("event");

		// An arrival log line was appended.
		const logFile = readdirSync(logsDir).find((f) => f.startsWith("turn-events-"));
		expect(logFile).toBeDefined();
		const logLine = JSON.parse(
			readFileSync(join(logsDir, logFile!), "utf8").trim(),
		) as { provider: string; connect: string };
		expect(logLine.provider).toBe("claude");
		expect(logLine.connect).toBe("ok");
	});

	it("routes an agy payload (no cwd) via --workspace-id, tags the event, and prints the allow decision", async () => {
		const stateRoot = mkdtempSync(join(tmpdir(), "aiw-shim-agy-"));
		const socketsDir = join(stateRoot, "sockets");
		const logsDir = join(stateRoot, "logs");
		const wid = "abc123def4567890";
		const sockPath = join(socketsDir, `${wid}-agy.sock`);

		const received: string[] = [];
		await new Promise<void>((resolve) => {
			mkdirSync(socketsDir, { recursive: true });
			server = createServer((conn) => {
				let buf = "";
				conn.on("data", (d) => (buf += d.toString("utf8")));
				conn.on("end", () => received.push(buf));
			});
			server.listen(sockPath, resolve);
		});

		// Verified agy Stop payload shape: conversationId + fullyIdle, NO cwd.
		const payload = JSON.stringify({
			conversationId: "c-1",
			fullyIdle: true,
			terminationReason: "NO_TOOL_CALL",
			transcriptPath: "/t.jsonl",
			workspacePaths: [],
		});

		let stdoutBuf = "";
		await new Promise<void>((resolve, reject) => {
			const child = spawn(
				process.execPath,
				[
					"--experimental-strip-types",
					shimPath,
					"--provider",
					"agy",
					"--socket-dir",
					socketsDir,
					"--log-dir",
					logsDir,
					"--workspace-id",
					wid,
					"--event",
					"Stop",
				],
				// Capture stdout to assert the decision-hook allow response.
				{ stdio: ["pipe", "pipe", "inherit"] },
			);
			child.stdout.on("data", (d: Buffer) => (stdoutBuf += d.toString("utf8")));
			child.stdin.write(payload);
			child.stdin.end();
			child.on("exit", () => resolve());
			child.on("error", reject);
		});
		await new Promise((r) => setTimeout(r, 100));

		expect(received).toHaveLength(1);
		const envelope = JSON.parse(received[0]!) as {
			provider: string;
			raw: string;
			event: string;
		};
		expect(envelope.provider).toBe("agy");
		expect(envelope.event).toBe("Stop");
		expect((JSON.parse(envelope.raw) as { conversationId: string }).conversationId).toBe("c-1");
		// Decision-hook contract: agy must receive {"decision":"allow"} on stdout.
		expect(stdoutBuf).toContain('{"decision":"allow"}');

		// The arrival log records the agy event tag (Stop vs heartbeat) for debugging.
		const logFile = readdirSync(logsDir).find((f) => f.startsWith("turn-events-"));
		expect(logFile).toBeDefined();
		const logLine = JSON.parse(
			readFileSync(join(logsDir, logFile!), "utf8").trim(),
		) as { provider: string; event: string; connect: string };
		expect(logLine.provider).toBe("agy");
		expect(logLine.event).toBe("Stop");
		expect(logLine.connect).toBe("ok");
	});

	it("prints the allow decision even when an agy event cannot be routed (no --workspace-id, no cwd)", async () => {
		const stateRoot = mkdtempSync(join(tmpdir(), "aiw-shim-agy-noroute-"));
		const socketsDir = join(stateRoot, "sockets");
		const logsDir = join(stateRoot, "logs");

		// A PreToolUse payload with no cwd AND no --workspace-id arg → unroutable.
		const payload = JSON.stringify({
			conversationId: "c-1",
			stepIdx: 3,
			toolCall: { name: "run_command", args: {} },
		});

		let stdoutBuf = "";
		await new Promise<void>((resolve, reject) => {
			const child = spawn(
				process.execPath,
				[
					"--experimental-strip-types",
					shimPath,
					"--provider",
					"agy",
					"--socket-dir",
					socketsDir,
					"--log-dir",
					logsDir,
					"--event",
					"PreToolUse",
				],
				{ stdio: ["pipe", "pipe", "inherit"] },
			);
			child.stdout.on("data", (d: Buffer) => (stdoutBuf += d.toString("utf8")));
			child.stdin.write(payload);
			child.stdin.end();
			child.on("exit", () => resolve());
			child.on("error", reject);
		});

		// The event is dropped (nothing to route to), but the decision hook must
		// STILL emit allow on the early-exit path — else PreToolUse blocks agy.
		expect(stdoutBuf).toContain('{"decision":"allow"}');
	});

	describe("claude --deny", () => {
		// Budgets are net of node startup (see baselineMs): the normal path finishes
		// inside the 300 ms watchdog; watchdog-bound cases get 100 ms slack on it.
		const NORMAL_BUDGET_MS = 300;
		const WATCHDOG_BUDGET_MS = 400;
		const expectedDeny = {
			hookSpecificOutput: {
				hookEventName: "PermissionRequest",
				decision: { behavior: "deny", message: CLAUDE_DENY_MESSAGE, interrupt: false },
			},
		};

		function denyDirs(cwd?: string) {
			const stateRoot = mkdtempSync(join(tmpdir(), "aiw-shim-deny-"));
			const socketsDir = join(stateRoot, "sockets");
			mkdirSync(socketsDir, { recursive: true });
			const ws = cwd ?? realpathSync(mkdtempSync(join(tmpdir(), "aiw-ws-")));
			return {
				socketsDir,
				logsDir: join(stateRoot, "logs"),
				cwd: ws,
				sockPath: join(socketsDir, `${wsId(ws)}-claude.sock`),
			};
		}

		function permissionPayload(cwd: string): string {
			return JSON.stringify({
				cwd,
				hook_event_name: "PermissionRequest",
				tool_name: "Bash",
				tool_input: { command: "rm -rf x" },
			});
		}

		function listen(sockPath: string, onConn: (conn: Socket) => void): Promise<void> {
			return new Promise<void>((resolve) => {
				server = createServer(onConn);
				server.listen(sockPath, resolve);
			});
		}

		function spawnMs(args: string[]): Promise<number> {
			return new Promise((resolve, reject) => {
				const started = performance.now();
				const child = spawn(process.execPath, args, { stdio: "ignore" });
				child.on("exit", () => resolve(performance.now() - started));
				child.on("error", reject);
			});
		}

		// Median wall time of a bare strip-types node, sampled right before the
		// shim run so both see the same machine load.
		async function baselineMs(): Promise<number> {
			const samples: number[] = [];
			for (let i = 0; i < 3; i++) {
				samples.push(await spawnMs(["--experimental-strip-types", "-e", ""]));
			}
			return samples.sort((a, b) => a - b)[1]!;
		}

		async function runDeny(opts: {
			socketsDir: string;
			logsDir: string;
			payload: string;
			endStdin?: boolean;
			stdout?: number;
		}): Promise<{ code: number | null; stdout: string; netMs: number }> {
			const baseline = await baselineMs();
			const result = await spawnDeny(opts);
			return { code: result.code, stdout: result.stdout, netMs: result.ms - baseline };
		}

		function spawnDeny(opts: {
			socketsDir: string;
			logsDir: string;
			payload: string;
			endStdin?: boolean;
			stdout?: number;
		}): Promise<{ code: number | null; stdout: string; ms: number }> {
			return new Promise((resolve, reject) => {
				const started = performance.now();
				const child = spawn(
					process.execPath,
					[
						"--experimental-strip-types",
						shimPath,
						"--provider",
						"claude",
						"--socket-dir",
						opts.socketsDir,
						"--log-dir",
						opts.logsDir,
						"--event",
						"PermissionRequest",
						"--deny",
					],
					{ stdio: ["pipe", opts.stdout ?? "pipe", "inherit"] },
				);
				const stdin = child.stdin!;
				let stdout = "";
				child.stdout?.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
				stdin.write(opts.payload);
				if (opts.endStdin !== false) stdin.end();
				child.on("exit", (code) => {
					const ms = performance.now() - started;
					stdin.destroy();
					// Let the stdout pipe drain into the buffer before resolving.
					setImmediate(() => resolve({ code, stdout, ms }));
				});
				child.on("error", reject);
			});
		}

		it("denies within budget and forwards the PermissionRequest envelope", async () => {
			const dirs = denyDirs();
			const received: string[] = [];
			await listen(dirs.sockPath, (conn) => {
				let buf = "";
				conn.on("data", (d) => (buf += d.toString("utf8")));
				conn.on("end", () => received.push(buf));
			});

			const result = await runDeny({ ...dirs, payload: permissionPayload(dirs.cwd) });
			await new Promise((r) => setTimeout(r, 100));

			expect(result.code).toBe(0);
			expect(result.netMs).toBeLessThan(NORMAL_BUDGET_MS);
			expect(JSON.parse(result.stdout)).toEqual(expectedDeny);
			expect(received).toHaveLength(1);
			const envelope = JSON.parse(received[0]!) as { provider: string; event: string; raw: string };
			expect(envelope.provider).toBe("claude");
			expect(envelope.event).toBe("PermissionRequest");
			expect((JSON.parse(envelope.raw) as { tool_name: string }).tool_name).toBe("Bash");
		});

		it("denies within budget when no mount socket exists", async () => {
			const dirs = denyDirs();
			const result = await runDeny({ ...dirs, payload: permissionPayload(dirs.cwd) });
			expect(result.code).toBe(0);
			expect(result.netMs).toBeLessThan(NORMAL_BUDGET_MS);
			expect(JSON.parse(result.stdout)).toEqual(expectedDeny);
			const logFile = readdirSync(dirs.logsDir).find((f) => f.startsWith("turn-events-"));
			expect(logFile).toBeDefined();
			const logLine = JSON.parse(
				readFileSync(join(dirs.logsDir, logFile!), "utf8").trim(),
			) as { provider: string; event: string; connect: string };
			expect(logLine).toMatchObject({
				provider: "claude",
				event: "PermissionRequest",
				connect: "refused",
			});
		});

		it("denies within budget when the socket accepts but never reads", async () => {
			const dirs = denyDirs();
			const held: Socket[] = [];
			await listen(dirs.sockPath, (conn) => {
				conn.pause();
				held.push(conn);
			});
			try {
				const result = await runDeny({ ...dirs, payload: permissionPayload(dirs.cwd) });
				expect(result.code).toBe(0);
				expect(result.netMs).toBeLessThan(NORMAL_BUDGET_MS);
				expect(JSON.parse(result.stdout)).toEqual(expectedDeny);
			} finally {
				for (const conn of held) conn.destroy();
			}
		});

		it("denies within budget when stdin is held open", async () => {
			const dirs = denyDirs();
			const result = await runDeny({
				...dirs,
				payload: permissionPayload(dirs.cwd),
				endStdin: false,
			});
			expect(result.code).toBe(0);
			expect(result.netMs).toBeLessThan(WATCHDOG_BUDGET_MS);
			expect(JSON.parse(result.stdout)).toEqual(expectedDeny);
		});

		// macOS only: there, Node writes to a pipe stdout asynchronously, so a full
		// pipe leaves the write callback pending and the watchdog must exit 1. On
		// Linux pipe stdout is written synchronously and a full pipe blocks the
		// event loop; Claude's hook timeout + onFailure "block" covers that case.
		it.runIf(process.platform === "darwin")(
			"exits 1 within budget when the decision cannot be flushed",
			async () => {
				const dirs = denyDirs();
				const fifo = join(mkdtempSync(join(tmpdir(), "aiw-fifo-")), "stdout");
				execFileSync("mkfifo", [fifo]);
				// Read end first (non-blocking, so it does not wait for a writer), and never read.
				const readFd = openSync(fifo, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
				const writeFd = openSync(fifo, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK);
				try {
					const chunk = Buffer.alloc(4096, "x");
					for (;;) {
						try {
							writeSync(writeFd, chunk);
						} catch (err) {
							if ((err as NodeJS.ErrnoException).code === "EAGAIN") break;
							throw err;
						}
					}
					for (;;) {
						try {
							writeSync(writeFd, chunk, 0, 1);
						} catch (err) {
							if ((err as NodeJS.ErrnoException).code === "EAGAIN") break;
							throw err;
						}
					}
					const result = await runDeny({
						...dirs,
						payload: permissionPayload(dirs.cwd),
						stdout: writeFd,
					});
					expect(result.code).toBe(1);
					expect(result.netMs).toBeLessThan(WATCHDOG_BUDGET_MS);
				} finally {
					closeSync(writeFd);
					closeSync(readFd);
				}
			},
		);
	});
});
