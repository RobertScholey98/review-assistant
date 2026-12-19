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
| `apps/server/src/server.ts` | Accept provider refresh requests over that private parent channel |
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
| `packages/contracts/src/orchestratorMcp.ts`, `apps/server/src/mcp/OrchestratorMcpService.ts`, `apps/server/src/orchestration-v2/{Orchestrator,ThreadManagementService}.ts` | Private activity reads include restart links and pending continuation state so the host can keep the checkout until the writer finishes. |
| `apps/server/src/cli/thread.ts` | `thread start --runtime-mode`, `thread show --json --session`, and `thread control`. Private chat uses `--review-files` on read-only starts to claim uploads from stdin. |
| `packages/provider-core/src/server/attachmentPrompt.ts`, `apps/server/src/provider/DocumentText.ts`, both adapters | Include bounded text from selected chat attachments. The sandbox stays limited to the committed source tree. |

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

- The Review Assistant desktop package ships `transcribe-cpp` and builds the isolated speech worker from this tree. The standalone server does not install speech or spoken maths dependencies.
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
Staging uses the build dependency `yaml` to keep only the root importer in a temporary copy of the lockfile.
The offline install uses the locked versions, patches and platform binaries from the pnpm store recorded in
`node_modules/.modules.yaml`, even when the temporary staging directory is on a different drive.
It checks the native modules before packaging so a missing optional binary fails the build.

## Browser pane

Review Assistant's Browser pane is outside `runtime/`, in `src/core/browser/`, `src/electron/browser.ts`, `browserMenu.ts` and `browserPrint.ts` beside it, and `src/renderer/browser/`. Nothing was copied from T3 Code's preview browser. Its interaction design and its hardening were adapted, with the T3 source as reference only. T3 Code is MIT.

What was adapted, and from where:

| T3 file | What was adapted |
| --- | --- |
| `apps/desktop/src/window/DesktopWindow.ts` | The `will-attach-webview` gate and the forced web preferences. The guest's context menu: focusing the guest before the menu opens, Reload, copying a link or an image, and the editing items enabled from `editFlags` |
| `apps/desktop/src/preview/BrowserSession.ts` | A persistent session partition per scope, named by a prefix and an id, with a check that refuses any other partition. Permission handlers that deny by default and allow `clipboard-sanitized-write`. Clearing a partition's storage and cache |
| `apps/desktop/src/preview/Manager.ts` | The window-open handler that denies a page's request for a tab and has the app open it, behind when the disposition is `background-tab`. Forwarding the app's shortcuts from `before-input-event`. Ignoring `ERR_ABORTED` (-3) on a failed load, and keeping a failed load's state when loading stops without a new page |
| `apps/web/src/browser/hostedBrowserWebviewStyle.ts` | Parking a hidden webview off screen with `visibility: hidden` rather than `display: none` |
| `apps/web/src/browser/HostedBrowserWebview.tsx`, `webviewCrashRecovery.ts`, `browserViewportLayout.ts`, `packages/shared/src/previewViewport.ts` | The `allowpopups="true"` string attribute. Crash recovery by mounting the webview again. The phone and tablet preset sizes, the 1280 × 800 size T3 lists as Nest Hub Max (here named Laptop) and the CSS scale to fit |
| `apps/web/src/components/preview/PreviewMoreMenu.tsx` | The overflow menu at the end of the page tools, with a reload past the cache and the clear action |
| `apps/web/src/components/preview/*` | The order of the controls row, the address bar's focus, Enter and Escape behaviour, the loading bar and the unreachable state |

What is this project's own:

- Printing is off. `browserPrint.ts` replaces `window.print` and `document.execCommand("print")` in the page over the DevTools protocol, since Electron has no switch for it and the guest has no preload. The script does not reach a frame that runs in its own process, which is a frame from another site or a sandboxed one allowed dialogs, so such a frame can still print.
- A reload that starts nothing within 400 ms is taken for a page that came from a submitted form. Its address is loaded afresh, without the form, and a notice says so.
- A page link brings back the tab that its own redirect left elsewhere, until that tab moves on.
- A load that gives no page puts back the address of the page still showing. A tab a page opened that never shows a page closes itself.

What is different or left out, on purpose:

- A session belongs to a project, `persist:review-browser-<project id>`. T3 scopes one to an environment and a browser profile, and has ephemeral ones for incognito.
- **Clear cookies and site data** is one action for the current project and reloads its open tabs. It also clears session storage, code caches and HTTP auth. T3 has separate items for cookies and cache.
- Every permission but writing to the clipboard is denied. T3 also allows fullscreen, pointer lock and loopback requests, and asks per origin for the camera, microphone, location and reading the clipboard.
- A page that asks "leave this page?" is always left. T3 asks in a dialog when someone leaves from the app.
- The context menu adds Back, Forward, opening a link in a tab or the system browser, Copy image address and Inspect element. T3's spelling suggestions and Copy Email Address were left out.
- The overflow menu is always in the row and takes in the viewport sizes, the screenshot, DevTools and opening the page in the system browser when the pane is narrower than 448 px. T3's find, zoom, appearance and separate-window items were left out.
- Downloads are cancelled, not saved.
- A certificate error can never be overridden.
- The guest has no preload at all. T3 injects one for picking elements.
- The app's own origin is blocked for the guest by port, on any host name, for `http`, `https` and WebSocket requests. The app's server also drops every WebSocket handshake, whoever sends it.
- Tabs are a flat strip of up to eight pages in one session. Every window a page asks for is a tab, loaded by its address alone, and one a second is the most a page gets. T3 allows a real popup for a `new-window` request and sends a form's data on. Its profiles, incognito tabs and separate preview windows were left out.
- No agent control over CDP, recording, picture-in-picture, passkeys, tunnels, find-in-page, zoom controls or colour-scheme emulation.

## Pane windows

A review's panes can stand in windows of their own. The code is outside `runtime/`, in `src/core/panes/`, `src/electron/paneWindows.ts` and `paneLabel.ts` beside it, and `src/renderer/panes/`. The design follows T3 Code's thread pop-outs, which `docs/internals/10_web-ui.md` in the T3 source describes. T3 Code is MIT.

What was adapted, and from where:

| T3 file | What was adapted |
| --- | --- |
| `apps/web/src/components/ThreadPopoutHost.tsx` | One React tree that draws into an empty window through a portal, so every window shares the main page's state and there is nothing to keep in sync |
| `apps/web/src/threadPopoutStore.ts` | Opening the window under a name never used before. Replacing the new document's `createElement` and its sibling methods with the main document's, so nodes stay instances of the main window's classes. Copying the styles, the theme's constructed sheet and the root's attributes, and keeping them current. Waiting for the styles to load before anything is drawn. Taking the contents home on `pagehide`. Writing to the clipboard of the window that has the keyboard |
| `apps/web/src/lib/ownerWindow.ts` | A context that tells a component which window it is drawn in |
| `apps/desktop/src/window/DesktopWindow.ts` | Allowing `window.open` only for the expected address and name. Turning off the main page's background throttling while a pop-out is open, since a covered page stops drawing every window it draws. Destroying the pop-outs when the main page reloads, crashes or closes |

What is different or this project's own:

- The window loads an empty page from the app's own server, `/pane`. T3 opens `about:blank`. The page has no script and the window no preload, and it may load nothing else.
- A live pane moves between windows. Each pane is drawn into one element that is moved from document to document, so its React state, drafts and listeners survive. Scroll positions, focus, the selection and resize observers are put back by hand. T3 mounts a thread's chat again in its pop-out and shows a placeholder in the main window.
- A window holds any of the review's panes, several at a time, and panes move between windows. A T3 pop-out holds one thread's workspace.
- A pane window can host a `<webview>`. T3 doesn't show a hosted browser page in a pop-out and offers the way back. The `webview` element is the one the patched `createElement` still makes with the window's own document.
- A page is never moved between documents. It is taken out, and the window the pane arrives in makes a new one. Its history, with the form text the entries carry, stays in the main process meanwhile. The app's page holds only a token, which works once, for the same project and for 10 seconds, or for as long as the pane is hidden when its window closed over it (`src/core/browser/history.ts`). No more than about 8 MB of history is read for one move. An entry loses its page state unless the address inside the state is the one it is listed under (`pageState.ts`).
- The drag is a captured pointer, not the system's drag and drop. The window it began in hears all of it, works out from screen positions which window is under the pointer, and draws the line and the chip there.
- Outside every window a small window drawn by the main process carries the pane's name. It runs no script and takes no focus, clicks or keys.
- The arrangement is saved per review and its windows open again with it, each on a screen that is there. The main process allows six at once.
