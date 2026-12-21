/**
 * Built revdoc window → private service → installed provider CLIs → simulated loopback model.
 * After building the app and runtime:
 *   esbuild scripts/verify/provider-window.ts --platform=node --packages=external --bundle --format=esm --outfile=dist/verify-provider-window.mjs
 *   node dist/verify-provider-window.mjs [output-directory]
 */
import assert from "node:assert/strict";
import { capturePrivate } from "../lib/privateCapture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import { chromium, type Browser, type Page, type Request } from "playwright";
import { createPrivateRuntime } from "../../src/core/bridge/private";
import { safeText, type Provider, type SessionControl, type SessionState } from "../../src/core/bridge/session";
import type { ReviewView } from "../../src/core/types";
import { startServer, type RunningServer } from "../../src/server/index";
import { commit, git, initRepo, removeQuietly, tempDir, uiClient, write } from "../lib/harness.mjs";
import { startMockModel, MODEL } from "./provider-fixture/model";
import { addFixFixture, exerciseFixes, publishColours } from "./provider-fixture/coordination";

const output = process.argv[2];
if (output) mkdirSync(output, { recursive: true });
const checks: { name: string; observed: unknown; expected?: unknown; passed: boolean }[] = [];
const files: { file: string; label: string; width: number; height: number; theme: string; reduced: boolean; masked: { ranges: number; fields: number } }[] = [];
const errors: string[] = [];
const viewport = { width: 1440, height: 920 };
const sensitive = /[\w.+-]+@[\w.-]+|[\w-]{43,}|(?:\/(?:Users|home|private|var|tmp)\/|\b[A-Z]:[\\/])[^\n"']+|sk-ant-\w+|#ui=\S+/i;
const clean = (text: string) => safeText(stripVTControlCharacters(text).replace(new RegExp(sensitive.source, "gi"), "[redacted]"));

function check(name: string, observed: unknown, expected: unknown) {
  const passed = isDeepStrictEqual(observed, expected);
  checks.push({ name, observed, expected, passed });
  if (!passed) throw Error(name + " · " + JSON.stringify(observed));
  console.log("OK", name);
}

async function shot(page: Page, name: string, label: string) {
  if (!output) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const file = "provider-window-" + name + ".png";
  // Include the real title, session and controls. Exclude the writer prompt, which names local files.
  const dialog = await page.locator("[data-review-status]").boundingBox({ timeout: 1000 }).catch(() => null);
  const events = await page.locator("[data-session-events]").boundingBox({ timeout: 1000 }).catch(() => null);
  const clip = dialog && events && events.y > dialog.y ? {
    x: Math.round(dialog.x), y: Math.round(dialog.y), width: Math.round(dialog.width),
    height: Math.round(Math.min(dialog.y + dialog.height, events.y)) - Math.round(dialog.y),
  } : undefined;
  const masked = await capturePrivate(page, { clip, path: join(output, file) });
  files.push({
    file, masked, label: "Simulated model · " + label, theme: "light", reduced: true,
    width: clip?.width ?? viewport.width, height: clip?.height ?? viewport.height,
  });
}

// Both profiles point at the mock, including the provider this particular review won't use.
// Pass an allowlist to the private runtime. No login, user settings, CLI overrides or enclosing T3 session.
function environment(root: string, repo: string, provider: Provider, { origin, proxy }: Awaited<ReturnType<typeof startMockModel>>) {
  const home = join(root, "home");
  const bin = join(root, "bin");
  const tmp = join(root, "tmp");
  mkdirSync(bin);
  mkdirSync(tmp);
  symlinkSync(process.execPath, join(bin, "node"));
  const cli = provider === "codex" ? "codex" : "claude";
  symlinkSync(execFileSync("which", [cli], { encoding: "utf8" }).trim(), join(bin, cli));
  write(home, ".codex/config.toml", [
    'model_provider = "mock"', '[model_providers.mock]', 'name = "mock"', 'wire_api = "responses"',
    `base_url = "${origin}/v1"`, `[projects.${JSON.stringify(repo)}]`, 'trust_level = "trusted"', "",
  ].join("\n"));
  const claude = { ANTHROPIC_BASE_URL: origin, ANTHROPIC_AUTH_TOKEN: "mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  write(home, ".claude/settings.json", JSON.stringify({ env: claude }));
  return {
    ...(process.env.DEVELOPER_DIR && { DEVELOPER_DIR: process.env.DEVELOPER_DIR }),
    HOME: home, USER: "verify", TMPDIR: tmp, SHELL: "/bin/sh", LANG: "en_US.UTF-8", PATH: bin + ":/usr/bin:/bin:/usr/sbin:/sbin",
    ...proxy, CODEX_HOME: join(home, ".codex"), OPENAI_BASE_URL: origin + "/v1", CLAUDE_CONFIG_DIR: join(home, ".claude"), ...claude,
  };
}

async function run(provider: Provider) {
  const label = provider === "codex" ? "Codex" : "Claude";
  const root = tempDir("provider-window-");
  const home = join(root, "review");
  const agent = { provider, model: MODEL[provider], effort: "low", access: "ask" };
  let mock: Awaited<ReturnType<typeof startMockModel>> | undefined;
  let runtime: ReturnType<typeof createPrivateRuntime> | undefined;
  let server: RunningServer | undefined;
  let browser: Browser | undefined;
  let page: Page | undefined;
  let step = "Start the offline review";
  const verify = (name: string, observed: unknown, expected: unknown) => check(label + " · " + name, observed, expected);
  const before = checks.length;
  const errorCount = errors.length;
  try {
    process.env.REVIEW_RUNTIME = "private";
    process.env.REVIEW_HOME = home;
    for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
    process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    const repo = initRepo(join(root, "palette"));
    write(repo, "palette.ts", 'export const colour = "red";\n');
    addFixFixture(repo, home);
    commit(repo, "Original colour");
    git(repo, "checkout", "-qb", "feature");
    write(repo, "palette.ts", 'export const colour = "blue";\n');
    write(repo, "contrast.ts", "export const contrast = 4;\n");
    const tip = commit(repo, "Change the default colour and contrast");
    // Codex can continue streaming during an asynchronous question. The answer replaces that stream.
    const script = ["MOCK shell mkdir approved", "MOCK shell mkdir denied", "MOCK ask", "MOCK hang", "MOCK hang"];
    mock = await startMockModel({ script });
    const { requests, hung, lastResult } = mock;
    const env = environment(root, repo, provider, mock);
    runtime = createPrivateRuntime({ home, env });
    server = await startServer({ home, bridge: runtime.bridge, trackerMs: 0 });
    const { service } = server;
    const origin = new URL(server.url).origin;
    const ui = uiClient({ ...server, origin });
    browser = await chromium.launch({ env });
    const window = await browser.newPage({ viewport, reducedMotion: "reduce", colorScheme: "light" });
    page = window;
    window.setDefaultTimeout(12_000);
    window.on("pageerror", e => errors.push(clean(e.message)));
    const controls: Request[] = [];
    window.on("request", request => {
      if (request.method() === "POST" && request.url().endsWith("/control")) controls.push(request);
    });
    await window.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const find = (selector: string) => window.locator(selector);

    step = "Choose a writer without starting a model turn";
    const modelRequest = (method: string) => window.waitForResponse(
      response => response.url().endsWith("/v1/ui/models") && response.request().method() === method,
      { timeout: 30_000 },
    );
    const [saved, response] = await Promise.all([modelRequest("GET"), modelRequest("POST"), window.goto(server.url)]);
    verify("The window reads saved models and checks installed clients before opening a picker", {
      status: saved.status(), refreshed: response.status(), turns: requests.length,
    }, { status: 200, refreshed: 200, turns: 0 });
    await find("[data-new-review]").first().click();
    await find("[data-plan-writer]").click();
    await find('[data-plan-provider="' + provider + '"]').click();
    await find("[data-model-custom]").click();
    await find("[data-model-search]").fill(agent.model + "x");
    await find("[data-model-status]").filter({ hasText: "Did you mean " + agent.model + "?" }).waitFor();
    verify("Checking installed models preserves the typo and offers the intended ID without a turn", {
      status: response.status(), typed: await find("[data-model-search]").inputValue(), turns: requests.length,
    }, { status: 200, typed: agent.model + "x", turns: 0 });
    await shot(window, label.toLowerCase() + "-suggestion", label + " · an unlisted ID remains editable");
    await find("[data-model-custom]").click();
    await find("[data-model-search]").fill(agent.model);
    await find('[data-model-option="' + agent.model + '"][data-model-provider="' + provider + '"]').click();
    const listed = (await response.json()).data.providers.find((p: { provider: string }) => p.provider === provider);
    const model = listed.models.find((m: { id: string }) => m.id === agent.model);
    verify("The picker shows the installed provider's reasoning levels in order",
      await find("[data-effort-level]").evaluateAll(rows => rows.map(row => row.getAttribute("data-effort-level"))),
      model.efforts.map((level: { id: string }) => level.id));
    await find('[data-effort-level="low"]').click();
    await find("[data-model-done]").click();
    await find("[data-model-picker]").waitFor({ state: "hidden" });
    verify("Choosing the offered ID updates the writer at low effort", {
      model: await find("[data-plan-model]").getAttribute("data-plan-model"),
      effort: await find("[data-plan-effort]").getAttribute("data-plan-effort"), turns: requests.length,
    }, { model: agent.model, effort: "low", turns: 0 });
    await shot(window, label.toLowerCase() + "-choice", label + " · confirmed writer and effort without starting a turn");
    await window.keyboard.press("Escape");
    await find("[data-repo-path]").waitFor({ state: "hidden" });
    step = "Start the offline review";
    const input = { path: repo, base: "main", tip: "feature" };
    const plan = await ui.call("POST", "/v1/ui/plans", input);
    const { review } = await ui.call("POST", "/v1/ui/plans/create", {
      input, token: plan.token, title: label + " · Simulated colour review", choice: { kind: "skip" }, ownership: "mine", agent,
    });
    await service.idle();
    const view: ReviewView = await ui.view(review);
    const writer = view.sessions?.find(s => s.role === "writer");
    const phase = view.threads[0]?.phase;
    if (!writer?.thread) throw Error(phase?.kind === "start_failed" ? phase.error : "No writer started.");
    const { key, thread } = writer;
    const state = async (ready: (session: SessionState) => boolean) => {
      const deadline = Date.now() + 45_000;
      for (;;) {
        const activity = await service.session(review, key);
        if (!activity.ok) throw Error(activity.error.message);
        const { session, error } = activity.data;
        if (!session) throw Error("No private session");
        if (ready(session)) return session;
        const status = session.runs[0]?.status;
        if (error || Date.now() >= deadline || (status && ["failed", "interrupted", "completed", "cancelled"].includes(status))) {
          throw Error(error || `Unexpected state · ${status}, ${requests.length} model calls, ${session.requests.length} pending`);
        }
        await sleep(200);
      }
    };

    step = "Show the pending command in Activity";
    const first = await state(s => s.requests.length > 0);
    const run = first.activeRun;
    if (!run) throw Error("No active run for the command");
    await service.pollAsks();
    await window.goto(server.url);
    await find(`[data-review-card="${review}"] [data-card-open]`).click();
    await find("[data-activity-open]").click();
    await find("[data-work-details], [data-review-activity]").first().waitFor();
    if(await find("[data-work-details]").isVisible()) await find("[data-work-details]").click();
    const row = find(`[data-activity-session="${key}"]`);
    await row.click();
    const panel = find(`[data-review-activity] [data-session-panel="${thread}"]`);
    const pending = panel.locator("[data-session-request]");
    await pending.waitFor();
    const summary = await panel.locator("[data-session-agent] summary").innerText();
    const name = provider === "codex" ? "Terra 6.1" : "Sonnet 5.5";
    verify("Activity shows the waiting writer and effective permissions", {
      waiting: (await row.innerText()).includes("1 waiting for input"),
      summary: summary.includes(`${label} · ${name} · low effort · Approval required`) && summary.includes(agent.model),
      agent: first.agent,
    }, { waiting: true, summary: true, agent: { ...agent, runtimeMode: "approval-required" } });

    // Compare the browser POST and the private runtime's acknowledgement with an independent session read.
    const control = async (button: string, expected: SessionControl, notice: string, version?: string) => {
      if (expected.action !== "interrupt") assert.match(version ?? "", /^[a-f0-9]{64}$/);
      const body = expected.action === "interrupt" ? expected : { ...expected, expected: version };
      const [response] = await Promise.all([
        window.waitForResponse(r => new URL(r.url()).pathname === `/v1/ui/reviews/${review}/session/${thread}/control`, { timeout: 50_000 }),
        panel.locator(`[data-session-${button}]`).click(),
      ]);
      const result = await response.json();
      const target = expected.action === "interrupt" ? { run, status: "stopped" } : { request: expected.request, status: "recorded" };
      verify(expected.action + " targets the exact request or run", {
        post: isDeepStrictEqual(response.request().postDataJSON(), body),
        ack: isDeepStrictEqual(result, { ok: true, data: { action: expected.action, ...target } }),
      }, { post: true, ack: true });
      await panel.getByText(notice, { exact: true }).waitFor();
    };
    const refresh = async () => {
      await service.pollAsks();
      await Promise.all([
        window.waitForResponse(r => new URL(r.url()).pathname === `/v1/ui/reviews/${review}/threads/${thread}/activity`),
        find('[data-review-status] [aria-label="Refresh review"]').click(),
      ]);
      await panel.getByRole("button", { name: "Refresh", exact: true }).waitFor();
    };

    for (const name of ["approved", "denied"]) {
      step = "Review mkdir " + name;
      const current = name === "approved" ? first : await state(s => s.requests.some(r => r.id !== first.requests[0]!.id));
      const request = current.requests[0]!;
      if (name === "denied") await refresh();
      await pending.getByText("mkdir " + name, { exact: false }).waitFor();
      await pending.getByText("Approval covers this command only.", { exact: false }).waitFor();
      await pending.locator("[data-session-deny]:enabled").waitFor();
      verify("mkdir " + name + " waits for a separate decision", {
        kind: request.kind, sameRun: request.run === run, sameRequest: request.id === await pending.getAttribute("data-session-request"),
        answerable: request.answerable, exists: existsSync(join(repo, name)),
      }, { kind: "command", sameRun: true, sameRequest: true, answerable: true, exists: false });
      if (name === "approved") {
        await control("approve", { action: "approve_once", request: request.id }, "Approved once.", request.expected);
      } else {
        await shot(window, label.toLowerCase() + "-permission", label + " asks again after one approval");
        await control("deny", { action: "deny", request: request.id }, "Permission denied.", request.expected);
      }
    }

    step = "Answer the provider's question";
    const asking = await state(s => s.requests.length === 1 && s.requests[0]?.kind === "question");
    const asyncQuestion = provider === "codex" && requests[2]!.tools.includes("request_user_input_async")
      && !requests[2]!.tools.includes("request_user_input");
    const beforeReply = asyncQuestion ? 4 : 3;
    verify("Only the approved directory was created", ["approved", "denied"].map(name => existsSync(join(repo, name))), [true, false]);
    const request = asking.requests[0]!;
    const question = request.questions[0]!;
    await refresh();
    await pending.getByText(/Which colour\?/).waitFor();
    await pending.getByRole("button", { name: /^Red/ }).waitFor();
    await pending.locator('[aria-pressed="false"]:enabled').first().waitFor();
    verify("Activity offers both choices and requires an answer", {
      sameRequest: request.id === await pending.getAttribute("data-session-request"), sameRun: request.run === run,
      options: question.options.map(o => o.label), disabled: await panel.locator("[data-session-answer]").isDisabled(),
    }, { sameRequest: true, sameRun: true, options: ["Red", "Blue"], disabled: true });
    const blue = pending.getByRole("button", { name: /^Blue/ });
    await blue.click();
    await pending.locator("[data-session-answer]:enabled").waitFor();
    await shot(window, label.toLowerCase() + "-question", label + " clarification with Blue selected");
    verify("Only Blue is selected", {
      blue: await blue.getAttribute("aria-pressed"), selected: await pending.locator('[aria-pressed="true"]').count(),
    }, { blue: "true", selected: 1 });
    await control("answer", { action: "answer", request: request.id, answers: { [question.id]: "Blue" } }, "Answer recorded.", request.expected);
    await state(s => s.activeRun === run && !s.requests.length && hung.size === 1 && requests.length === beforeReply + 1);
    // Both choices appear in the original question. Only inspect the new input or tool result.
    const message = JSON.parse(requests[beforeReply]!.body).input?.at(-1);
    const result = lastResult(beforeReply);
    const reply = asyncQuestion ? message?.role === "user" && message.content[0]?.text === "Which colour?\nBlue"
      : /\bBlue\b/.test(result) && !/\bRed\b/.test(result);
    verify("Blue reached the simulated model in the reply", reply, true);

    step = "Interrupt the pending model stream";
    await refresh();
    await pending.waitFor({ state: "hidden" });
    const latest = panel.locator("[data-recent-event]");
    await latest.waitFor({ timeout: 15_000 });
    const seen = requests.length;
    const readback = await window.waitForResponse(r =>
      new URL(r.url()).pathname === `/v1/ui/reviews/${review}/threads/${thread}/activity`, { timeout: 15_000 });
    verify("The open active session follows progress without a control or model turn", {
      sameRun: (await readback.json()).data.session.activeRun === run,
      event: !!(await latest.textContent()), turns: requests.length - seen, actions: controls.length,
    }, { sameRun: true, event: true, turns: 0, actions: 3 });
    const author = view.threads.find(t => t.n === writer.thread)?.thread;
    if (!author) throw Error("Missing author for the simulated review");
    await publishColours(server, review);
    await control("interrupt", { action: "interrupt", run }, "Run stopped.");
    const stopped = await state(s => !s.activeRun && s.runs[0]?.id === run);
    await panel.locator("[data-session-interrupt]").waitFor({ state: "hidden" });
    await panel.locator("[data-session-state]").filter({ hasText: /· interrupted$/ }).waitFor();
    await refresh();
    // The selected row leaves status to the active writer panel.
    await panel.locator("[data-session-state]").filter({ hasText: /· interrupted$/ }).waitFor();
    verify("The selected writer still shows the interruption after refresh", {
      selected: await row.getAttribute("aria-pressed"),
      writer: (await panel.locator("[data-session-agent]").innerText()).includes("Writer"),
    }, { selected: "true", writer: true });
    await shot(window, label.toLowerCase() + "-stopped", label + " confirms interruption of the selected run");
    const responses = panel.locator("[data-session-responses]");
    await responses.locator(":scope > summary").click();
    await responses.locator("[data-control-outcome]").nth(3).waitFor();
    const local = (await ui.view(review) as ReviewView).sessions?.find(s => s.key === key)?.controls;
    const history = await responses.innerText();
    const references = responses.locator("code");
    verify("The writer's four responses survive a fresh reading, separately from provider results", {
      outcomes: local?.map(r => [r.action, r.outcome, r.run === run]),
      decisions: ["Run stopped", "Answer recorded", "Approved once", "Permission denied"].every(word => history.includes(word)),
      singleRun: await references.count() === 1 && await references.first().textContent() === run,
      privateText: /mkdir|Blue|Which colour/.test(history),
    }, { outcomes: [["interrupt", "stopped", true], ["answer", "recorded", true], ["deny", "recorded", true],
      ["approve_once", "recorded", true]], decisions: true, singleRun: true, privateText: false });
    await shot(window, label.toLowerCase() + "-responses", label + " · the answers, grants, denials and interruption all refer to this run");
    verify("The provider stopped without an answer or a denied write", {
      status: stopped.runs[0]?.status, answer: stopped.runs[0]?.answer, openStreams: hung.size,
      denied: existsSync(join(repo, "denied")), sameHead: git(repo, "rev-parse", "HEAD") === tip,
    }, { status: "interrupted", answer: null, openStreams: 0, denied: false, sameHead: true });
    const endpoint = provider === "codex" ? "/v1/responses" : "/v1/messages";
    verify("Activity sent one command per decision", controls.map(r => r.postDataJSON().action), ["approve_once", "deny", "answer", "interrupt"]);
    verify("Every simulated model request used the chosen model at low effort", {
      calls: requests.length, endpoints: [...new Set(requests.map(r => r.path.split("?")[0]))],
      models: [...new Set(requests.map(r => r.model))],
      efforts: [...new Set(requests.map(r => {
        const body = JSON.parse(r.body);
        return provider === "codex" ? body.reasoning?.effort : body.output_config?.effort;
      }))],
    }, { calls: beforeReply + 1, endpoints: [endpoint], models: [agent.model], efforts: ["low"] });
    step = "Coordinate two fixes through the installed client";
    await exerciseFixes({ server, page: window, id: review, repo, tip, script, mock, verify,
      capture: (name, title) => shot(window, label.toLowerCase() + "-" + name, label + " · " + title) });
    verify("Fixes use only the selected model and effort", requests.slice(beforeReply + 1).map(r => {
      const body = JSON.parse(r.body);
      return [r.model, provider === "codex" ? body.reasoning?.effort : body.output_config?.effort];
    }), Array(5).fill([agent.model, "low"]));
    verify("Renderer exceptions", errors.slice(errorCount), []);
  } catch (error) {
    const message = clean(error instanceof Error ? error.message : String(error));
    if (checks.length === before || checks.at(-1)?.passed) checks.push({ name: label + " · " + step, observed: message, passed: false });
    console.error(label, step, message);
    if (page) await shot(page, label.toLowerCase() + "-failure", label + " · " + step).catch(() => {});
    process.exitCode = 1;
  } finally {
    try {
      const closed = await Promise.allSettled([browser?.close(), server?.close(), runtime?.close()]);
      for (const result of closed) {
        if (result.status === "rejected") {
          checks.push({ name: label + " · Close the fixture", observed: clean(String(result.reason)), passed: false });
          process.exitCode = 1;
        }
      }
    } finally {
      mock?.close();
      removeQuietly(root);
    }
  }
}

for (const provider of ["codex", "claudeAgent"] as const) {
  await run(provider);
  if (!output) continue;
  const report = {
    simulated: ["model"], description: "Local simulated model endpoints, installed provider CLIs, private runtime and built revdoc renderer.",
    checks, files, errors,
  };
  writeFileSync(join(output, "provider-window.json"), JSON.stringify(report, (_, v) => typeof v === "string" ? clean(v) : v, 2) + "\n");
}
