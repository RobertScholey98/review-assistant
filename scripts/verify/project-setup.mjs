// npm run verify:project-setup — a model fills in how a project starts, in the real Electron app on a temp home. The app,
// its private runtime and the installed codex CLI are real. The model behind them is a server in this process, so each
// answer is fixed and nothing leaves the machine. In order:
//   - Add project on a fixture repository: the working line, the fields filled in, Undo, again, saved, the project page
//   - an answer that is no setup, and Cancel, each of which leaves the fields alone
//   - the same from Project setup inside Verify, and the suggested command run in that review on the port it was given
// Screenshots go to .scratch/project-setup/shots, or to REVIEW_SHOTS. REVIEW_PACKAGED=<path to the app's executable> runs
// the same steps against a packaged app. It prints VERIFIED, or exits non-zero with what failed.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { commit, git, initRepo, removeQuietly, root, sleep, tempDir, write } from "../lib/harness.mjs";
import { capturePrivate } from "../lib/privateCapture.mjs";
import { startMockModel } from "./provider-fixture/model.ts";

const shots = process.env.REVIEW_SHOTS ?? join(root, ".scratch/project-setup/shots");
mkdirSync(shots, { recursive: true });
const temp = tempDir("verify-project-setup-");
const bin = join(temp, "bin");
const started = join(temp, "started");

// What the model says next. Holding an answer back keeps the run at work for as long as a step needs.
let say = { text: "", gate: Promise.resolve() };
const asked = [];
const mock = await startMockModel({ script: async (conversation) => {
  if (!conversation.includes("Work out how to start this project")) return "MOCK say ok";
  asked.push(conversation);
  const { text, gate } = say;
  await gate;
  return "MOCK tool " + Buffer.from(JSON.stringify({ say: text })).toString("base64url");
} });
/** Sets the next answer, and returns what lets it go. */
const answer = (value) => {
  const { promise: gate, resolve } = Promise.withResolvers();
  say = { text: typeof value === "string" ? value : JSON.stringify(value), gate };
  return resolve;
};

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|REVIEW_|GIT_|ELECTRON_|CLAUDE|CODEX_|OPENAI_|ANTHROPIC_)/.test(k)));
Object.assign(env, {
  HOME: temp, PATH: bin + ":" + env.PATH, REVIEW_HOME: join(temp, "home"), REVIEW_RUNTIME: "private",
  REVIEW_PROVIDER: "codex", REVIEW_MODEL: "gpt-6.1-terra", ...mock.proxy, CODEX_HOME: join(temp, ".codex"), OPENAI_BASE_URL: mock.origin + "/v1",
});
write(temp, ".codex/config.toml", `model_provider = "mock"\n[model_providers.mock]\nname = "mock"\nwire_api = "responses"\nbase_url = "${mock.origin}/v1"\n`);

const WEB = { setup: "npm install", command: 'npm run dev -- --port "$PORT"', previewUrl: "/", reason: "The dev script runs Vite, which ignores PORT, so the command passes the port as a flag." };
const OWN = { setup: "", command: "npm run mine", previewUrl: "/mine" };

const packaged = process.env.REVIEW_PACKAGED;
let step = "starting";
const now = (name) => { step = name; console.log("· " + name); };
let app, child, page;
try {
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  symlinkSync(execFileSync("which", ["codex"], { encoding: "utf8" }).trim(), join(bin, "codex"));
  const seeded = execFileSync(process.execPath, [join(root, "scripts/seed-reading.mjs")], { env, encoding: "utf8" });
  const seed = JSON.parse(/^SEED (.+)$/m.exec(seeded)[1]);
  const repo = initRepo(join(temp, "shop-front"));
  write(repo, "package.json", JSON.stringify({ name: "shop-front", scripts: { dev: "vite" }, devDependencies: { vite: "8.3.6" } }));
  write(repo, "package-lock.json", "{}");
  write(repo, "vite.config.js", "export default {};\n");
  write(repo, "src/main.js", "document.body.textContent = 'Shop';\n");
  commit(repo, "A small shop");

  app = await electron.launch({ ...(packaged ? { executablePath: packaged } : { args: [root] }), env, colorScheme: null, timeout: 30000 });
  child = app.process();
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const issues = [];
  page.on("pageerror", (e) => issues.push(e.message));
  const main = (fn, arg) => app.evaluate(fn, arg);
  await main(({ BrowserWindow, nativeTheme }) => {
    nativeTheme.themeSource = "light";
    const window = BrowserWindow.getAllWindows()[0];
    window.setIgnoreMouseEvents(true);
    window.setSize(1500, 920);
  });
  const f = (selector) => page.locator(selector);
  const click = (selector) => f(selector).first().click();
  const until = async (read, what, ms = 15000) => {
    const end = Date.now() + ms;
    let last;
    for (;;) {
      try { last = await read(); if (last) return last; } catch (e) { last = e.message; }
      if (Date.now() > end) throw new Error("timed out waiting for " + what + " (last: " + JSON.stringify(last) + ")");
      await sleep(50);
    }
  };
  const shot = async (name) => {
    for (const theme of ["light", "dark"]) {
      await main(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.waitForTimeout(350);
      const png = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
      writeFileSync(join(shots, "suggest-" + name + (theme === "dark" ? "-dark" : "") + ".png"), Buffer.from(png, "base64"));
    }
    await main(({ nativeTheme }) => { nativeTheme.themeSource = "light"; });
  };
  const suggest = f("[data-suggest-setup]");
  const running = f("[data-setup-running]");
  const note = f("[data-setup-suggested]");
  const fields = async () => ({ setup: await f("[data-project-setup]").inputValue(), command: await f("[data-project-command]").inputValue(), previewUrl: await f("[data-project-preview]").inputValue() });
  const fill = async (values) => { await f("[data-project-setup]").fill(values.setup); await f("[data-project-command]").fill(values.command); await f("[data-project-preview]").fill(values.previewUrl); };
  const values = ({ setup, command, previewUrl }) => ({ setup: setup ?? "", command, previewUrl });
  const said = (reason) => `Suggested by Terra 6.1: “${reason}” Check the commands before you save.`;
  /** Presses Suggest setup and waits until the model has the request. */
  const ask = async () => {
    const before = asked.length;
    await suggest.click();
    await running.waitFor();
    assert.equal(await running.getByRole("status").innerText(), "Terra 6.1 is reading the repository. It runs nothing.");
    await until(() => asked.length > before, "the model to be asked", 60000);
  };
  const filled = async (want) => { await note.waitFor({ timeout: 20000 }); assert.deepEqual(await fields(), values(want)); };

  now("Add project: Suggest setup waits for a repository, then says what it does while it works");
  await click("[data-projects-open]");
  await click("[data-project-add]");
  assert.equal(await suggest.isEnabled(), false, "there is no repository to read yet");
  await f("#project-folder").fill(repo);
  await until(() => suggest.isEnabled(), "the button to be on");
  await fill(OWN);
  let release = answer(WEB);
  await ask();
  await f("[data-project-command]").fill("npm run mine too");
  await shot("working");
  assert.match(asked.at(-1), /package-lock\.json/);
  assert.match(asked.at(-1), /vite\.config\.js/);

  now("the answer fills in the fields, and Undo brings back what they held");
  release();
  await filled(WEB);
  assert.equal(await note.getByRole("status").innerText(), said(WEB.reason));
  assert.equal(await running.count(), 0);
  await shot("filled");
  await click("[data-undo-suggestion]");
  assert.deepEqual(await fields(), { ...OWN, command: "npm run mine too" });
  assert.equal(await note.count(), 0);

  now("an answer that is no setup leaves the fields alone and says so");
  release = answer("You can start it with npm run dev.");
  await ask();
  release();
  await f("[data-project-editor] [role=alert]").waitFor({ timeout: 20000 });
  assert.equal(await f("[data-project-editor] [role=alert]").innerText(), "The model didn't answer with a setup that can be used.");
  assert.deepEqual(await fields(), { ...OWN, command: "npm run mine too" });
  await shot("failed");

  now("Cancel leaves the fields alone, and a late answer too");
  release = answer(WEB);
  const gone = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().includes("/projects/setup/"));
  await ask();
  await click("[data-cancel-suggestion]");
  assert.equal((await gone).ok(), true);
  await running.waitFor({ state: "detached" });
  release();
  await page.waitForTimeout(2500);
  assert.deepEqual(await fields(), { ...OWN, command: "npm run mine too" });
  assert.equal(await note.count(), 0);
  assert.equal(await f("[data-project-editor] [role=alert]").count(), 0, "the earlier failure went with the new request");

  now("suggested again and saved, the project page shows the setup");
  release = answer(WEB);
  await ask();
  release();
  await filled(WEB);
  await f("[data-project-preview]").fill("/basket");
  assert.equal(await note.count(), 1, "editing a field keeps the note");
  await click("[data-project-save]");
  await f("[data-project-editor]").waitFor({ state: "detached" });
  const saved = await f("[data-projects]").innerText();
  for (const line of [WEB.setup, WEB.command, "/basket"]) assert.ok(saved.includes(line), line + " is on the project page: " + saved);
  await shot("saved");
  assert.equal(git(repo, "status", "--porcelain"), "", "the repository is as it was");
  await page.keyboard.press("Escape");
  await f("[data-projects]").waitFor({ state: "hidden" });

  now("Project setup inside Verify: the same, and nothing runs until Run application is pressed");
  const server = join(temp, "server.mjs");
  writeFileSync(server, `import { createServer } from "node:http"; import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(started)}, process.env.PORT);
const page = createServer((_, res) => res.writeHead(200, { "content-type": "text/html" }).end("<h1>Alerts</h1>"));
// An API on a port of its own answers well before the page does, and isn't the page.
createServer((_, res) => res.writeHead(200, { "content-type": "application/json" }).end("{}")).listen(0, "127.0.0.1", () => setTimeout(() => page.listen(Number(process.env.PORT), "127.0.0.1"), 1500));
const parent = process.ppid; setInterval(() => { if (process.ppid !== parent) process.exit(); }, 500).unref();\n`);
  const ALERTS = { setup: null, command: `node "${server}"`, previewUrl: "/settings", reason: "The server reads PORT itself and needs no packages." };
  await click('[data-review-card="' + seed.review + '"] [data-card-open]');
  await click("[data-verification]");
  await click('[data-verify-tab="application"]');
  await click("[data-project-settings]");
  await until(() => suggest.isEnabled(), "the button to be on");
  const before = await fields();
  release = answer(ALERTS);
  await ask();
  await shot("verify-working");
  release();
  await filled(ALERTS);
  await click("[data-undo-suggestion]");
  assert.deepEqual(await fields(), before);
  release = answer(ALERTS);
  await ask();
  release();
  await filled(ALERTS);
  await shot("verify-filled");
  await click("[data-project-save]");
  await f("[data-project-editor]").waitFor({ state: "hidden" });
  await f("[data-verify]").getByText("server.mjs", { exact: false }).first().waitFor();
  assert.equal(existsSync(started), false, "nothing has run yet");
  await f("[data-run-service=start]:enabled").click();
  await until(async () => (await f("[data-service-state]").getAttribute("data-service-state")) === "ready", "the application to be ready");
  const origin = new URL(await f("[data-verify] [data-route] [data-service-link]").first().getAttribute("href"));
  assert.equal(await (await fetch(origin)).text(), "<h1>Alerts</h1>");
  assert.equal(existsSync(started), true);
  await shot("verify-running");
  await click("[data-stop-service]");
  await f("[data-run-service=start]").waitFor();

  assert.deepEqual(issues, []);
  console.log("VERIFIED");
} catch (error) {
  console.error("FAILED at: " + step);
  if (page) await capturePrivate(page, { path: join(shots, "suggest-fail.png"), scale: "css" }).catch(() => {});
  throw error;
} finally {
  await Promise.race([app?.close().catch(() => {}), sleep(8000)]);
  if (child && child.exitCode === null) child.kill("SIGKILL");
  mock.close();
  removeQuietly(temp);
}
