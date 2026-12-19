import { scriptPlanner } from "../lib/scriptPlanner.mjs";
// The editorial walk: the reading seed's review in Chromium, served by the integrated server with a FakeBridge, checking
// what the reader can do with an item's story without anything being sent.
//
//   node scripts/verify/editorial.mjs [--keep] [--strict] [--renderer <built dist/renderer>]
//
// It never reads or writes the shared dist/. The renderer is built by Vite into a temporary package root (or copied from
// --renderer), the server is bundled beside it, and the review is seeded by scripts/seed-reading.mjs into a temporary
// home. Chromium runs with a fresh profile and every request outside 127.0.0.1 is refused, so the walk is offline.
//
// It proves that
//   - a controlled example's cases switch, one pressed at a time, and the shown case follows;
//   - Apply fix and both Request test buttons open an editable draft that Cancel closes without a start or a send;
//   - a Further learning question opens Learn with that question in its words box;
//   - Tests and coverage starts closed, and turning it off in Settings → Reading hides it, also after a reload;
//   - project knowledge is saved only after Remember for this project and Remember, and Forget in Settings removes it;
//   - a thumbs-up on a selection asks for words but saves nothing unless the reader writes and remembers them.
// --strict also fails on story text drawn with raw Markdown backticks, which is otherwise reported only.
// --keep leaves the temporary folder, with screenshots of each step, and prints where it is.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { removeQuietly, root, selectIn, sleep, tempDir } from "../lib/harness.mjs";

const args = process.argv.slice(2);
const at = args.indexOf("--renderer");
const prebuilt = at === -1 ? null : resolve(args[at + 1] ?? "");
const keep = args.includes("--keep");
if (args.some((a, i) => a.startsWith("--") && a !== "--keep" && a !== "--strict" && a !== "--renderer") || (at !== -1 && !args[at + 1])) {
  console.error("usage: node scripts/verify/editorial.mjs [--keep] [--strict] [--renderer <built dist/renderer>]");
  process.exit(2);
}

const ITEM = "zero-threshold";
const EXAMPLE = "What a rule's threshold becomes after loading";
const TOPIC = "Which values does `||` treat as missing that `??` does not?";
const FACT = "In config parsing, a default is applied with `??` or an explicit `== null` check, never `||`, because 0 is a meaningful limit.";

class Failed extends Error {}
const need = (ok, what) => {
  if (!ok) throw new Failed(what);
};
async function until(read, ok, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const got = await read().catch(() => undefined);
    if (got !== undefined && ok(got)) return got;
    if (Date.now() > deadline) throw new Failed(`${what}: ${JSON.stringify(got)}`);
    await sleep(100);
  }
}

const tmp = tempDir("review-editorial-");
const app = join(tmp, "app");
const home = join(tmp, "home");
const shots = join(tmp, "shots");
mkdirSync(join(app, "dist"), { recursive: true });
mkdirSync(shots);
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "review-assistant", version, private: true, type: "module" }));
symlinkSync(join(root, "node_modules"), join(app, "node_modules"), "dir");

// ---- the renderer, the server and the review, all under tmp ----

const started = Date.now();
if (prebuilt) {
  need(existsSync(join(prebuilt, "index.html")), `${prebuilt} holds no index.html`);
  cpSync(prebuilt, join(app, "dist", "renderer"), { recursive: true });
} else {
  const [{ build: viteBuild }, { default: react }, { default: tailwindcss }] = await Promise.all([import("vite"), import("@vitejs/plugin-react"), import("@tailwindcss/vite")]);
  await viteBuild({
    root: join(root, "src", "renderer"),
    base: "/",
    configFile: false,
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": join(root, "src", "renderer") } },
    build: { outDir: join(app, "dist", "renderer"), emptyOutDir: true, modulePreload: { polyfill: false }, chunkSizeWarningLimit: 4096 },
    logLevel: "error",
  });
}
await build({ entryPoints: [join(root, "scripts", "verify", "editorial-server.ts")], outfile: join(app, "server.mjs"), bundle: true, platform: "node", format: "esm", target: "node22", packages: "external", logLevel: "error" });
const seeded = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "scripts", "seed-reading.mjs")], { cwd: root, env: { ...process.env, REVIEW_HOME: home }, encoding: "utf8" });
const seedLine = /^SEED (.+)$/m.exec(seeded.stdout ?? "");
if (seeded.status !== 0 || seedLine === null) {
  console.error(`the seed failed (exit ${seeded.status}):\n${seeded.stdout}${seeded.stderr}`);
  removeQuietly(tmp);
  process.exit(1);
}
const seed = JSON.parse(seedLine[1]);
console.log(`built and seeded in ${Math.round((Date.now() - started) / 1000)} s`);

const { serve } = await import(pathToFileURL(join(app, "server.mjs")).href);
const { server, bridge, logged: serverLog } = await serve(home);
const origin = `http://127.0.0.1:${server.port}`;
const prefs = () => {
  const p = server.service.prefs();
  if (!p.ok) throw new Failed(`prefs: ${p.error.message}`);
  return p.data.settings;
};
/** What has left the review for an agent: starts and sends on the bridge, and rounds waiting to go. */
const outbound = async () => {
  const view = await server.service.view(seed.review);
  return { starts: bridge.started.length, sends: bridge.sent.length, pending: view?.ok ? view.data.rounds.open.length : null };
};

const browser = await chromium.launch();
const results = [];
let failed = false;

async function walk(name, run) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  // Offline: the page may reach only this server.
  await context.route((url) => !url.href.startsWith(origin), (route) => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(`threw: ${e}`));
  const reload = async () => {
    await page.goto(server.url);
    const card = page.locator(`[data-review-card="${seed.review}"] [data-card-open]`);
    await card.or(page.locator("[data-page-scroll] [data-overview], [data-item-page] h1")).first().waitFor({ timeout: 30_000 });
    if (await card.isVisible()) {
      // The window reopens the review where it was last read: its overview, or the item it showed.
      await card.click();
      await page.locator("[data-page-scroll] [data-overview], [data-item-page] h1").first().waitFor();
    }
  };
  const openItem = async (id = ITEM) => {
    const row = page.locator(`[data-sidebar-panel="review"] [data-item-row="${id}"]`);
    if (!(await row.isVisible().catch(() => false))) {
      for (const label of await page.locator("[data-chapter-label], [data-path-group-label]").all()) {
        if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
        if (await row.isVisible().catch(() => false)) break;
      }
    }
    await row.click();
    await page.locator(`[data-item-page="${id}"] h1`).waitFor();
  };
  const shot = (step) => page.screenshot({ path: join(shots, `${name}-${step}.png`) });
  const t0 = Date.now();
  try {
    await reload();
    const detail = await run({ page, reload, openItem, shot });
    const unexpected = errors.filter((e) => !/Failed to load resource/.test(e));
    need(unexpected.length === 0, `the window logged ${JSON.stringify(unexpected)}`);
    results.push({ name, ok: true, ms: Date.now() - t0, detail });
    console.log(`ok   ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
  } catch (e) {
    failed = true;
    await shot("failed").catch(() => {});
    results.push({ name, ok: false, error: String(e.message ?? e) });
    console.log(`FAIL ${name}: ${e.message ?? e}`);
    if (!(e instanceof Failed)) console.log(e.stack);
  } finally {
    await context.close();
  }
}

/** Opens the draft behind a `data-propose` button, checks it is editable, edits it, and cancels. Nothing may leave. */
async function draftOnly(page, button, words) {
  const before = await outbound();
  await button.scrollIntoViewIfNeeded();
  await button.click();
  const dialog = page.locator("[data-proposal]");
  await dialog.waitFor();
  const box = dialog.getByLabel("Suggested comment");
  const text = await box.inputValue();
  need(words(text), `the draft reads ${JSON.stringify(text)}`);
  need(await box.isEditable(), "the draft is not editable");
  await box.fill(text + " Edited by the reader.");
  need((await box.inputValue()).endsWith("Edited by the reader."), "the draft kept no edit");
  const send = dialog.locator("[data-send-now]");
  const pending = dialog.locator("[data-add-pending]");
  const hint = await box.evaluate(el => el.ariaDescribedByElements?.map(node => node.textContent).join(" ").trim());
  need(hint, "the suggested comment has no action hint");
  const controls = { send: await send.count(), pending: await pending.count(), hint };
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  await sleep(300);
  const after = await outbound();
  need(JSON.stringify(after) === JSON.stringify(before), `opening and cancelling the draft moved ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
  // Reopened, the draft starts from the suggestion again: the cancelled edit is gone.
  await button.click();
  await dialog.waitFor();
  const again = await dialog.getByLabel("Suggested comment").inputValue();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  return { chars: text.length, controls, reopenedFresh: again === text };
}

// ---- the walks ----

await walk("example-switches", async ({ page, openItem, shot }) => {
  await openItem();
  const fig = page.locator("[data-story-example]").filter({ hasText: EXAMPLE });
  await fig.waitFor();
  const group = fig.getByRole("group", { name: EXAMPLE });
  const cases = group.getByRole("button");
  const labels = await cases.allInnerTexts();
  need(labels.length === 4, `the example offers ${labels.length} cases: ${labels}`);
  const shown = () => fig.locator("[aria-live]").innerText();
  const first = await shown();
  const pressed = () => cases.evaluateAll((all) => all.map((b) => b.getAttribute("aria-pressed")));
  need((await pressed()).join() === "true,false,false,false", `the first case is not the one pressed: ${await pressed()}`);
  const seen = [first];
  for (let i = 1; i < labels.length; i++) {
    await cases.nth(i).click();
    const now = await until(shown, (t) => t !== seen.at(-1), `the shown case after ${labels[i]}`);
    seen.push(now);
    need((await pressed()).filter((p) => p === "true").length === 1 && (await cases.nth(i).getAttribute("aria-pressed")) === "true", `pressing ${labels[i]} leaves ${await pressed()}`);
  }
  need(seen[2].includes("Before") && !seen[0].includes("Before"), "the Before line does not follow the case");
  // Keyboard: Tab reaches the cases and Space picks one.
  await cases.nth(0).focus();
  await page.keyboard.press("Space");
  need((await cases.nth(0).getAttribute("aria-pressed")) === "true", "Space on the first case does not pick it");
  await shot("example");
  return { cases: labels };
});

await walk("drafts-not-sent", async ({ page, openItem, shot }) => {
  await openItem();
  const fix = page.locator('[data-story-block="concern"] [data-propose="Apply fix"]');
  const fixed = await draftOnly(page, fix, (t) => t.startsWith("In `validateRule`"));
  const fig = page.locator("[data-story-example]").filter({ hasText: EXAMPLE });
  await fig.getByRole("button", { name: "Threshold of 0" }).click();
  const example = await draftOnly(page, fig.locator('[data-propose="Request test"]'), (t) => t.includes("“" + EXAMPLE + "” (Threshold of 0)") && t.includes('{ "threshold": 0 }'));
  const coverage = page.locator("[data-reading-coverage]");
  await coverage.locator("summary").click();
  const caseButton = coverage.locator('[data-propose="Request test"]').first();
  const suggested = await draftOnly(page, caseButton, (t) => t.startsWith("Check existing tests") && t.includes("keep a threshold of 0"));
  await shot("drafts");
  return { fix: fixed, example, coverageCase: suggested };
});

await walk("further-learning", async ({ page, openItem, shot }) => {
  await openItem();
  const before = await outbound();
  const section = page.locator("[data-further-learning]");
  await section.scrollIntoViewIfNeeded();
  await section.getByRole("button", { name: TOPIC.replaceAll("`", "") }).click();
  const dialog = page.locator("[data-learn-dialog]");
  await dialog.waitFor();
  const words = await until(() => dialog.locator("[data-learn-words]").inputValue(), (v) => v.length > 0, "the Learn words box");
  need(words === TOPIC, `Learn opened with ${JSON.stringify(words)}, not the question`);
  await shot("learn");
  await sleep(500);
  const after = await outbound();
  const sentQuestion = bridge.started.slice(before.starts).some((s) => JSON.stringify(s).includes("treat as missing"));
  need(!sentQuestion && after.sends === before.sends, `opening Learn sent the question: ${JSON.stringify({ before, after })}`);
  return { starts: after.starts - before.starts };
});

await walk("coverage-setting", async ({ page, openItem, reload, shot }) => {
  await openItem();
  const coverage = page.locator("[data-reading-coverage]");
  await coverage.waitFor();
  need((await coverage.getAttribute("open")) === null, "Tests and coverage starts open");
  need(!(await coverage.locator("[data-test]").first().isVisible().catch(() => false)), "a cited test shows while the section is closed");
  await page.locator("[data-settings-open]").click();
  await page.locator('[data-settings-page="reading"]').click();
  const toggle = page.locator('[data-setting-control="coverageSection"]');
  need((await toggle.getAttribute("aria-checked")) === "true", "the setting does not start on");
  await toggle.click();
  await until(async () => prefs().coverageSection, (v) => v === false, "the stored coverageSection");
  await page.keyboard.press("Escape");
  await page.locator("[data-settings]").waitFor({ state: "detached" });
  await until(() => coverage.count(), (n) => n === 0, "Tests and coverage after turning it off");
  await reload();
  await openItem();
  await sleep(300);
  need((await coverage.count()) === 0, "Tests and coverage is back after a reload");
  await shot("coverage-off");
  // Back on, for the other walks and the next run on this home.
  await page.locator("[data-settings-open]").click();
  await page.locator('[data-settings-page="reading"]').click();
  await toggle.click();
  await until(async () => prefs().coverageSection, (v) => v === true, "the stored coverageSection turned back on");
  await page.keyboard.press("Escape");
  await coverage.waitFor();
});

await walk("project-insight", async ({ page, openItem, reload, shot }) => {
  need((prefs().insights ?? []).length === 0, "insights are stored before any opt-in");
  await openItem();
  const knowledge = page.locator("details").filter({ has: page.locator("summary", { hasText: "Project knowledge" }) });
  await knowledge.scrollIntoViewIfNeeded();
  need((await knowledge.getAttribute("open")) === null, "Project knowledge starts open");
  await knowledge.locator("summary").click();
  const fact = page.locator("[data-project-fact]").filter({ hasText: FACT.replaceAll("`", "") });
  await fact.waitFor();
  need((prefs().insights ?? []).length === 0, "opening Project knowledge stored something");
  await knowledge.getByRole("button", { name: "Remember for this project" }).first().click();
  const dialog = page.locator("[data-reading-feedback]");
  await dialog.waitFor();
  const prefilled = await dialog.getByLabel("What to remember").inputValue();
  need(prefilled === FACT, `the dialog holds ${JSON.stringify(prefilled)}`);
  // Cancel stores nothing.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  need((prefs().insights ?? []).length === 0, "Cancel stored the fact");
  await knowledge.getByRole("button", { name: "Remember for this project" }).first().click();
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Remember", exact: true }).click();
  const stored = await until(async () => prefs().insights ?? [], (all) => all.length === 1, "the stored insight");
  need(stored[0].scope === "project" && stored[0].project && stored[0].text === FACT, `stored ${JSON.stringify(stored[0])}`);
  await until(() => fact.count(), (n) => n === 0, "the remembered fact leaving the item");
  await reload();
  await openItem();
  need((await fact.count()) === 0, "the remembered fact is offered again after a reload");
  await page.locator("[data-settings-open]").click();
  await page.locator('[data-settings-page="reading"]').click();
  const row = page.locator('[data-setting="insights"]');
  await row.getByText(FACT).waitFor();
  need((await row.innerText()).includes("Project knowledge"), "Settings does not label the entry Project knowledge");
  await shot("remembered");
  await row.getByRole("button", { name: "Forget" }).click();
  await until(async () => (prefs().insights ?? []).length, (n) => n === 0, "Forget emptying the stored insights");
  await page.keyboard.press("Escape");
  await knowledge.locator("summary").click().catch(() => {});
  await until(() => fact.count(), (n) => n > 0, "the forgotten fact offered again");
});

await walk("thumbs-optional", async ({ page, openItem, shot }) => {
  await openItem();
  const before = { insights: (prefs().insights ?? []).length, out: await outbound() };
  await selectIn(page, '[data-story-block="paragraph"]', "An operator writes alert rules");
  const up = page.locator("[data-pill-up]");
  need(await up.isVisible(), "the selection pill offers no thumbs-up");
  await up.click();
  const dialog = page.locator("[data-reading-feedback]");
  await dialog.waitFor();
  const remember = dialog.getByRole("button", { name: "Remember", exact: true });
  need(await remember.isDisabled(), "Remember is enabled with no words");
  await sleep(500);
  const advice = await dialog.innerText();
  await shot("thumbs");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  // The item reads as before, with nothing to rate first.
  await selectIn(page, '[data-story-block="paragraph"]', "An operator writes alert rules");
  await page.keyboard.press("Escape");
  const after = { insights: (prefs().insights ?? []).length, out: await outbound() };
  need(after.insights === before.insights, "a thumbs-up stored a preference with no words");
  return { advice: /Suggestions unavailable/.test(advice) ? "unavailable" : /Thinking/.test(advice) ? "thinking" : "offered", startsForAdvice: after.out.starts - before.out.starts };
});

// Report-only unless --strict: story text the page draws with its Markdown still showing, such as `code` in backticks.
await walk("literal-markup", async ({ page, openItem }) => {
  await openItem();
  await page.locator("[data-reading-coverage] summary").click();
  await page.locator("details").filter({ has: page.locator("summary", { hasText: "Project knowledge" }) }).locator("summary").click();
  const raw = await page.locator("[data-item-page]").evaluate((root) => {
    const found = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      if (!/`[^`]+`/.test(n.data) || n.parentElement.closest("pre, code, textarea, [data-excerpt], [data-test]")) continue;
      const where = n.parentElement.closest("[data-further-learning]") ? "further learning" : n.parentElement.closest("[data-reading-coverage]") ? "suggested case" : n.parentElement.closest('[data-story-block="concern"]') ? "suggested fix" : n.parentElement.closest("details") ? "project knowledge" : "other";
      found.push(`${where}: ${n.data.slice(0, 70)}`);
    }
    return found;
  });
  need(!args.includes("--strict") || raw.length === 0, `${raw.length} passages show raw backticks: ${JSON.stringify(raw)}`);
  return { rawBackticks: raw.length, where: [...new Set(raw.map((r) => r.split(":")[0]))] };
});

// The lightweight agent is scripted. Drive actual starts, polls, storage and item overlays.
const responses = new Map();
bridge.final = async thread => responses.get(thread) ?? null;
scriptPlanner(bridge);
async function complete(index, text) {
  const started = await until(async () => bridge.started[index], Boolean, "read-only start");
  need(started.agent.access === "read-only", "an advisory session could write");
  responses.set(started.thread, {kind:"text", text});
  bridge.finish(started.thread);
  for (let i = 0; i < 4; i++) {
    await server.service.pollAsks();
    await server.service.idle();
  }
  return started;
}

await walk("personalised-words", async ({ page, openItem, shot }) => {
  await openItem();
  const index = bridge.started.length;
  await selectIn(page, '[data-story-block="paragraph"]', "An operator writes alert rules");
  await page.locator("[data-pill-up]").click();
  const dialog = page.locator("[data-reading-feedback]");
  const preference = "I like examples from the actual configuration.";
  const started = await complete(index, preference);
  need(started.agent.effort === "low", "feedback asked for high effort");
  await dialog.getByText(preference).click({timeout:6000});
  await dialog.getByRole("button", {name:"Remember",exact:true}).click();
  await until(async () => prefs().insights, a => a?.some(e => e.text === preference), "stored preference");
  const job = await until(async () => bridge.started[index + 1], Boolean, "wording request");
  const {items} = JSON.parse(job.message.trim().split("\n").at(-1));
  need(items.length > 0 && items.length <= 4 && !job.message.includes("An operator writes alert rules"), "wrong scope");
  const summary = "For example, " + items[0].fields.summary;
  await complete(index + 1, JSON.stringify({items:[{key:items[0].key,fields:{summary}}]}));
  const status = await until(async () => {
    await server.service.pollAsks();
    return (await server.service.view(seed.review)).data.adaptation;
  }, a => a?.stand.kind === "done", "wording result");
  const id = status.suggestions[0].item;
  need(id !== ITEM, "the open item changed");
  await openItem(id);
  const control = page.locator("[data-suggested-wording]");
  await control.getByText("Try suggested wording").click({timeout:5000});
  await until(() => page.locator("[data-item-summary]").first().textContent(), t => t.startsWith("For example,"), "alternative");
  await shot("alternative");
  await control.getByText("Show original").click();
  await control.getByText("Dismiss").click();
  await control.waitFor({state:"detached",timeout:5000});
  const stale = server.service.setPrefs({previousInsights:[],settings:{insights:[]}});
  need(!stale.ok && prefs().insights.length === 1, "an old window erased the preference");
  return {eligible:items.length, adapted:id};
});

await walk("plan-before-sending", async ({ page, openItem, shot }) => {
  await openItem();
  const index = bridge.started.length;
  await page.locator('[data-propose="Apply fix"]').click();
  await page.locator("[data-proposal] [data-add-pending]").click();
  await until(outbound, v => v.pending === 1, "pending request");
  need(bridge.started.length === index, "a draft started a writer");
  await page.locator("[data-rounds-menu]").click();
  await page.locator("[data-plan-first]").click({timeout:5000});
  const plan = "Add the zero case first, then fix the loader.";
  const started = await complete(index, plan);
  need(started.message.includes("validateRule"), "the plan missed the request");
  const dialog = page.locator("[data-batch-plan]");
  const box = dialog.getByLabel("Plan for this batch");
  await until(() => box.inputValue({timeout:500}), t => t === plan, "editable plan");
  const edited = plan + " Check the default too.";
  await box.fill(edited);
  await shot("proposal");
  need(bridge.started.length === index + 1, "planning started a writer");
  await dialog.getByRole("button", {name:"Send with plan"}).click();
  const assignmentPlan = await until(async () => bridge.started[index + 1], Boolean, "orchestrator");
  need(assignmentPlan.agent.access === "read-only" && assignmentPlan.message.includes(edited), "orchestrator missed guidance");
  const writer = await until(async () => bridge.started[index + 2], Boolean, "writer");
  need(writer.message.includes(edited), "the writer did not get the edited plan");
  return {pending:(await outbound()).pending};
});

await walk("opinion-in-context", async ({ page, openItem, shot }) => {
  const writer = bridge.started.at(-1);
  const current = (await server.service.view(seed.review)).data;
  const chain = current.itemChains.find(c => c.anchor.item === ITEM).n;
  const response = "Should blank strings also count as missing?";
  const said = await server.service.reply(seed.review, {thread:writer.thread, chain, text:response, outcome:"question"});
  need(said.ok, "reply was refused " + JSON.stringify(said.error));
  bridge.finish(writer.thread);
  await server.service.pollRounds();
  await openItem();
  const reply = page.locator(`[data-chain-seq="${chain}-2"] [data-ask-reply]`).first();
  if (!(await reply.isVisible())) {
    const marker = page.locator(`[data-chain-marker="${chain}"]`).first();
    if (await marker.isVisible()) await marker.click();
  }
  await reply.click({ timeout: 5000 });
  const dialog = page.locator("[data-reply-question]");
  need((await dialog.innerText()).includes(response), "the reply is missing");
  await dialog.getByText("Second opinion", {exact:true}).click();
  const question = "What should happen to an empty threshold?";
  await dialog.getByLabel("Question", {exact:true}).fill(question);
  const index = bridge.started.length;
  await dialog.getByText("Get opinion", {exact:true}).click();
  const independent = "An empty string currently becomes a zero. Reject that input separately.";
  const session = await complete(index, independent);
  need(session.agent.provider !== writer.agent.provider, "the default reader used the same provider");
  need(session.message.includes(question) && !session.message.includes(response), "the original opinion influenced the independent read");
  await dialog.getByText(independent).waitFor({timeout:6000});
  await shot("independent");
  await dialog.getByText("Ask in original conversation", {exact:true}).click();
  const follow = await until(async () => bridge.started[index+1], Boolean, "follow-up");
  need(follow.agent.access === "read-only" && follow.message.includes(independent) && follow.message.includes(response), "follow-up lost its context");
  need((await outbound()).pending === 0, "a question was turned into an edit");
  return {reader:session.agent.provider};
});

await browser.close();
await server.close();
const report = { review: seed.review, results, serverLog: serverLog.filter((l) => /error|fail|refus/i.test(l)).slice(0, 20), starts: bridge.started.map((s) => ({ role: s.source?.role ?? null, title: s.title ?? null })) };
writeFileSync(join(tmp, "editorial.json"), JSON.stringify(report, null, 2));
if (report.serverLog.length) console.log(`server log lines worth reading:\n  ${report.serverLog.join("\n  ")}`);
console.log(`${results.filter((r) => r.ok).length} of ${results.length} walks passed`);
if (keep) console.log(`kept ${tmp}`);
else removeQuietly(tmp);
process.exit(failed ? 1 : 0);
