# ai-ezio Sunset: Remove the ezio Provider from ai-whisper — Design

**Date:** 2026-12-06
**Status:** Approved (2026-12-06).
**Release:** v0.20.0. This is a breaking change: a supported provider is removed.
**Canonical copy:** `~/.ai-pref-nsync/local-docs/ai-whisper/specs/2026-12-06-ezio-sunset-design.md`
**Repo mirror:** `docs/superpowers/specs/2026-12-06-ezio-sunset-design.md`

---

## Intent

The operator is sunsetting the ai-ezio project (decision of 2026-12-06), and the local `~/Dev/ai-ezio` checkout has been removed. ai-whisper still depends on it through `file:../ai-ezio/packages/*` dependencies, a test globalSetup, a build-time provenance stamp, and CI checkouts. As a result, `pnpm build`, `pnpm test` and `pnpm typecheck` fail on every branch, `master` included.

This change removes the ezio provider from ai-whisper completely. Afterwards the repo builds, tests and type-checks with no ai-ezio checkout anywhere, and anyone who still names `ezio` gets a clear message instead of a crash.

## Goals

- No `@ai-ezio/*` dependency, `file:../ai-ezio` path, ai-ezio checkout or ezio provenance remains in the build, test, CI or publish path. `pnpm install`, `pnpm build`, `pnpm test`, `pnpm typecheck` and `pnpm lint` pass on a machine with no `../ai-ezio`.
- `ezio` is removed from `agentTypes` and `relayTargets`, and so from every type, schema and CLI choice derived from them.
- CLI input that names `ezio` fails with one consistent message: `ezio was removed in ai-whisper v0.20.0 (ai-ezio is sunset). Use claude, codex, cursor or agy.` This applies to the target or agent argument of `whisper mount`, `collab reconnect`, `collab tell`, `workflow start` role and agent options, `skill install --target`, and `companion-agent`.
- An existing broker database with ezio rows never crashes the broker or the CLI after upgrade. A migration deletes the rows that a zod schema would reject (sessions, session bindings, attach claims) and halts any active workflow that has an ezio role (§3).
- The ezio-only hooks in the shared `InteractiveSession` interface, and the code that calls them, are removed (§4).
- The bundled skills and user-facing docs no longer mention ezio as a provider (§6).

## Non-goals

- Changing anything in the ai-ezio repository itself, or archiving it on GitHub.
- Removing ai-ezio's own user files (`~/.config/ai-ezio`, `~/.local/state/ai-ezio`, `~/.local/share/ai-ezio`), including skills earlier installed there by `whisper skill install --target ezio`. ai-whisper does not delete files it no longer manages.
- Rewriting historical documents: dated specs, plans, bug reports, notes and past `CHANGELOG.md` entries stay as they are.
- Any other provider change.

## Anti-goals

- Keeping `ezio` in the type unions and refusing it at runtime. The operator chose hard removal.
- A general "removed provider" framework. One constant-backed message for one removed name is enough.

## Design

### 1. Packages and dependencies

- Delete `packages/adapter-ai-ezio/` entirely.
- Remove `@ai-ezio/*` and `@ai-whisper/adapter-ai-ezio` from every `package.json` (root `devDependencies`, `packages/cli`), and regenerate `pnpm-lock.yaml` with no `ai-ezio` entries.
- Remove ezio paths and references from `tsconfig.json` and `vitest.config.ts` (the `globalSetup` entry).
- Delete `packages/cli/scripts/stamp-ezio-provenance.mjs` and its `.d.mts`, `test/setup/stamp-ezio-provenance.ts`, `packages/cli/src/ezio-staleness-check.ts`, `packages/cli/src/ezio-provenance-types.ts`, the generated `packages/cli/src/generated/ezio-provenance.ts` and its `.gitignore` entry.
- Remove the stamp step from the root and `packages/cli` `typecheck` and `build` scripts, and remove `runEzioStalenessCheck` from `mount-session-main.ts`.
- Remove the `e2e:ai-ezio-*` scripts and their files (`scripts/ai-ezio-full-workflow-e2e.mjs`, `scripts/ai-ezio-mount-relay-e2e.mjs`). Strip the ezio parts from `scripts/bundle-selfcontained-smoke.mjs`, `scripts/e2e/fake-claude-model.mjs` and `packages/cli/scripts/bundle.mjs`. Keep each script's other behaviour.
- `semver-compare.ts`: delete it if the staleness check was its only user, otherwise keep it.

### 2. Types and CLI input

- `packages/shared/src/literals.ts`: `agentTypes = ["codex", "claude", "agy", "cursor"]`. `relay-host.ts`: `relayTargets` without `ezio`.
- Remove every `ezio` branch that becomes unreachable in the CLI and runtime: providers, submit strategy, live session, mounted relay, workflow role resolution (the "ezio replaces codex" pairing), `collab tell` partner fallback, operator inspect, relay view state, turn-event `Exclude<…, "ezio">` types, help and usage strings, and the `skill install` ezio target directory.
- Add one module, `packages/shared/src/removed-agent.ts`, exporting `REMOVED_AGENT_NAME = "ezio"`, `REMOVED_AGENT_MESSAGE` (the Goals text) and a helper, `rejectRemovedAgent(value)`. This is the only source file that contains the removed name; the identifiers are deliberately provider-neutral so that importers stay free of it. Every CLI entry point that validates an agent or target name calls the helper before its generic "invalid value" check, so `ezio` always gets the specific message and other unknown names keep today's error. `skill install --target all` simply no longer includes ezio.

### 3. Broker migration

Only three persisted agent-type values reach a zod parse: `sessions.agent_type`, `session_bindings.agent_type` and `attach_claims.agent_type` (`session.ts`, `session-binding.ts`, `attach-claim.ts` use `z.enum(agentTypes)`). Workflow role bindings (`workflows.role_bindings`, JSON of role → agent) and handoff agent columns are read with a type cast, never parsed. The builder confirms this inventory before writing the migration; any other zod-parsed agent column found joins the deleted set.

A new migration in `apply-migrations.ts`, `CURRENT_SCHEMA_VERSION + 1`, does the following in one transaction. It takes the removed name from `REMOVED_AGENT_NAME` and the halt reason below from `REMOVED_AGENT_HALT_REASON` (also exported by `removed-agent.ts`), so the file contains no `ezio` literal.

- **Zod-parsed tables:** delete every `sessions`, `session_bindings` and `attach_claims` row whose agent type is the removed name, children before parents. Afterwards no stored value outside the new enums can reach a zod parse.
- **Workflows:** keep every row and leave `role_bindings` byte-for-byte unchanged, so workflow history, phase runs and handoffs stay readable. A workflow whose `role_bindings` names the removed agent for any role, and whose status is `running` or `paused`, is set to `halted` with `halt_reason` = `ezio was removed in ai-whisper v0.20.0; start a new workflow with claude, codex, cursor or agy`. Workflows in `halted`, `done` or `canceled` keep their status and reason.
- **Handoffs and other history:** untouched.

Runtime behaviour for a retained workflow with an ezio role:

- `workflow list` and `workflow inspect` show it, with `ezio` printed as the stored role value. These paths do no zod parse of role bindings and must not gain one.
- `workflow resume` follows the existing halted → running path. The driver's binding check then finds no bound `ezio` session (its bindings were deleted) and halts the workflow again with the standard reason `implementer agent "ezio" is not bound on collab <id>` (or the reviewer form). No new code path is added for this.
- `WorkflowRecord.roleBindings` keeps its `Record<string, AgentType>` type. The retained `ezio` values are the one known exception, documented by a comment at the repository row mapper.

The migration runs on broker start like the existing ones and is idempotent: a second run deletes nothing and halts nothing.

### 4. Shared InteractiveSession hooks

- Remove the ezio-only members of `packages/shared/src/interactive-session.ts`: the explicit turn-complete signal, turn-fidelity decision, engine-level turn cancel, re-render of a submitted operator line, operator-line interception, inline transcript dump, the full-screen overlay types (the ezio `/resume` picker), and raw-keystroke passthrough.
- Before deleting each one, confirm that no remaining adapter (claude, codex, cursor, agy) implements or calls it. A member that a remaining provider uses stays, with its comment rewritten to be provider-neutral.
- Remove the CLI code paths that exist only to call the removed members, such as overlay runners and fidelity handling in `mount-session-main.ts` and the relays.

### 5. CI and release workflows

- `.github/workflows/ci.yml` and `publish.yml`: remove the ai-ezio checkout, its lockfile cache path and the ai-ezio build step. Each workflow builds ai-whisper alone.
- Delete `.github/workflows/release-on-ezio.yml`.
- Remove `publish.yml` comments about `@ai-ezio/mcp-host` inlining. Keep any dependency declaration still needed for other reasons.

### 6. Bundled skills, docs and release

- Skills: remove the ezio provider mentions from `ai-whisper-plan-execution`, `ai-whisper-quick-task` and `ai-whisper-workflow`, and bump each skill's `version` (CI-checked). Update the skill tests that assert agent-type lists (`skills-agent-types`, `plan-execution-skill`).
- Docs: `README.md`, `packages/cli/README.md`, `AGENTS.md` (repo layout: drop the `adapter-ai-ezio` line), `docs/concepts.md`, `docs/faq.md`, `docs/relay-handoff-flows.md` and `docs/cursor-e2e-testing.md` no longer present ezio as a provider. `README.md` gets a one-line note that ezio support was removed in v0.20.0.
- `CHANGELOG.md`: a v0.20.0 entry under **Removed** (the ezio provider, `--target ezio`, the ezio e2e scripts, and the co-release workflow) and **Changed** (the broker migration deletes ezio sessions, bindings and attach claims, and halts active workflows with an ezio role).
- Bump the version to 0.20.0 the way the repo's release script expects. Publishing is not part of this change.

### Tests

- Delete the 17 ezio-only test files: `adapter-ai-ezio-*`, `ai-ezio-*`, `agent-type-ai-ezio-mount`, `ezio-*`, `stamp-ezio-provenance`, `id-factory-ai-ezio`, `provider-submit-strategy-ai-ezio`.
- In the mixed test files (workflow role resolution, relay directive, relay view state, skill install, `collab tell`, mount session runtime, notice path, drift guard and others, about 26 files), remove the ezio cases and keep every other case. Don't weaken assertions for the remaining providers.
- New tests (file names fixed so the allowlist below can name them):
  - `test/removed-agent-cli.test.ts`: each CLI entry point named in Goals returns `REMOVED_AGENT_MESSAGE` for `ezio`, while another unknown name keeps the generic error.
  - `test/removed-agent-migration.test.ts`, with fixtures under `test/fixtures/removed-agent/`: a fixture database with ezio sessions, bindings, attach claims, and workflows in `running`, `paused`, `halted` and `done` that name ezio in a role. Assert the deletions; that `running`/`paused` became `halted` with the stated reason, and `halted`/`done` are unchanged; that `role_bindings` is unchanged; that a second run is a no-op; that later reads of sessions, bindings, claims and workflows raise no zod error; that `workflow list` and `workflow inspect` return the workflow; and that `workflow resume` on it ends `halted` with the standard `is not bound` reason.
  - `test/removed-agent-guard.test.ts`: lists tracked files with `git ls-files`, finds those containing `ezio` (case-insensitive), ignores everything under `docs/`, and requires the result to equal exactly this allowlist: `CHANGELOG.md`, `README.md`, `packages/shared/src/removed-agent.ts`, `test/removed-agent-cli.test.ts`, `test/removed-agent-migration.test.ts`, `test/removed-agent-guard.test.ts` and the files under `test/fixtures/removed-agent/`. Any other file, including a test, script, skill, workflow, config, lockfile or a source file that spells the name instead of importing it, fails the test. Whether the allowlisted text is right is checked by review, not by the guard.

## Delivery tasks

The change touches far more than 3 files, so it ships as ordered tasks, each test-first and committed separately:

1. **Removed-agent message + types** (§2 constant and helper, the `agentTypes`/`relayTargets` change, unreachable branches). Includes the CLI rejection tests.
2. **Broker migration** (§3), with fixture tests.
3. **Interactive-session hooks** (§4).
4. **Packages, dependencies, provenance, scripts, tests** (§1 and Tests). Includes the lockfile regeneration. After this task the four checks pass with no `../ai-ezio`.
5. **CI and release workflows** (§5).
6. **Skills, docs, changelog, version** (§6), then the guard test, which can only pass once every other ezio mention is gone.

The checks may not pass until task 4 lands, because `../ai-ezio` is missing. Tasks 1–3 verify with the targeted vitest files they touch, and report the full-suite baseline failures as pre-existing.

## Verification

- With no `../ai-ezio` directory present: `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test`, `pnpm typecheck` and `pnpm lint` all pass.
- `git grep -il ezio -- . ':!docs/'` lists exactly the allowlist in §Tests (the guard test checks the same thing).
- Manual: `whisper mount ezio` and `whisper skill install --target ezio` print the removed message. A broker started on a copy of a database that has ezio rows comes up with no errors, and `whisper collab status` works.
- Follow-up unblocked by this change: run the real-mount checks deferred from `2026-12-06-claude-permission-prompt-handling-design.md` ("Deferred verification": auto-run `events.jsonl`, foreground escalation, no second halt after `auto-run restart`). These are not acceptance criteria for this spec. They are recorded so they are run once the build works.

## Left to the builder

- The deletion order and SQL for the migration, within the rules of §3.
- Splitting or merging mixed test files when removing ezio cases leaves one almost empty.
