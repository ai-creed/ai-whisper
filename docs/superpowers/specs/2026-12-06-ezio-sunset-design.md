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
- An existing broker database with ezio rows (sessions, session bindings, attach claims, or any other table whose agent-type column is validated by `z.enum(agentTypes)`) never crashes the broker or the CLI after upgrade. A migration retires those rows (§3).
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
- Add one shared constant, `REMOVED_EZIO_MESSAGE`, and a helper, `rejectRemovedAgent(value)`. Every CLI entry point that validates an agent or target name calls the helper before its generic "invalid value" check, so `ezio` always gets the specific message and other unknown names keep today's error. `skill install --target all` simply no longer includes ezio.

### 3. Broker migration

- A new migration, `CURRENT_SCHEMA_VERSION + 1`, retires every row whose agent-type column is `'ezio'`. The builder lists the tables by searching for `z.enum(agentTypes)` / `z.enum(relayTargets)` schemas and their columns. At least `sessions`, `session_bindings` and `attach_claims` are covered, plus any workflow-role column that stores an agent type.
- "Retire" means deleting the row, or the table's existing ended/unbound state if referential integrity or history requires it. Afterwards no stored value outside the new enums can reach a zod parse.
- A collab or workflow left with an ezio role is not repaired. Its ezio binding disappears, and any later attempt to use that role gets the standard unbound-agent error.
- The migration runs on broker start like the existing ones, is idempotent, and is tested against a fixture database containing ezio rows.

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
- `CHANGELOG.md`: a v0.20.0 entry under **Removed** (the ezio provider, `--target ezio`, the ezio e2e scripts, and the co-release workflow) and **Changed** (the broker migration retires ezio rows).
- Bump the version to 0.20.0 the way the repo's release script expects. Publishing is not part of this change.

### Tests

- Delete the 17 ezio-only test files: `adapter-ai-ezio-*`, `ai-ezio-*`, `agent-type-ai-ezio-mount`, `ezio-*`, `stamp-ezio-provenance`, `id-factory-ai-ezio`, `provider-submit-strategy-ai-ezio`.
- In the mixed test files (workflow role resolution, relay directive, relay view state, skill install, `collab tell`, mount session runtime, notice path, drift guard and others, about 26 files), remove the ezio cases and keep every other case. Don't weaken assertions for the remaining providers.
- New tests:
  - each CLI entry point named in Goals returns `REMOVED_EZIO_MESSAGE` for `ezio`, while another unknown name keeps the generic error;
  - the broker migration on a fixture database with ezio rows (idempotent, no zod failure on later reads);
  - a guard test that fails if `ezio` (case-insensitive) appears in `packages/*/src`, `packages/*/package.json`, `package.json`, `.github/workflows` or `vitest.config.ts`, apart from the removed-agent constant and the migration.

## Delivery tasks

The change touches far more than 3 files, so it ships as ordered tasks, each test-first and committed separately:

1. **Removed-agent message + types** (§2 constant and helper, the `agentTypes`/`relayTargets` change, unreachable branches). Includes the CLI rejection tests.
2. **Broker migration** (§3), with fixture tests.
3. **Interactive-session hooks** (§4).
4. **Packages, dependencies, provenance, scripts, tests** (§1 and Tests). Includes the lockfile regeneration and the guard test. After this task the four checks pass with no `../ai-ezio`.
5. **CI and release workflows** (§5).
6. **Skills, docs, changelog, version** (§6).

The checks may not pass until task 4 lands, because `../ai-ezio` is missing. Tasks 1–3 verify with the targeted vitest files they touch, and report the full-suite baseline failures as pre-existing.

## Verification

- With no `../ai-ezio` directory present: `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test`, `pnpm typecheck` and `pnpm lint` all pass.
- `git grep -i ezio` outside `docs/`, `CHANGELOG.md` history, the removed-agent constant, the migration and its fixture returns nothing.
- Manual: `whisper mount ezio` and `whisper skill install --target ezio` print the removed message. A broker started on a copy of a database that has ezio rows comes up with no errors, and `whisper collab status` works.
- Follow-up unblocked by this change: run the real-mount checks deferred from `2026-12-06-claude-permission-prompt-handling-design.md` ("Deferred verification": auto-run `events.jsonl`, foreground escalation, no second halt after `auto-run restart`). These are not acceptance criteria for this spec. They are recorded so they are run once the build works.

## Left to the builder

- Whether each retired broker row is deleted or marked ended, following each table's existing conventions.
- The exact home of `REMOVED_EZIO_MESSAGE` and `rejectRemovedAgent` (`packages/shared` is the natural place).
- Splitting or merging mixed test files when removing ezio cases leaves one almost empty.
