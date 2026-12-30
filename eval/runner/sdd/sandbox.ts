// Where agent sessions and agent-written code run: another user, only the folders they need, only the model API on the network.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { userInfo } from "node:os";
import type { Vendor } from "./transcripts.ts";

export interface Bind { from: string; to: string }
export interface SandboxCommand {
	cmd: string;
	args: string[];
	/** As the command sees it: a bind target or a path under one. */
	cwd: string;
	env: Record<string, string>;
	binds: Bind[];
	/** The filter proxy's socket, in a bound folder. Null: no network at all. */
	proxySocket: string | null;
}

export interface Sandbox {
	readonly name: "linux" | "none";
	wrap(c: SandboxCommand): { cmd: string; args: string[]; cwd: string; env: Record<string, string> };
	/** Hands a folder the runner made to the sandbox user. */
	own(path: string): void;
}

/** For fakes and tests only: no isolation, and binds are resolved to their real folders. */
export const noSandbox: Sandbox = {
	name: "none",
	wrap: ({ cmd, args, cwd, env, binds }) => {
		const real = (p: string): string => {
			const b = binds.find((x) => p === x.to || p.startsWith(`${x.to}/`));
			return b ? b.from + p.slice(b.to.length) : p;
		};
		return { cmd: real(cmd), args: args.map(real), cwd: real(cwd), env: Object.fromEntries(Object.entries(env).map(([k, v]) => [k, real(v)])) };
	},
	own: () => undefined,
};

export const SANDBOX_USER = "whisper-eval";
const PROXY_PORT = 18080;
const PROXY_URL = `http://127.0.0.1:${PROXY_PORT}`;
const FORWARD = `const net=require("node:net");net.createServer((c)=>{const u=net.connect(process.argv[1]);c.on("error",()=>u.destroy());u.on("error",()=>c.destroy());c.pipe(u).pipe(c)}).listen(${PROXY_PORT},"127.0.0.1",()=>require("node:fs").writeFileSync("/tmp/.proxy-ready",""))`;

/*
 * $1 = binds as "from<TAB>to" lines, $2 = folders to hide, one per line, $3 = working folder,
 * $4 = the proxy's socket or nothing; the rest is the command.
 * The network has loopback only. With a socket, a forwarder makes the proxy appear on 127.0.0.1, so there is no other way out.
 * Sources are staged under /mnt first, because hiding the run root would hide them too.
 */
const ENTER = `set -eu
binds=$1; hide=$2; dir=$3; socket=$4; shift 4
mount --make-rprivate /
if command -v ip >/dev/null; then ip link set lo up
else python3 -c 'import fcntl,socket,struct; fcntl.ioctl(socket.socket(), 0x8914, struct.pack("16sH", b"lo", 0x49))'; fi
mount -t tmpfs tmpfs /mnt
i=0
while IFS="$(printf '\\t')" read -r from to; do [ -n "$from" ] || continue; i=$((i+1)); mkdir "/mnt/$i"; mount --bind "$from" "/mnt/$i"; done <<EOF
$binds
EOF
while IFS= read -r h; do [ -n "$h" ] || continue; mount -t tmpfs -o mode=755 tmpfs "$h"; done <<EOF
$hide
EOF
mount -t tmpfs -o mode=1777 tmpfs /tmp
i=0
while IFS="$(printf '\\t')" read -r from to; do [ -n "$from" ] || continue; i=$((i+1)); mkdir -p "$to"; mount --move "/mnt/$i" "$to"; done <<EOF
$binds
EOF
cd "$dir"
as_user="setpriv --reuid ${SANDBOX_USER} --regid ${SANDBOX_USER} --clear-groups --no-new-privs --"
if [ -n "$socket" ]; then
	$as_user node -e '${FORWARD}' "$socket" </dev/null >/dev/null 2>&1 &
	n=0
	until [ -e /tmp/.proxy-ready ]; do n=$((n+1)); [ $n -lt 100 ] || { echo "the proxy forwarder did not start" >&2; exit 97; }; sleep 0.1; done
fi
# Not exec: this shell is process 1 here, and only process 1 can clean up orphans. A dead one left behind still looks alive.
$as_user "$@" || exit $?
exit 0`;

/** Needs root and Linux. Every namespace, and every process in it, ends with the command. */
export function linuxSandbox(hide: readonly string[]): Sandbox {
	const hidden = hide.filter((p) => existsSync(p));
	return {
		name: "linux",
		wrap: ({ cmd, args, cwd, env, binds, proxySocket }) => ({
			cmd: "unshare",
			args: ["--mount", "--pid", "--fork", "--kill-child", "--mount-proc", "--net", "sh", "-c", ENTER, "enter", binds.map((b) => `${b.from}\t${b.to}`).join("\n"), hidden.join("\n"), cwd, proxySocket ?? "", cmd, ...args],
			cwd: "/",
			env: proxySocket ? { ...env, HTTPS_PROXY: PROXY_URL, HTTP_PROXY: PROXY_URL, NO_PROXY: "127.0.0.1,localhost" } : env,
		}),
		own: (path) => { execFileSync("chown", ["-Rh", `${SANDBOX_USER}:${SANDBOX_USER}`, path]); },
	};
}

export function ensureSandboxUser(): void {
	if (process.platform !== "linux" || userInfo().uid !== 0) throw new Error("the sandbox needs Linux and root; run the eval in a container");
	if (spawnSync("id", [SANDBOX_USER]).status !== 0) execFileSync("useradd", ["--system", "--user-group", "--no-create-home", "--shell", "/bin/bash", SANDBOX_USER]);
}

export const API_HOSTS: Record<Vendor, readonly string[]> = {
	claude: ["api.anthropic.com"],
	codex: ["chatgpt.com", "auth.openai.com"],
};

export interface FilterProxy { socket: string; denied: Record<string, number>; close: () => void }

/** An HTTPS proxy on a Unix socket that tunnels to the listed hosts only, through this machine's own proxy when there is one. */
export async function startFilterProxy(socket: string, hosts: readonly string[], upstream = process.env.HTTPS_PROXY ?? process.env.https_proxy): Promise<FilterProxy> {
	const denied: Record<string, number> = {};
	const deny = (what: string): void => { denied[what] = (denied[what] ?? 0) + 1; };
	const server = http.createServer((req, res) => { deny(req.url ?? "?"); res.writeHead(403).end(); });
	server.on("connect", (req, client: net.Socket, head: Buffer) => {
		const target = req.url ?? "";
		client.on("error", () => client.destroy());
		if (!hosts.some((h) => target === `${h}:443`)) { deny(target); client.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
		const via = upstream ? new URL(upstream) : null;
		const remote = via ? net.connect(Number(via.port || 80), via.hostname) : net.connect(443, target.slice(0, -4));
		remote.on("error", () => client.destroy());
		client.on("close", () => remote.destroy());
		remote.on("close", () => client.destroy());
		remote.once("connect", () => {
			if (via) {
				const auth = via.username ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(via.username)}:${decodeURIComponent(via.password)}`).toString("base64")}\r\n` : "";
				remote.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
			} else client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			if (head.length > 0) remote.write(head);
			remote.pipe(client);
			client.pipe(remote);
		});
	});
	await new Promise<void>((resolve) => server.listen(socket, resolve));
	chmodSync(socket, 0o666);
	return { socket, denied, close: () => { server.close(); server.closeAllConnections(); } };
}

export interface ExecResult { status: number | null; stdout: string; stderr: string; timedOut: boolean }

/** Runs a short command in the sandbox and waits for it. */
export function execIn(sandbox: Sandbox, c: SandboxCommand, timeoutSeconds: number): ExecResult {
	const w = sandbox.wrap(c);
	const r = spawnSync(w.cmd, w.args, { cwd: w.cwd, env: w.env, encoding: "utf8", timeout: timeoutSeconds * 1000, killSignal: "SIGKILL", maxBuffer: 256 * 1024 * 1024 });
	return { status: r.status, stdout: r.stdout ?? "", stderr: (r.stderr ?? "") + (r.error ? `\n${r.error.message}` : ""), timedOut: (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" };
}
