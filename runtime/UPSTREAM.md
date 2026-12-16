# Where this came from

`runtime/` is a one-time copy of the T3 Code server, maintained here on its own. It does not track upstream.

- Source: https://github.com/pingdotgg/t3code (MIT, see `LICENSE`)
- Commit: `f85d80f8aef5ef4b7fc741dd0b34b1638911cafc` (2026-12-15), server version 0.1.16

## What was copied

Every source file reachable from `apps/server/src/bin.ts` and `claude-history-worker.ts`, type-only imports included, at its upstream path. The web, desktop and mobile apps, the tests, the native Rust helpers and the dev scripts were left out.

`pnpm-lock.yaml` was pruned from upstream's, so every shared package has upstream's exact version. The only addition is TypeScript 7.0.2, for typechecking. `patches/` holds each upstream patch that applies to a package in that lockfile. The `package.json` and `tsconfig.json` files were regenerated to list only what the copied code imports.

## What was changed

| File | Change |
| --- | --- |
| `apps/server/src/provider/builtInDrivers.ts` | Registers Codex and Claude only |
| `apps/server/src/provider/ProviderOrchestrationAdapterInfrastructure.ts` | Drops the Cursor SDK layers |
| `apps/server/src/cli/server.ts` | Stop when the private Review Assistant parent IPC channel closes |
| `apps/server/src/binMain.ts` | Drops the Cursor SDK worker command |
| `apps/server/src/telemetry/AnalyticsService.ts` | Telemetry is off unless `T3CODE_TELEMETRY_ENABLED=true`; upstream defaults to on |
| `packages/provider-cursor/src/server/credentialStore.ts` | Declares the one type it took from `@cursor/sdk` |
| `apps/server/src/workflows/WorkflowStore.ts`, `packages/source-control-tanstack-source/src/server/{tanStackSourceJson,TanStackSourcePullRequestProvider}.ts` | Typecheck fixes with no change in behaviour |

The server still imports small parts of the other provider packages for settings, secrets and usage history, so those packages are here although their providers are not registered.

## Not included

- Offline dictation and spoken maths: `transcribe-cpp`, `onnxruntime-node` and `speech-rule-engine` are not installed. The code loads them on demand and fails only when used.
- The Rust `resource-monitor` binary. `T3CODE_RESOURCE_MONITOR_PATH` can point at one.

## Commands

Needs Node 24.10 or later and pnpm 10.33.0.

```sh
NPM_CONFIG_USERCONFIG=/dev/null pnpm install --frozen-lockfile
pnpm build                     # dist/bin.mjs
pnpm typecheck
pnpm smoke                     # launch, CLI, native modules, shutdown in a throwaway home
pnpm smoke --turns             # plus a Codex and a Claude turn against a local mock model
node scripts/stage.mjs <dir>   # dist/ plus a production node_modules for this platform
```

The empty user config avoids pnpm 10 rejecting npm settings it does not support, such as a relative `tokenHelper`. All packages here are public.

`dist/` needs the packages in the root `dependencies` beside it at run time. Everything else is bundled.
