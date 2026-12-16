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
| `packages/contracts/src/{providerPolicy,managedPolicy}.ts`, `apps/server/src/mcp/{McpInvocationContext,delegatedTaskModes}.ts`, `apps/server/src/provider/acp/AntigravityAcpSupport.ts` | Adds the `read-only` runtime mode, below every other one |
| `apps/server/src/orchestration-v2/RuntimePolicy.ts` | Refuses a read-only thread on a provider that cannot enforce it |
| `apps/server/src/orchestration-v2/appManagedSessions.ts` | New. True when `REVIEW_RUNTIME=private`; see [App-managed sessions](#app-managed-sessions) |
| `apps/server/src/orchestration-v2/ProviderSessionManager.ts` | Gives a read-only or app-managed thread no T3 MCP credential and no user MCP servers. App-managed threads get no prompt suggestions or background compaction |
| `apps/server/src/textGeneration/TextGeneration.ts` | Refuses every generated title, branch name, message and guide in an app-managed server |
| `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts` | Read-only threads: no shell, delegation, web, hooks, plugins or user MCP servers; files come from `read-only-files.ts`. No prompt suggestions. The turn is refused if Codex cannot list its MCP servers, and the thread is reloaded if it was loaded another way. App-managed threads: the same MCP and delegation limits, with the shell kept |
| `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts` | Read-only threads: only Read, Glob and Grep, every permission request denied, no hooks, MCP servers, project settings, launch arguments, Chrome or prompt suggestions. App-managed threads: a fixed tool list, no MCP servers, skills, launch arguments, Chrome or repository settings, and no fallback model |
| `apps/server/src/read-only-files.ts`, `build.mjs` | New. The stdio MCP server those Codex threads read one folder with |
| `apps/server/src/mcp/toolkits/thread/{tools,handlers}.ts`, `packages/shared/src/t3McpToolPresentation.ts` | New `t3_thread_requests` tool: lists pending approvals and questions, and approves once, denies or answers one. Hidden from and refused to agents |
| `apps/server/src/cli/thread.ts` | `thread start --runtime-mode`, `thread show --json --session`, and `thread control` |

## App-managed sessions

Review Assistant gives each piece of work to one agent on one model and shows what it costs. It starts this server with `REVIEW_RUNTIME=private`, and then a Codex or Claude session at any access level makes only the model calls of its own turns. With the variable unset, nothing in this section applies.

| | Codex | Claude |
| --- | --- | --- |
| T3 tools and the user's T3 MCP servers | No credential is issued, so neither is configured | Same |
| Native subagents | `agents.enabled=false` | `Agent`, `Workflow` and `SendMessage` are not in the tool list |
| Other MCP servers | Each one in the Codex config is switched off, and apps and plugins are off. The turn is refused if the list cannot be read | `strictMcpConfig`, and claude.ai connectors are off |
| Later turns | `features.goals=false` | No `ScheduleWakeup`, `Cron` or `Monitor` |
| Other models | No image generation or memories | No `WebFetch`, `WebSearch` or skills, which call models themselves. `fallbackModel` is empty, and the advisor, auto-memory and idle compaction are off |
| Repository settings | Its MCP servers are off like any other. The rest is as before | Not loaded, since their hooks run without approval. `CLAUDE.md` still is, in ask and write |

Ask and write keep the shell, file editing and questions, and the user's own hooks and permission rules still apply.

Limits:

- A shell can start anything the user could, including `claude` or `codex`. Ask shows such a command for approval, unless the user's own rules already allow it. Write does not ask.
- A user hook of type `prompt` or `agent` in Claude's settings calls a model. Hooks stay on because they may also be what guards the machine.
- Codex may still search the web inside its own turn, on the chosen model.
- A provider can reroute a request on its side. Codex reports that, and the session shows it.
- Claude's `/compact` and other slash commands do not run. Automatic compaction does, on the chosen model.
- The check covers the `CLAUDE.md` at the top of the project. Nested ones and `CLAUDE.local.md` are untested.

## Checking a session's limits

`scripts/verify/provider-control.ts` in the repository root checks the access levels, the controls and the limits above with the installed Codex and Claude CLIs against a local mock model. It uses throwaway homes whose settings try to widen each session, refuses every proxied connection, and repeats the attempts with `REVIEW_RUNTIME` unset to show that they work there. Run it after changing an adapter or updating either CLI, since a new CLI version can offer a tool or make a call these settings do not remove.

```sh
node build.mjs && cd ..
npx esbuild scripts/verify/provider-control.ts --platform=node --bundle --format=esm --outfile=dist/verify-provider.mjs
node dist/verify-provider.mjs [codex|claudeAgent]
```

Last run on 2026-12-16 with codex-cli 0.177.4 on `gpt-6.1-terra` and Claude Code 2.1.346 on `claude-sonnet-5-5`, both at low effort.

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
