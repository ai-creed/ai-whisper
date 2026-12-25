import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { AgentType } from "@ai-whisper/shared";
import { createBrokerRuntime } from "@ai-whisper/broker";
import { Argument, Command, InvalidArgumentError, Option } from "commander";
import {
	agentChoiceParser,
	parseAgentArgument,
	parseSkillTargetArgument,
	SKILL_TARGET_CHOICES,
} from "./runtime/agent-argument.js";
import { waitForBrokerReady } from "./runtime/wait-for-broker-ready.js";
import { runCollabMount } from "./commands/collab/mount.js";
import { runCollabInspect } from "./commands/collab/inspect.js";
import { runCollabRecover } from "./commands/collab/recover.js";
import { runCollabReconnect } from "./commands/collab/reconnect.js";
import { runCollabRelayMonitor } from "./commands/collab/relay-monitor.js";
import { runCollabDashboard } from "./commands/collab/dashboard.js";
import {
	recordLaunchedSessions,
	runCollabStart,
} from "./commands/collab/start.js";
import { runCollabStatus } from "./commands/collab/status.js";
import { runCollabStop } from "./commands/collab/stop.js";
import { runCollabPurge } from "./commands/collab/purge.js";
import { runCollabTell } from "./commands/collab/tell.js";
import { spawnBrokerDaemon } from "./runtime/broker-daemon.js";
import {
	chooseLaunchMode,
	detectTmux,
	launchSessions,
} from "./runtime/launcher.js";
import { isPortFree } from "./runtime/port-utils.js";
import { getSharedSqlitePath } from "./runtime/state-root.js";
import {
	parseCallerAgent,
	runWorkflowStart,
} from "./commands/workflow/start.js";
import { runWorkflowList } from "./commands/workflow/list.js";
import { runWorkflowInspect } from "./commands/workflow/inspect.js";
import { runWorkflowResume } from "./commands/workflow/resume.js";
import { runWorkflowPause } from "./commands/workflow/pause.js";
import { runWorkflowCancel } from "./commands/workflow/cancel.js";
import { runWorkflowComplete } from "./commands/workflow/complete.js";
import { resolveShowResult } from "./commands/handoff/show.js";
import { resolveReplyResult } from "./commands/handoff/reply.js";
import { resolveTurnDoneResult } from "./commands/turn/done.js";
import { runWorkflowTypes } from "./commands/workflow/types.js";
import { runWorkflowStats } from "./commands/workflow/stats.js";
import { runSkillInstall } from "./commands/skill/install.js";
import { buildEnvReport, renderEnvReportText } from "./commands/env/report.js";
import { connectAgentCommand, connectToWorkspaceBroker } from "./runtime/broker-connect.js";
import { CollabResolverError } from "./runtime/collab-resolver.js";
import { resolveCliVersion } from "./runtime/cli-package-info.js";
import { readOrigin } from "./auto-run/origin.js";
import { AUTO_RUN_AGENTS, type AutoRunAgent } from "./auto-run/run-store.js";
import { createSnapshotReader } from "./auto-run/snapshot-reader.js";
import { createStateReader } from "./auto-run/state-reader.js";
import { isConfirmedHost, isHostAlive } from "./auto-run/wait.js";
import { defaultWaiterAlive } from "./auto-run/waiters.js";
import { readProcessStartTime } from "./runtime/process-start-time.js";
import { parseNoticeCapMs } from "./runtime/providers.js";
import { runAutoRunHostCommand } from "./commands/auto-run/host.js";
import { checkJsonFlags, type JsonFlags } from "./auto-run/json-output.js";
import type { RunViewDeps } from "./auto-run/run-view.js";
import { runAutoRunList, runAutoRunListJson, type ListFlags } from "./commands/auto-run/list.js";
import { runAutoRunLog } from "./commands/auto-run/log.js";
import { runAutoRunPark } from "./commands/auto-run/park.js";
import { runAutoRunShow } from "./commands/auto-run/show.js";
import {
	formatAutoRunStart,
	formatAutoRunStartJson,
	launchAutoRunHost,
	runAutoRunStart,
} from "./commands/auto-run/start.js";
import { runAutoRunResume } from "./commands/auto-run/resume.js";
import {
	killRecordedMounts,
	killRunHost,
	runAutoRunRestart,
} from "./commands/auto-run/restart.js";
import {
	formatAutoRunRemove,
	formatAutoRunRemoveJson,
	runAutoRunRemove,
} from "./commands/auto-run/remove.js";
import { runAutoRunStop, stopRunCollab } from "./commands/auto-run/stop.js";
import { runAutoRunWait } from "./commands/auto-run/wait.js";
import { randomBytes } from "node:crypto";
export { resolveCliVersion } from "./runtime/cli-package-info.js";

interface WorkspaceOpts {
	workspace: string;
}

interface StartOpts extends WorkspaceOpts {
	tmux: boolean;
	launch: boolean;
	port?: number;
}

interface TellOpts {
	target: string;
	collab?: string;
	action?: string;
	artifact?: string[];
	title?: string;
}

function collectArtifact(value: string, previous: string[] = []): string[] {
	return [...previous, value];
}

/** Wraps an auto-run action so a thrown error prints its message and exits 1. */
function autoRunAction<Args extends unknown[]>(
	fn: (...args: Args) => void | Promise<void>,
): (...args: Args) => Promise<void> {
	return async (...args) => {
		try {
			await fn(...args);
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			process.exitCode = 1;
		}
	};
}

function runViewDeps(): RunViewDeps {
	const reader = createSnapshotReader();
	return {
		reader,
		facts: reader,
		nowMs: Date.now(),
		isHostAlive: (host) => isHostAlive(host),
		isWaiterAlive: defaultWaiterAlive,
		noticeCapMs: parseNoticeCapMs(),
	};
}

export function createCli(): Command {
	const cli = new Command()
		.name("whisper")
		.description("ai-whisper CLI")
		.version(resolveCliVersion(), "-v, --version", "output the version number");

	const collab = cli
		.command("collab")
		.description("Manage AI agent collaboration sessions");

	collab
		.command("start")
		.description("Start a new collaboration session")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.option("--no-tmux", "Disable tmux even if available")
		.option("--no-launch", "Start broker only, do not launch agent terminals")
		.option(
			"--port <port>",
			"Explicit port to bind for the broker daemon",
			(v) => Number.parseInt(v, 10),
		)
		.action(async (opts: StartOpts) => {
			const launchMode = chooseLaunchMode({
				tmuxAvailable: detectTmux(),
				forceNoTmux: !opts.tmux,
				forceNoLaunch: !opts.launch,
			});
			const attachTmux =
				launchMode === "tmux" &&
				Boolean(process.stdin.isTTY) &&
				Boolean(process.stdout.isTTY);
			const r = await runCollabStart({
				cwd: opts.workspace,
				displayName: "phase5",
				launchMode,
				...(opts.port !== undefined ? { explicitPort: opts.port } : {}),
				now: () => new Date().toISOString(),
				isPortFreeOs: (port: number) => isPortFree(port),
				spawnBroker: ({ collabId, host, port, sqlitePath }) =>
					spawnBrokerDaemon(sqlitePath, host, port, collabId),
				waitForReady: ({ host, port, collabId, timeoutMs }) =>
					waitForBrokerReady({ host, port, collabId, timeoutMs }),
				signalProcess: (pid, signal) => {
					try {
						process.kill(pid, signal);
					} catch {
						// ignore
					}
				},
			});

			const sharedSqlitePath = getSharedSqlitePath();
			if (launchMode !== "none") {
				const launch = launchSessions({
					launchMode,
					...(attachTmux !== undefined ? { attachTmux } : {}),
					collabId: r.collabId,
					workspaceRoot: opts.workspace,
					brokerSqlitePath: sharedSqlitePath,
					brokerHost: r.host,
					brokerPort: r.port,
				});
				recordLaunchedSessions({
					collabId: r.collabId,
					launchMode,
					launch,
				});
			}

			console.log(`Collab started: ${r.collabId} (launch: ${launchMode})`);
			if (launchMode === "none") {
				console.log("Collab started (no-launch mode).");
			}
			if (launchMode === "tmux" && !attachTmux) {
				const session = `whisper-${r.collabId}`;
				console.log(
					`\nNot attached (stdin/stdout is not a TTY). To view the tmux session, run:\n  tmux attach -t ${session}`,
				);
			}
		});

	collab
		.command("status")
		.description("Show current collaboration status")
		.option(
			"--collab <id>",
			"Inspect a specific collab id (defaults to the active collab for cwd)",
		)
		.option("--json", "Emit machine-readable JSON instead of text")
		.action((opts: { collab?: string; json?: boolean }) => {
			const output = runCollabStatus({
				cwd: process.cwd(),
				...(opts.collab ? { collabIdOverride: opts.collab } : {}),
				...(opts.json ? { json: true } : {}),
			});
			console.log(output);
		});

	collab
		.command("tell")
		.description("Send an instruction to an agent")
		.requiredOption(
			"--target <agent>",
			"Target agent: codex, claude, agy, or cursor",
			parseAgentArgument,
		)
		.option(
			"--collab <id>",
			"Send to a specific collab id (defaults to the active collab for cwd)",
		)
		.option("--action <action>", "Explicit requested action")
		.option(
			"--artifact <path>",
			"Artifact file path. Repeat for multiple files.",
			collectArtifact,
			[],
		)
		.option("--title <title>", "Thread title")
		.argument("<instruction>", "The instruction to send")
		.action(async (instruction: string, opts: TellOpts) => {
			const tellInput: Parameters<typeof runCollabTell>[0] = {
				cwd: process.cwd(),
				target: opts.target as AgentType,
				instruction,
				artifactPaths: opts.artifact ?? [],
				now: new Date().toISOString(),
			};
			if (opts.collab) {
				tellInput.collabIdOverride = opts.collab;
			}
			if (opts.action) {
				tellInput.explicitAction = opts.action as NonNullable<
					typeof tellInput.explicitAction
				>;
			}
			if (opts.title) {
				tellInput.threadTitle = opts.title;
			}
			const reply = await runCollabTell(tellInput);
			if (reply) {
				console.log(`[${reply.kind}] ${reply.content}`);
			} else {
				console.log("Instruction sent; no reply yet.");
			}
		});

	collab
		.command("recover")
		.description("Recover the current workspace collab after broker loss")
		.option(
			"--collab <id>",
			"Recover a specific collab id (defaults to the active collab for cwd)",
		)
		.option(
			"--port <port>",
			"Explicit port to bind for the recovered daemon",
			(v) => Number.parseInt(v, 10),
		)
		.action(async (opts: { collab?: string; port?: number }) => {
			const result = await runCollabRecover({
				cwd: process.cwd(),
				...(opts.collab ? { collabIdOverride: opts.collab } : {}),
				...(opts.port !== undefined ? { explicitPort: opts.port } : {}),
				now: () => new Date().toISOString(),
				isPortFreeOs: (port: number) => isPortFree(port),
				spawnBroker: ({ collabId, host, port, sqlitePath }) =>
					spawnBrokerDaemon(sqlitePath, host, port, collabId),
				waitForReady: ({ host, port, collabId, timeoutMs }) =>
					waitForBrokerReady({ host, port, collabId, timeoutMs }),
				signalProcess: (pid, signal) => {
					try {
						process.kill(pid, signal);
					} catch {
						// ignore
					}
				},
			});
			console.log(
				`Collab recovered: ${result.collabId} (pid ${result.pid}, port ${result.port})`,
			);
		});

	collab
		.command("reconnect")
		.description(
			"Reconnect a remembered role after broker recovery (mount mode)",
		)
		.addArgument(
			new Argument("<agent>", "Target agent: codex, claude, agy, or cursor").argParser(
				parseAgentArgument,
			),
		)
		.option("--workspace <path>", "Workspace root", process.cwd())
		.option(
			"--collab <id>",
			"Target a specific collab id (defaults to the active collab for cwd)",
		)
		.action(
			async (target: string, opts: WorkspaceOpts & { collab?: string }) => {
				await runCollabReconnect({
					workspaceRoot: opts.workspace,
					...(opts.collab ? { collabIdOverride: opts.collab } : {}),
					target: target as AgentType,
					now: new Date().toISOString(),
				});
			},
		);

	collab
		.command("mount")
		.description(
			"Mount the current terminal as the managed session surface for a role",
		)
		.addArgument(
			new Argument("<agent>", "Target agent: codex, claude, agy, or cursor").argParser(
				parseAgentArgument,
			),
		)
		.argument(
			"[passthroughArgs...]",
			"Args forwarded after `--` to the agent binary spawn (e.g. `mount codex -- --full-auto`)",
		)
		.option("--workspace <path>", "Workspace root", process.cwd())
		.option(
			"--collab <id>",
			"Target a specific collab id (defaults to the active collab for cwd)",
		)
		.option(
			"--turn-events <providers>",
			"Scope the push turn-completion event path to the given providers (comma-separated providers with turn-end hooks: claude,codex,agy), or disable it with `off`/`none` to revert to pure clipboard capture. Overrides AI_WHISPER_TURN_EVENTS. Default: on (claude,codex,agy).",
		)
		.option(
			"--no-duo",
			"disable the duo character banner and persona for this mount",
		)
		.action(
			async (
				target: AgentType,
				passthroughArgs: string[],
				opts: WorkspaceOpts & {
					collab?: string;
					turnEvents?: string;
					duo: boolean;
				},
			) => {
				await runCollabMount({
					workspaceRoot: opts.workspace,
					...(opts.collab ? { collabIdOverride: opts.collab } : {}),
					...(opts.turnEvents !== undefined
						? { turnEventsFlag: opts.turnEvents }
						: {}),
					duoFlag: opts.duo,
					target,
					passthroughArgs,
					now: new Date().toISOString(),
				});
			},
		);

	collab
		.command("inspect")
		.description("Inspect the active collab thread")
		.option(
			"--collab <id>",
			"Inspect a specific collab id (defaults to the active collab for cwd)",
		)
		.option("--watch", "Continuously redraw the active-thread operator view")
		.option(
			"--captures [chainId]",
			"Show recent capture-diagnostics rows. Pass a chain id to filter, or 'all' for the full history.",
		)
		.option(
			"--verdicts [chainId]",
			"Show recent evaluator-diagnostics rows. Pass a chain id to filter, or 'all' for the full history. Mutually exclusive with --captures.",
		)
		.action(
			async (opts: {
				collab?: string;
				watch?: boolean;
				captures?: boolean | string;
				verdicts?: boolean | string;
			}) => {
				const capturesArg: true | string | undefined =
					opts.captures === undefined || opts.captures === false
						? undefined
						: opts.captures === true
							? true
							: opts.captures;
				const verdictsArg: true | string | undefined =
					opts.verdicts === undefined || opts.verdicts === false
						? undefined
						: opts.verdicts === true
							? true
							: opts.verdicts;

				const output = await runCollabInspect({
					cwd: process.cwd(),
					...(opts.collab ? { collabIdOverride: opts.collab } : {}),
					now: new Date().toISOString(),
					watch: Boolean(opts.watch),
					...(capturesArg !== undefined ? { captures: capturesArg } : {}),
					...(verdictsArg !== undefined ? { verdicts: verdictsArg } : {}),
				});
				if (output) {
					process.stdout.write(output);
				}
			},
		);

	collab
		.command("relay-monitor")
		.description(
			"Run the relay monitor in the current terminal (renders the relay conversation stream)",
		)
		.option(
			"--collab <id>",
			"Monitor a specific collab id (defaults to the active collab for cwd)",
		)
		.action(async (opts: { collab?: string }) => {
			await runCollabRelayMonitor({
				cwd: process.cwd(),
				...(opts.collab ? { collabIdOverride: opts.collab } : {}),
			});
		});

	collab
		.command("dashboard")
		.description(
			"Full-screen dashboard: live wall of recently-active runs + per-run inspector",
		)
		.option(
			"--window <duration>",
			"Eligible-collab activity window. Accepts ms or Ns/Nm/Nh/Nd (e.g. 45s, 30m, 2h, 1d), or 'all' for no limit. Default: 30m.",
		)
		.option(
			"--all",
			"Show one card per workflow RUN (no per-collab masking). Still respects --window per run; pair with '--window all' for the complete run ledger.",
		)
		.action(async (opts: { window?: string; all?: boolean }) => {
			const { parseDashboardWindow, WINDOW_ALL_SENTINEL } =
				await import("./runtime/dashboard.js");
			const windowMs =
				opts.window != null ? parseDashboardWindow(opts.window) : null;
			if (opts.window != null && windowMs == null) {
				console.error(
					`Invalid --window value: ${JSON.stringify(opts.window)}. Use e.g. 30m, 2h, 1d, 1800000, or 'all'.`,
				);
				process.exit(2);
			}
			// `--window all` implies the run-ledger view (one card per run, archived
			// runs included) even without an explicit `--all` — an unbounded window
			// is meaningless under per-collab masking, which only ever shows the
			// latest run per collab. `--all` still works independently at any window.
			await runCollabDashboard({
				showAll: opts.all === true || windowMs === WINDOW_ALL_SENTINEL,
				...(windowMs != null ? { windowMs } : {}),
			});
		});

	collab
		.command("stop")
		.description("Stop the active collaboration session")
		.option(
			"--collab <id>",
			"Stop a specific collab id (defaults to the active collab for cwd)",
		)
		.action((opts: { collab?: string }) => {
			try {
				runCollabStop({
					cwd: process.cwd(),
					...(opts.collab ? { collabIdOverride: opts.collab } : {}),
					now: () => new Date().toISOString(),
					signalProcess: (pid, signal) => {
						try {
							process.kill(pid, signal);
						} catch {
							// process may already be dead
						}
					},
					execCommand: (cmd) => {
						try {
							execSync(cmd, { stdio: "ignore" });
						} catch {
							// session/window may already be gone
						}
					},
				});
				console.log("Collab stopped.");
			} catch (err) {
				if (err instanceof CollabResolverError) {
					if (err.kind === "NoCollabFoundForCwd") {
						console.log("No active collab.");
						return;
					}
					if (err.kind === "CollabAlreadyStopped") {
						console.log(err.message);
						return;
					}
				}
				throw err;
			}
		});

	collab
		.command("purge")
		.description(
			"Archive stale collabs (no live process) across all workspaces: runtime state is removed, ledger history is kept",
		)
		.option("--dry-run", "Classify and print only; never prompt or delete")
		.option("-y, --yes", "Skip the confirmation prompt and archive")
		.option(
			"--force",
			"Also purge collabs with a non-terminal (resumable) workflow",
		)
		.option("--collab <id>", "Limit the sweep to a single collab id")
		.option("--workspace <path>", "Limit the sweep to a single workspace root")
		.option("--json", "Emit machine-readable JSON instead of the table")
		.action(
			async (opts: {
				dryRun?: boolean;
				yes?: boolean;
				force?: boolean;
				collab?: string;
				workspace?: string;
				json?: boolean;
			}) => {
				if (opts.collab && opts.workspace) {
					console.error("--collab and --workspace are mutually exclusive.");
					process.exitCode = 1;
					return;
				}
				const result = await runCollabPurge({
					cwd: process.cwd(),
					...(opts.dryRun ? { dryRun: opts.dryRun } : {}),
					...(opts.yes ? { yes: opts.yes } : {}),
					...(opts.force ? { force: opts.force } : {}),
					...(opts.json ? { json: opts.json } : {}),
					...(opts.collab ? { collabId: opts.collab } : {}),
					...(opts.workspace ? { workspace: opts.workspace } : {}),
				});
				process.exitCode = result.exitCode;
			},
		);

	const handoff = cli
		.command("handoff")
		.description("Fetch and answer workflow handoffs (for mounted agents)");

	handoff
		.command("show")
		.description("Show the full request of a workflow handoff")
		.argument("<handoffId>", "Handoff ID")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action((handoffId: string, opts: WorkspaceOpts) => {
			const result = resolveShowResult({
				callerAgent: parseCallerAgent(process.env.AI_WHISPER_AGENT),
				connect: () =>
					connectAgentCommand({
						cwd: opts.workspace,
						context: "show",
						cliVersion: resolveCliVersion(),
					}),
				handoffId,
				now: new Date().toISOString(),
			});
			console.log(result.stdout);
			process.exitCode = result.exitCode;
		});

	handoff
		.command("reply")
		.description("Hand back finished work for a workflow handoff")
		.argument("<handoffId>", "Handoff ID")
		.requiredOption("--file <path>", "File containing your complete handback")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action((handoffId: string, opts: WorkspaceOpts & { file: string }) => {
			const result = resolveReplyResult({
				callerAgent: parseCallerAgent(process.env.AI_WHISPER_AGENT),
				connect: () =>
					connectAgentCommand({
						cwd: opts.workspace,
						context: "reply",
						cliVersion: resolveCliVersion(),
					}),
				handoffId,
				filePath: opts.file,
				readFile: (p) => readFileSync(p, "utf8"),
				now: new Date().toISOString(),
			});
			console.log(result.stdout);
			process.exitCode = result.exitCode;
		});

	const turn = cli
		.command("turn")
		.description("Report turn state (for mounted agents)");

	turn
		.command("done")
		.description("Record that your turn has finished")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action((opts: WorkspaceOpts) => {
			const result = resolveTurnDoneResult({
				callerAgent: parseCallerAgent(process.env.AI_WHISPER_AGENT),
				connect: () =>
					connectAgentCommand({
						cwd: opts.workspace,
						context: "turn-done",
						cliVersion: resolveCliVersion(),
					}),
				now: new Date().toISOString(),
			});
			console.log(result.stdout);
			process.exitCode = result.exitCode;
		});

	const workflow = cli
		.command("workflow")
		.description("Manage AI agent workflows");

	workflow
		.command("start")
		.description("Start a new workflow")
		.requiredOption(
			"--type <type>",
			"Workflow type (e.g. spec-driven-development)",
		)
		.requiredOption("--spec <path>", "Spec file path")
		.option(
			"--implementer <agent>",
			"Implementer agent: claude, codex, agy, or cursor (defaults to the workflow type's defaultImplementer)",
			parseAgentArgument,
		)
		.option(
			"--reviewer <agent>",
			"Reviewer agent: claude, codex, agy, or cursor (defaults to the workflow type's defaultReviewer)",
			parseAgentArgument,
		)
		.option("--name <name>", "Optional workflow display name")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action(
			async (
				opts: WorkspaceOpts & {
					type: string;
					spec: string;
					implementer?: AgentType;
					reviewer?: AgentType;
					name?: string;
				},
			) => {
				const { broker, collabId } = await connectToWorkspaceBroker({
					cwd: opts.workspace,
				});
				try {
					const result = await runWorkflowStart({
						broker,
						collabId,
						workflowType: opts.type,
						specPath: opts.spec,
						...(opts.implementer ? { implementer: opts.implementer } : {}),
						...(opts.reviewer ? { reviewer: opts.reviewer } : {}),
						...(opts.name ? { name: opts.name } : {}),
						callerAgent: parseCallerAgent(process.env.AI_WHISPER_AGENT),
						now: new Date().toISOString(),
					});
					// Warning goes to stderr so stdout stays the single parseable line
					// the kickoff skills read.
					if (result.roleWarning) console.error(result.roleWarning);
					console.log(`Workflow started: ${result.workflowId}`);
				} finally {
					await broker.stop();
				}
			},
		);

	workflow
		.command("list")
		.description("List workflows for the active collab")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action(async (opts: WorkspaceOpts) => {
			const { broker, collabId } = await connectToWorkspaceBroker({
				cwd: opts.workspace,
			});
			try {
				const list = runWorkflowList({ broker, collabId });
				if (list.length === 0) {
					console.log("No workflows.");
				} else {
					for (const wf of list) {
						console.log(`${wf.workflowId}  ${wf.workflowType}  ${wf.status}`);
					}
				}
			} finally {
				await broker.stop();
			}
		});

	workflow
		.command("inspect")
		.description("Inspect a workflow and its phase runs")
		.argument("<workflowId>", "Workflow ID")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action(async (workflowId: string, opts: WorkspaceOpts) => {
			const { broker } = await connectToWorkspaceBroker({
				cwd: opts.workspace,
			});
			try {
				const result = await runWorkflowInspect({ broker, workflowId });
				console.log(JSON.stringify(result, null, 2));
			} finally {
				await broker.stop();
			}
		});

	workflow
		.command("pause")
		.description("Pause a running workflow")
		.argument("<workflowId>", "Workflow ID")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action(async (workflowId: string, opts: WorkspaceOpts) => {
			const { broker } = await connectToWorkspaceBroker({
				cwd: opts.workspace,
			});
			try {
				await runWorkflowPause({
					broker,
					workflowId,
					now: new Date().toISOString(),
				});
				console.log(`Workflow paused: ${workflowId}`);
			} finally {
				await broker.stop();
			}
		});

	workflow
		.command("resume")
		.description("Resume a paused or halted workflow")
		.argument("<workflowId>", "Workflow ID")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.option(
			"--message <note>",
			"Operator note delivered to the agents on resume",
		)
		.action(
			async (
				workflowId: string,
				opts: WorkspaceOpts & { message?: string },
			) => {
				const { broker } = await connectToWorkspaceBroker({
					cwd: opts.workspace,
				});
				try {
					await runWorkflowResume({
						broker,
						workflowId,
						now: new Date().toISOString(),
						...(opts.message !== undefined ? { message: opts.message } : {}),
					});
					console.log(`Workflow resumed: ${workflowId}`);
				} finally {
					await broker.stop();
				}
			},
		);

	workflow
		.command("cancel")
		.description("Cancel a running or halted workflow")
		.argument("<workflowId>", "Workflow ID")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action(async (workflowId: string, opts: WorkspaceOpts) => {
			const { broker } = await connectToWorkspaceBroker({
				cwd: opts.workspace,
			});
			try {
				await runWorkflowCancel({
					broker,
					workflowId,
					now: new Date().toISOString(),
				});
				console.log(`Workflow canceled: ${workflowId}`);
			} finally {
				await broker.stop();
			}
		});

	workflow
		.command("complete")
		.description("Mark a halted (escalated) workflow as done after manual verification")
		.argument("<workflowId>", "Workflow ID")
		.option("--workspace <path>", "Workspace root", process.cwd())
		.action(async (workflowId: string, opts: WorkspaceOpts) => {
			const { broker } = await connectToWorkspaceBroker({
				cwd: opts.workspace,
			});
			try {
				await runWorkflowComplete({
					broker,
					workflowId,
					now: new Date().toISOString(),
				});
				console.log(`Workflow marked done: ${workflowId}`);
			} finally {
				await broker.stop();
			}
		});

	workflow
		.command("types")
		.description("List registered workflow types")
		.action(async () => {
			const types = await runWorkflowTypes();
			for (const t of types) {
				console.log(t);
			}
		});

	workflow
		.command("stats")
		.description(
			"Show accumulated hands-off time saved across all workflows (global, all-time)",
		)
		.option("--json", "Output raw JSON instead of the human summary")
		.action(async (opts: { json?: boolean }) => {
			// Global command: open the shared state DB directly (no active collab
			// required), mirroring runCollabDashboard. Driver + sweeps are off — this
			// is a one-shot read.
			const sqlitePath = getSharedSqlitePath();
			const broker = createBrokerRuntime({
				sqlitePath,
				runWorkflowDriver: false,
				runDiagnosticsSweep: false,
				runDaemonHeartbeat: false,
				runBrokerDaemonSweep: false,
			});
			try {
				runWorkflowStats({ broker, json: opts.json ?? false });
			} finally {
				await broker.stop();
			}
		});

	const autoRun = cli
		.command("auto-run")
		.description("Run an ai-whisper workflow unattended in its own worktree");

	const agentOption = (flags: string, description: string) =>
		new Option(flags, description)
			.choices([...AUTO_RUN_AGENTS])
			.argParser(agentChoiceParser(AUTO_RUN_AGENTS));

	autoRun
		.command("start")
		.description("Create a worktree and launch a run host for a workflow input")
		.requiredOption("--spec <path>", "Input file inside the repo: spec, task brief, bug report or goal")
		.option(
			"--type <type>",
			"Workflow type: spec-driven-development (default), quick-task, complex-bug-fixing, ralph-loop",
		)
		.requiredOption("--name <topic>", "Run name (lowercase letters, digits, dashes)")
		.option("--branch <name>", "Branch name (default fix/<name> for complex-bug-fixing, feat/<name> otherwise)")
		.option("--base <ref>", "Base ref (default HEAD)")
		.addOption(agentOption("--implementer <agent>", "Implementer agent (default claude)"))
		.addOption(agentOption("--reviewer <agent>", "Reviewer agent (default codex)"))
		.option("--setup <command>", "Command to run in the worktree before the pair starts")
		.option(
			"--max-judgement-resumes <n>",
			"Cap on supervisor judgement resumes (default 2)",
			(value: string) => {
				const n = Number(value);
				if (!Number.isInteger(n) || n < 0) {
					throw new InvalidArgumentError("Expected a non-negative integer.");
				}
				return n;
			},
		)
		.option("--workspace <path>", "Repo to start the run from", process.cwd())
		.option("--json", "Print machine-readable JSON instead of text")
		.option("--pretty", "With --json, indent the JSON for reading")
		.action(
			autoRunAction(
				async (
					opts: WorkspaceOpts & JsonFlags & {
						spec: string;
						name: string;
						type?: string;
						branch?: string;
						base?: string;
						implementer?: AutoRunAgent;
						reviewer?: AutoRunAgent;
						setup?: string;
						maxJudgementResumes?: number;
					},
				) => {
					checkJsonFlags(opts);
					const result = await runAutoRunStart({
						cwd: opts.workspace,
						spec: opts.spec,
						name: opts.name,
						...(opts.type !== undefined ? { workflowType: opts.type } : {}),
						...(opts.branch !== undefined ? { branch: opts.branch } : {}),
						...(opts.base !== undefined ? { base: opts.base } : {}),
						...(opts.implementer ? { implementer: opts.implementer } : {}),
						...(opts.reviewer ? { reviewer: opts.reviewer } : {}),
						...(opts.setup !== undefined ? { setup: opts.setup } : {}),
						...(opts.maxJudgementResumes !== undefined
							? { maxJudgementResumes: opts.maxJudgementResumes }
							: {}),
						origin: readOrigin(),
						reader: createStateReader(),
						isHostAlive: (host) => isHostAlive(host),
						launchHost: launchAutoRunHost,
						now: () => new Date(),
						randomHex: () => randomBytes(4).toString("hex"),
					});
					console.log(
						opts.json ? formatAutoRunStartJson(result, opts.pretty) : formatAutoRunStart(result),
					);
				},
			),
		);

	autoRun
		.command("wait")
		.description("Block while the run is healthy; the exit code reports the outcome")
		.argument("<run>", "Run id or name")
		.action(
			autoRunAction(async (run: string) => {
				const result = await runAutoRunWait({
					run,
					reader: createStateReader(),
					now: () => Date.now(),
					sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
					isHostAlive: (host) => isHostAlive(host),
					origin: readOrigin(),
					pid: process.pid,
					startTime: readProcessStartTime(process.pid) ?? "",
					isWaiterAlive: defaultWaiterAlive,
					onSignal: (handler) => {
						for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
							// Re-sent once our listener is gone, so the process still dies by the signal.
							process.once(signal, () => {
								handler();
								process.kill(process.pid, signal);
							});
						}
					},
				});
				console.log(result.text);
				process.exitCode = result.exitCode;
			}),
		);

	autoRun
		.command("list")
		.description("List auto-runs, newest first")
		.option("--json", "Print machine-readable JSON instead of text")
		.option("--pretty", "With --json, indent the JSON for reading")
		.option("--live", "Keep every live run, and an ended run only while its worktree exists")
		.option(
			"--since <window>",
			"Keep every live run, and an ended run only if it ended within 7d, 36h, ... or all (text default without --live: 7d)",
		)
		.action(
			autoRunAction((opts: JsonFlags & ListFlags) => {
				checkJsonFlags(opts);
				const deps = runViewDeps();
				console.log(
					opts.json ? runAutoRunListJson(deps, opts, opts.pretty) : runAutoRunList(deps, opts),
				);
			}),
		);

	autoRun
		.command("show")
		.description("Show one run's agents, phases and history")
		.argument("<run>", "Run id or name")
		.option("--json", "Print machine-readable JSON instead of text")
		.option("--pretty", "With --json, indent the JSON for reading")
		.option("--turn <id>", "Print one turn's entries, newest first")
		.option("--before <cursor>", "With --turn, the entries older than this cursor")
		.option("--limit <n>", "With --turn, the number of entries (default 50, at most 500)")
		.action(
			autoRunAction(
				(run: string, opts: JsonFlags & { turn?: string; before?: string; limit?: string }) => {
					checkJsonFlags(opts);
					console.log(runAutoRunShow({ ...opts, run, deps: runViewDeps() }));
				},
			),
		);

	autoRun
		.command("park")
		.description("Record that the run waits for the operator in its current condition")
		.argument("<run>", "Run id or name")
		.requiredOption("--reason <text>", "Why the run is parked")
		.action(
			autoRunAction((run: string, opts: { reason: string }) => {
				console.log(
					runAutoRunPark({
						run,
						reason: opts.reason,
						origin: readOrigin(),
						reader: createStateReader(),
						nowMs: Date.now(),
						isHostAlive: (host) => isHostAlive(host),
					}),
				);
			}),
		);

	autoRun
		.command("log")
		.description("Rebuild the run's timeline and print it")
		.argument("<run>", "Run id or name")
		.option("--path", "Print only the timeline file's path")
		.action(
			autoRunAction((run: string, opts: { path?: boolean }) => {
				console.log(
					runAutoRunLog({
						run,
						path: opts.path === true,
						reader: createStateReader(),
					}),
				);
			}),
		);

	autoRun
		.command("stop")
		.description("Cancel the workflow and shut the pair down; keeps worktree and branch")
		.argument("<run>", "Run id or name")
		.action(
			autoRunAction(async (run: string) => {
				console.log(
					await runAutoRunStop({
						run,
						reader: createStateReader(),
						nowMs: Date.now(),
						isHostAlive: (host) => isHostAlive(host),
						cancelWorkflow: async (record) => {
							const { broker } = await connectToWorkspaceBroker({
								cwd: record.worktree,
							});
							try {
								await runWorkflowCancel({
									broker,
									workflowId: record.workflowId!,
									now: new Date().toISOString(),
								});
							} finally {
								await broker.stop();
							}
						},
						isHostConfirmed: (host) => isConfirmedHost(host),
						killHost: (host) => {
							// Never signal a bare pid: it may have been reused.
							if (isConfirmedHost(host)) process.kill(host.pid, "SIGTERM");
						},
						killStrayMounts: (record) => killRecordedMounts(record),
						stopCollab: (record) => stopRunCollab(record),
					}),
				);
			}),
		);

	autoRun
		.command("remove")
		.description("Delete a finished run's worktree, branch and record, unmerged commits and ignored files included; refuses on uncommitted changes")
		.argument("<run>", "Run id or name")
		.requiredOption("--expect-head <sha>", "Full commit id the run's branch must be at")
		.option("--json", "Print machine-readable JSON instead of text")
		.option("--pretty", "With --json, indent the JSON for reading")
		.action(
			autoRunAction(async (run: string, opts: JsonFlags & { expectHead: string }) => {
				checkJsonFlags(opts);
				const result = await runAutoRunRemove({
					run,
					expectHead: opts.expectHead,
					reader: createStateReader(),
					nowMs: Date.now(),
					isHostAlive: (host) => isHostAlive(host),
				});
				if (result.outcome === "refused") {
					console.error(result.reason);
					process.exitCode = 3;
					return;
				}
				console.log(
					opts.json
						? formatAutoRunRemoveJson(result, opts.pretty)
						: formatAutoRunRemove(result),
				);
			}),
		);

	autoRun
		.command("resume")
		.description("Resume a halted run with your own instruction (capped judgement resumes)")
		.argument("<run>", "Run id or name")
		.requiredOption("--message <text>", "Instruction delivered to the agents")
		.option("--reason <text>", "Why this stays within the approved spec (supervisor)")
		.addOption(
			new Option("--by <who>", "Who is resuming")
				.choices(["supervisor", "operator"])
				.default("supervisor"),
		)
		.action(
			autoRunAction(
				async (
					run: string,
					opts: { message: string; reason?: string; by: "supervisor" | "operator" },
				) => {
					console.log(
						await runAutoRunResume({
							run,
							message: opts.message,
							...(opts.reason !== undefined ? { reason: opts.reason } : {}),
							by: opts.by,
							origin: readOrigin(),
							reader: createStateReader(),
							isHostAlive: (host) => isHostAlive(host),
							now: () => new Date().toISOString(),
							resumeWorkflow: async (record, message) => {
								const { broker } = await connectToWorkspaceBroker({
									cwd: record.worktree,
								});
								try {
									await runWorkflowResume({
										broker,
										workflowId: record.workflowId!,
										now: new Date().toISOString(),
										message,
									});
								} finally {
									await broker.stop();
								}
							},
						}),
					);
				},
			),
		);

	autoRun
		.command("restart")
		.description("Bring up a new host and pair for a run that lost its pair or stalled")
		.argument("<run>", "Run id or name")
		.action(
			autoRunAction(async (run: string) => {
				console.log(
					await runAutoRunRestart({
						run,
						origin: readOrigin(),
						reader: createStateReader(),
						nowMs: Date.now(),
						isHostAlive: (host) => isHostAlive(host),
						isHostConfirmed: (host) => isConfirmedHost(host),
						killHost: (host) => killRunHost(host, (h) => isConfirmedHost(h)),
						killStrayMounts: (record) => killRecordedMounts(record),
						launchHost: (runId, mode) => launchAutoRunHost(runId, mode),
					}),
				);
			}),
		);

	autoRun
		.command("host", { hidden: true })
		.description("Run host process (launched by auto-run start and restart)")
		.argument("<runId>", "Run id")
		.option("--restart", "Continue the run's workflow with a new pair")
		.action(
			autoRunAction(async (runId: string, opts: { restart?: boolean }) => {
				process.exitCode = await runAutoRunHostCommand(runId, {
					restart: opts.restart === true,
				});
			}),
		);

	const skill = cli.command("skill").description("Manage bundled agent skills");

	skill
		.command("install")
		.description(
			"Install the bundled ai-whisper skills into your agent skill directories",
		)
		.addOption(
			new Option("--target <target>", "Agent install target")
				.choices(SKILL_TARGET_CHOICES)
				.argParser(parseSkillTargetArgument)
				.default("all"),
		)
		.option(
			"--force",
			"Reinstall even when the installed copy is same-version or newer (downgrade)",
		)
		.action(async (opts: { target: AgentType | "all"; force?: boolean }) => {
			const result = await runSkillInstall({
				target: opts.target,
				...(opts.force ? { force: true } : {}),
			});
			for (const e of result.results) {
				if (e.action === "installed" && e.forced) {
					console.log(
						`Installed (forced): ${e.skill} → ${e.dest} (replaced ${e.installedVersion ?? "unversioned"})`,
					);
				} else if (e.action === "installed") {
					console.log(`Installed: ${e.skill} → ${e.dest}`);
				} else if (e.action === "up-to-date") {
					console.log(`Up to date: ${e.skill} @ ${e.installedVersion} → ${e.dest}`);
				} else {
					console.log(
						`Skipped (newer installed): ${e.skill} — installed ${e.installedVersion} > bundled ${e.bundledVersion ?? "unversioned"}; use --force to downgrade → ${e.dest}`,
					);
				}
			}
		});

	cli
		.command("env")
		.description(
			"Print machine-readable engine/integration facts for external supervisors",
		)
		.option(
			"--json",
			"Emit the contractual JSON object (single line, stdout only)",
		)
		.action((opts: { json?: boolean }) => {
			const report = buildEnvReport();
			if (opts.json) {
				// Pure stdout discipline: exactly one JSON object, nothing else, then
				// exit 0. The consumer does JSON.parse(stdout) and treats any parse
				// failure as not-installed.
				console.log(JSON.stringify(report));
				return;
			}
			console.log(renderEnvReportText(report));
		});

	return cli;
}
