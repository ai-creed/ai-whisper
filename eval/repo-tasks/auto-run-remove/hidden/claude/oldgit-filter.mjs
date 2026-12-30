// Stands in for `git update-ref --stdin` of a git older than 2.46: passes everything through to the
// real git, except that any `symref-*` instruction is an unknown command and ends the process.
import { spawn } from "node:child_process";
const [real, ...args] = process.argv.slice(2);
const child = spawn(real, args, { stdio: ["pipe", "inherit", "inherit"] });
let seen = "";
let refused = false;
process.stdin.on("data", (chunk) => {
	if (refused) return;
	seen += chunk.toString("latin1");
	const hit = /(?:^|[\n\0])(symref-[^\n\0]*)/.exec(seen);
	if (hit) {
		refused = true;
		child.once("exit", () => {
			process.stderr.write(`fatal: unknown command: ${hit[1]}\n`, () => process.exit(128));
		});
		child.kill("SIGTERM"); // git removes its own lock files on SIGTERM
		return;
	}
	child.stdin.write(chunk);
});
process.stdin.on("end", () => child.stdin.end());
child.stdin.on("error", () => {});
child.on("exit", (code, signal) => { if (!refused) process.exit(code ?? (signal ? 143 : 1)); });
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => { child.kill(s); });
