import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  writeClaudeSettingsFile,
  codexNotifyArgs,
  resolveClaudePermissionsMode,
  type ClaudePermissionsMode,
} from "../packages/cli/src/runtime/turn-events-config.ts";

type HookEntry = {
  type: string;
  command: string;
  timeout?: number;
  onFailure?: string;
};
type HookGroup = { matcher?: string; hooks: HookEntry[] };
type Hooks = Record<string, HookGroup[]>;

function writeSettings(turnEvents: boolean, permissions: ClaudePermissionsMode): Hooks {
  const stateRoot = mkdtempSync(join(tmpdir(), "aiw-cfg-"));
  const file = writeClaudeSettingsFile({
    stateRoot,
    workspaceId: "ws1",
    shimPath: "/bin/shim",
    socketsDir: "/s",
    logsDir: "/l",
    turnEvents,
    permissions,
  });
  return (JSON.parse(readFileSync(file, "utf8")) as { hooks: Hooks }).hooks;
}

describe("turn-events config injection", () => {
  it("writes a claude --settings file containing only our Stop hook", () => {
    const hooks = writeSettings(true, "off");
    expect(Object.keys(hooks)).toEqual(["Stop"]);
    const cmd = hooks["Stop"]![0]!.hooks[0]!.command;
    expect(cmd).toContain("/bin/shim");
    expect(cmd).toContain("--provider claude");
    expect(cmd).toContain("--socket-dir /s");
    expect(cmd.endsWith("--event Stop")).toBe(true);
  });

  it("deny mode adds a blocking PermissionRequest deny hook and the permission_prompt Notification hook", () => {
    const hooks = writeSettings(true, "deny");
    expect(hooks["PermissionRequest"]![0]).toEqual({
      matcher: "*",
      hooks: [
        {
          type: "command",
          command:
            "/bin/shim --provider claude --socket-dir /s --log-dir /l --event PermissionRequest --deny",
          timeout: 2,
          onFailure: "block",
        },
      ],
    });
    const notification = hooks["Notification"]![0]!;
    expect(notification.matcher).toBe("permission_prompt");
    expect(notification.hooks[0]!.command).toContain("--event Notification");
    expect(notification.hooks[0]!.timeout).toBe(2);
    expect(notification.hooks[0]!.onFailure).toBeUndefined();
    expect(hooks["Stop"]).toBeDefined();
  });

  it("a test deny-command override replaces only the deny hook's command", () => {
    const stateRoot = mkdtempSync(join(tmpdir(), "aiw-cfg-"));
    const write = (permissions: ClaudePermissionsMode) =>
      (
        JSON.parse(
          readFileSync(
            writeClaudeSettingsFile({
              stateRoot,
              workspaceId: "ws1",
              shimPath: "/bin/shim",
              socketsDir: "/s",
              logsDir: "/l",
              turnEvents: true,
              permissions,
              denyCommandOverride: "sh -c 'sleep 5'",
            }),
            "utf8",
          ),
        ) as { hooks: Hooks }
      ).hooks;
    const hooks = write("deny");
    expect(hooks["PermissionRequest"]![0]).toEqual({
      matcher: "*",
      hooks: [{ type: "command", command: "sh -c 'sleep 5'", timeout: 2, onFailure: "block" }],
    });
    expect(hooks["Notification"]![0]!.hooks[0]!.command).toContain("--event Notification");
    expect(hooks["Stop"]![0]!.hooks[0]!.command).toContain("--event Stop");
    // Signal mode has no deny hook, so the override changes nothing there.
    expect(write("signal")["PermissionRequest"]![0]!.hooks[0]!.command).toContain(
      "--event PermissionRequest",
    );
  });

  it("signal mode forwards PermissionRequest without deciding it", () => {
    const hooks = writeSettings(true, "signal");
    const request = hooks["PermissionRequest"]![0]!.hooks[0]!;
    expect(request.command).toContain("--event PermissionRequest");
    expect(request.command).not.toContain("--deny");
    expect(request.timeout).toBe(2);
    expect(request.onFailure).toBeUndefined();
    expect(hooks["Notification"]).toBeDefined();
  });

  it("keeps the permission hooks but drops Stop when turn events are off", () => {
    const hooks = writeSettings(false, "deny");
    expect(Object.keys(hooks)).toEqual(["PermissionRequest", "Notification"]);
  });

  it("resolves deny for auto-run mounts and signal otherwise", () => {
    expect(resolveClaudePermissionsMode({ AI_WHISPER_AUTO_RUN_ID: "ar_1" })).toBe("deny");
    expect(resolveClaudePermissionsMode({})).toBe("signal");
    expect(resolveClaudePermissionsMode({ AI_WHISPER_AUTO_RUN_ID: "" })).toBe("signal");
  });

  it("builds codex -c notify args pointing at the shim", () => {
    const args = codexNotifyArgs({ shimPath: "/bin/shim", socketsDir: "/s", logsDir: "/l" });
    expect(args[0]).toBe("-c");
    expect(args[1]).toContain("notify=");
    expect(args[1]).toContain("/bin/shim");
    expect(args[1]).toContain("codex");
  });
});
