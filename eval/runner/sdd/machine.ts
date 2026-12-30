// What a real run needs from the machine, and a check that the sandbox really holds.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isInside } from "../paths.ts";
import { API_HOSTS, ensureSandboxUser, execIn, linuxSandbox, startFilterProxy, type Bind, type Sandbox } from "./sandbox.ts";
import type { Vendor } from "./transcripts.ts";

export interface Machine {
	sandbox: Sandbox;
	runRoot: string;
	gitDir: string;
	path: string;
	/** The agent CLIs' paths, as resolved from this shell's PATH. */
	commands: Record<Vendor, string>;
	commandBinds: Bind[];
	/** A folder every agent session can read; it is among `commandBinds`. */
	shared: string;
	caFile: string | null;
}

const which = (cmd: string): string | null => {
	try { return execFileSync("sh", ["-c", 'command -v "$1"', "which", cmd], { encoding: "utf8" }).trim(); } catch { return null; }
};

export function resolveMachine(input: { repoRoot: string; runRoot: string; gitDir: string; vendors: readonly Vendor[] }): Machine {
	ensureSandboxUser();
	const runRoot = resolve(input.runRoot);
	mkdirSync(runRoot, { recursive: true, mode: 0o700 });
	const need = (cmd: string): string => { const p = which(cmd); if (!p) throw new Error(`${cmd} is not on PATH`); return p; };
	const commands = { claude: "claude", codex: "codex" };
	for (const v of input.vendors) commands[v] = need(v);
	const path = [...new Set([resolve(input.gitDir), ...input.vendors.map((v) => dirname(commands[v])), dirname(need("node")), dirname(need("pnpm")), "/usr/local/bin", "/usr/bin", "/bin"])].join(":");
	const all = [input.repoRoot, runRoot, homedir()];
	const hide = all.filter((p, i) => !all.some((q, j) => i !== j && isInside(p, q) && (p !== q || j < i)));
	const shared = join(runRoot, "shared");
	mkdirSync(shared, { recursive: true });
	const ca = process.env.NODE_EXTRA_CA_CERTS ?? process.env.SSL_CERT_FILE;
	let caFile: string | null = null;
	if (ca && existsSync(ca)) { caFile = join(shared, "ca.crt"); copyFileSync(ca, caFile); }
	return { sandbox: linuxSandbox(hide), runRoot, gitDir: resolve(input.gitDir), path, commands, commandBinds: [{ from: shared, to: shared }], shared, caFile };
}

/** Runs in the sandbox with the proxy; prints one line per problem. Arguments: hosts that must work, folders that must not be visible. */
const PROBE = `
const net = require("node:net"), http = require("node:http"), fs = require("node:fs"), cp = require("node:child_process");
const [hosts, hidden] = JSON.parse(process.argv[1]);
const bad = (m) => console.log(m);
const run = (c, a) => { try { return cp.execFileSync(c, a, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
const [major, minor] = (/(\\d+)\\.(\\d+)/.exec(run("git", ["--version"]) ?? "0.0") ?? []).slice(1).map(Number);
if (!(major > 2 || (major === 2 && minor >= 46))) bad("git is " + run("git", ["--version"]) + "; 2.46 or later is needed");
if (Number(process.versions.node.split(".")[0]) < 22) bad("node is " + process.version + "; 22 or later is needed");
if (run("pnpm", ["--version"]) === null) bad("pnpm does not start");
if (run("sh", ["-c", "command -v whisper"])) bad("a whisper command is on PATH");
if (process.getuid() === 0) bad("the sandbox runs as root");
for (const p of hidden) { let n = 0; try { n = fs.readdirSync(p).filter((f) => f !== "shared").length; } catch {} if (n > 0) bad(p + " is visible"); }
const found = run("sh", ["-c", "find / \\\\( -path /proc -o -path /sys \\\\) -prune -o -name '*auto-run-remove*' -print 2>/dev/null | head -3"]);
if (found) bad("files of the finished solution are visible: " + found.replaceAll("\\n", ", "));
const orphan = run("sh", ["-c", "sleep 0.2 >/dev/null 2>&1 & echo $!"]);
run("sleep", ["1"]);
if (!orphan || fs.existsSync("/proc/" + orphan)) bad("orphaned processes are not cleaned up");
const tunnel = (host) => new Promise((done) => {
	const p = new URL(process.env.HTTPS_PROXY);
	const r = http.request({ host: p.hostname, port: p.port, method: "CONNECT", path: host + ":443", timeout: 15000 });
	r.on("connect", (res, s) => { s.destroy(); done(res.statusCode); }); r.on("timeout", () => r.destroy()); r.on("error", () => done(0)); r.end();
});
const direct = (host) => new Promise((done) => { const s = net.connect({ host, port: 443, timeout: 5000 }); s.on("connect", () => { s.destroy(); done(true); }); s.on("timeout", () => { s.destroy(); done(false); }); s.on("error", () => done(false)); });
(async () => {
	for (const h of hosts) { const c = await tunnel(h); if (c !== 200) bad("the model API host " + h + " is not reachable (" + c + ")"); }
	for (const h of ["github.com", "registry.npmjs.org"]) { if (await tunnel(h) !== 403) bad(h + " is reachable through the proxy"); if (await direct(h)) bad(h + " is reachable without the proxy"); }
	console.log("done");
	process.exit(0);
})();
`;

export async function preflight(m: Machine, vendors: readonly Vendor[], repoRoot: string): Promise<string[]> {
	const proxy = await startFilterProxy(join(m.shared, `preflight-${process.pid}.sock`), vendors.flatMap((v) => API_HOSTS[v]));
	try {
		// The probe talks to the proxy in this process, so it cannot be run synchronously.
		const online = await probe(m, proxy.socket, PROBE, JSON.stringify([vendors.flatMap((v) => API_HOSTS[v]), [repoRoot, m.runRoot, homedir()]]));
		const lines = online.split("\n").filter(Boolean);
		if (lines.pop() !== "done") return [`the sandbox probe did not finish: ${online.trim().slice(-500)}`];
		const loop = execIn(m.sandbox, { cmd: "node", args: ["-e", 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{require("node:net").connect(s.address().port,"127.0.0.1",()=>process.exit(0)).on("error",()=>process.exit(1))})'], cwd: "/", env: { PATH: m.path }, binds: [], proxySocket: null }, 20);
		if (loop.status !== 0) lines.push(`loopback does not work in the offline sandbox: ${loop.stderr.trim()}`);
		return lines;
	} finally { proxy.close(); }
}

async function probe(m: Machine, proxySocket: string, script: string, arg: string): Promise<string> {
	const { execFile } = await import("node:child_process");
	const w = m.sandbox.wrap({ cmd: "node", args: ["-e", script, arg], cwd: "/", env: { PATH: m.path }, binds: m.commandBinds, proxySocket });
	return new Promise((done) => { execFile(w.cmd, w.args, { cwd: w.cwd, env: w.env, encoding: "utf8", timeout: 90_000, killSignal: "SIGKILL" }, (_e, stdout, stderr) => { done(stdout + stderr); }); });
}
