// npm run verify:reading — the reading walk. It seeds the demo review on a temp home, starts the headless server with the
// fake T3, and opens the window in Chromium at 1707 by 920 CSS pixels in the dark theme. Each scenario in SCENARIOS runs
// on a page of its own, saves <out>/<slug>.png, and records its measures in <out>/reading.json: the blocks the page
// starts with, the characters a line of the item's first paragraph, the words and font sizes in view, and whether the
// page scrolls sideways. Last, J is pressed twenty times, timing each press to the next item's title on screen.
//
//   node scripts/verify/reading.mjs [--out <dir>] [--assert] [--only <slug,...>] [--app <checkout>]
//
// --out     where the screenshots and reading.json go. reading.json keeps every run, and the first is the baseline.
// --assert  a reading rule that does not hold fails its scenario. Without it the rules are reported and the run passes.
// --only    runs only these scenarios. `next-item` names the timing.
// --app     another checkout whose build and seed run in place of this one's, so this script can measure an older page.
//
// A scenario whose own check fails, such as a panel that never opens, fails the run either way.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { chromium } from "playwright";
import { git, removeQuietly, requireBuiltIn, root, runEnv, sleep, startHeadless, uiClient } from "../lib/harness.mjs";
import { afterTitle, linesOf, median, RULES, rulesOf, screenOf } from "../lib/reading.mjs";

const USAGE = "usage: node scripts/verify/reading.mjs [--out <dir>] [--assert] [--only <slug,...>] [--app <checkout>]";
const args = process.argv.slice(2);
const option = (flag) => {
  const at = args.indexOf(flag);
  return at === -1 ? null : (args[at + 1] ?? null);
};
const known = new Set(["--out", "--assert", "--only", "--app"]);
if (args.some((a, i) => a.startsWith("--") && !known.has(a)) || ["--out", "--only", "--app"].some((f) => args.includes(f) && option(f) === null)) {
  console.error(USAGE);
  process.exit(2);
}
const out = resolve(option("--out") ?? join(root, "test-results", "item-page", "reading"));
const assert = args.includes("--assert");
const only = option("--only")?.split(",") ?? null;
const app = resolve(option("--app") ?? root);
requireBuiltIn(app, "dist/server/headless.js", "dist/cli/main.js", "dist/renderer/index.html");

/** The user's window: 2560 by 1440 at 150%, less the window's frame. */
const WINDOW = { width: 1707, height: 920, scheme: "dark", scale: 1.5 };
/** The item with an open question, the plain item with a picture, and the item with no picture, in the demo seed. */
const QUESTION = "colour-tokens";
const PLAIN = "card-own-header";
const NO_PICTURE = "button-two-sizes";
const ITEM_RULES = RULES;
/** The light theme's canvas, as the design tokens of the checkout under test define it: the first `--canvas` of its design.css. */
function lightCanvas() {
  const hex = /--canvas:\s*#([0-9a-f]{6})/i.exec(readFileSync(join(app, "src", "renderer", "design.css"), "utf8"))?.[1];
  need(hex !== undefined, "design.css names no --canvas colour");
  return `rgb(${[0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
}

class Failed extends Error {}
const need = (ok, what) => {
  if (!ok) throw new Failed(what);
};

/** Polls `read` until `ok` holds of what it gives, since a read taken once right after an input races the window. */
async function until(read, ok, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const got = await read().catch(() => undefined);
    if (got !== undefined && ok(got)) return got;
    if (Date.now() > deadline) throw new Failed(`${what}: ${JSON.stringify(got)}`);
    await sleep(100);
  }
}

// ---- the scenarios ----

async function questionFirstScreen(w) {
  await w.openItem(QUESTION);
  return w.measure();
}

async function questionItem(w) {
  await w.openItem(QUESTION);
  const m = await w.measure();
  for (const id of ["title", "summary", "needs"]) need(Number.isFinite(m.blocks.find((b) => b.id === id)?.y), `the measures place no ${id} block`);
  return m;
}

async function plainItem(w) {
  await w.openItem(PLAIN);
  const m = await w.measure();
  need(m.firstParagraph !== null && m.firstParagraph.lines.length > 0, "the measures have no lines for the summary");
  return m;
}

async function noPictureItem(w) {
  await w.openItem(NO_PICTURE);
  const m = await w.measure();
  const top = afterTitle(m.blocks);
  const next = top[top.findIndex((b) => b.id === "summary") + 1];
  need(next !== undefined && top.some((b) => b.id === "summary"), "the measures name no block after the summary");
  return { ...m, afterSummary: next.id };
}

async function panelDiff(w) {
  await w.openItem(PLAIN);
  const files = w.page.locator('[data-item-page] [data-section="files"]');
  if ((await files.getAttribute("data-fold")) === "shut") await files.locator("[data-fold-toggle]").click();
  await files.locator("[data-diff-open]").first().click();
  await w.page.locator('[data-viewer="diff"] [data-diff-view]').waitFor();
  await w.settled();
  const m = await w.measure();
  need(m.viewer?.kind === "diff" && m.viewer.width > 0, "the panel is not on screen with a diff");
  need(m.column > 0, "the page column has no width");
  return m;
}

async function panelShot(w) {
  await w.openItem(QUESTION);
  await w.page.locator('[data-item-page] [data-section="shot"] [data-shot-open="0"]').first().click();
  const sides = () => w.page.locator("[data-viewer='shot'] [data-side]").evaluateAll((all) => all.map((el) => el.dataset.side));
  const first = await until(sides, (s) => s.length > 0, "the panel's screenshot");
  await w.page.keyboard.press("b");
  const flipped = await until(sides, (s) => s.length > 0 && s.join() !== first.join(), `the panel after B, which showed ${first.join(" and ")}`);
  await w.settled();
  return { ...(await w.measure()), sides: { first, flipped } };
}

async function comments(w) {
  await w.openItem(NO_PICTURE);
  await w.page.locator("body").press("c");
  await until(() => w.page.evaluate(() => document.activeElement?.closest("[data-comments-new]") != null), (ok) => ok, "the caret in the box for a comment on the whole item, after C");
  await w.page.keyboard.type("Every card should draw its header this way.");
  await w.page.keyboard.press("Control+Enter");
  const card = w.page.locator("[data-item-page] [data-comments-list] [data-chain-card]").first();
  await until(() => card.locator("[data-chain-state]").innerText(), (state) => state === "Open", "the chain's state under Comments");
  await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await w.settled();
  const m = await w.measure();
  need(m.comments.some((c) => c.state === "Open"), `the chains under Comments read ${JSON.stringify(m.comments)}`);
  return m;
}

async function overviewEnd(w) {
  await w.page.locator('[data-page-scroll] [data-overview] [data-section="progress"]').waitFor();
  await w.settled();
  const scroller = w.page.locator("[data-page-scroll]");
  const box = await scroller.boundingBox();
  await w.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const atEnd = () => scroller.evaluate((s) => s.scrollTop + s.clientHeight >= s.scrollHeight - 1);
  await until(
    async () => {
      if (!(await atEnd())) await w.page.mouse.wheel(0, 2000);
      return atEnd();
    },
    (ok) => ok,
    "the overview scrolled to its end",
  );
  await w.settled();
  const m = await w.measure();
  const last = m.blocks.filter((b) => b.inside === null).at(-1);
  need(last !== undefined, "the measures name no section of the overview");
  return { ...m, last: { id: last.id, heading: last.heading } };
}

async function light(w) {
  await w.openItem(QUESTION);
  const m = await w.measure();
  const canvas = lightCanvas();
  need(m.background === canvas, `the page's background is ${m.background}, not the light canvas ${canvas}`);
  return m;
}

async function narrow(w) {
  await w.openItem(QUESTION);
  return w.measure();
}

/**
 * The walk, in the order it runs. A row is a scenario: the screenshot's name, the reading rules it is held to, the window
 * it runs in when that differs from the user's, and the function that drives the page there and returns its measures.
 * The function throws when the scenario's own check fails.
 *
 * Every scenario shares one server, which keeps the open folds and the comments. So a scenario that opens a fold or
 * comments comes after every scenario that reads its item, and the timing runs before them all.
 */
const SCENARIOS = [
  { slug: "question-first-screen", rules: ITEM_RULES, run: questionFirstScreen },
  { slug: "question-item", rules: ITEM_RULES, run: questionItem },
  { slug: "plain-item", rules: ITEM_RULES, run: plainItem },
  { slug: "no-picture-item", rules: ITEM_RULES, run: noPictureItem },
  { slug: "light", rules: ITEM_RULES, scheme: "light", run: light },
  { slug: "narrow", rules: ITEM_RULES, width: 1280, run: narrow },
  { slug: "overview-end", rules: ["sideways"], run: overviewEnd },
  { slug: "panel-diff", rules: ["sideways"], run: panelDiff },
  { slug: "panel-shot", rules: ["sideways"], run: panelShot },
  { slug: "comments", rules: ["sideways"], run: comments },
];
const TIMING = "next-item";
const misnamed = SCENARIOS.flatMap((s) => s.rules.filter((rule) => !RULES.includes(rule)).map((rule) => `${s.slug} names the rule ${rule}`));
if (misnamed.length > 0) throw new Error(`${misnamed.join("; ")}. The rules are ${RULES.join(", ")}.`);
if (only !== null) {
  const unknown = only.filter((slug) => slug !== TIMING && !SCENARIOS.some((s) => s.slug === slug));
  if (unknown.length > 0) {
    console.error(`no scenario is named ${unknown.join(", ")}. The scenarios are ${[...SCENARIOS.map((s) => s.slug), TIMING].join(", ")}.`);
    process.exit(2);
  }
}

// ---- the page ----

/** The boxes `measure` adds up, as the page lays them out now. */
const collect = (page) =>
  page.evaluate(() => {
    const BLOCKS = "h1, [data-item-tags], [data-item-written], [data-section], [data-comments]";
    const scroller = document.querySelector("[data-page-scroll]");
    const root = scroller.querySelector("[data-item-page], [data-overview]") ?? scroller;
    const view = scroller.getBoundingClientRect();
    const range = document.createRange();

    const texts = [];
    const walker = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.data.trim();
      if (text === "" || node.parentElement.closest("[aria-hidden='true'], .sr-only") !== null) continue;
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      texts.push({ top: r.top, bottom: r.bottom, px: parseFloat(getComputedStyle(node.parentElement).fontSize), words: text.split(/\s+/).length });
    }

    const paragraph = root.querySelector("[data-item-summary]");
    let firstParagraph = null;
    if (paragraph !== null) {
      const chars = [];
      const inside = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      for (let node = inside.nextNode(); node !== null; node = inside.nextNode()) {
        for (let i = 0; i < node.data.length; i += 1) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const r = range.getClientRects()[0];
          if (r !== undefined && r.height > 0) chars.push({ ch: node.data[i], top: r.top, height: r.height });
        }
      }
      firstParagraph = { chars, px: parseFloat(getComputedStyle(paragraph).fontSize), widthPx: Math.round(paragraph.getBoundingClientRect().width) };
    }

    const name = (el) => (el.matches("h1") ? "title" : el.matches("[data-item-tags]") ? "tags" : el.matches("[data-item-written]") ? "written" : el.matches("[data-comments]") ? "comments" : el.dataset.section);
    const headingOf = (el) => {
      const own = el.matches("h1, [data-item-tags], [data-item-written]") ? el : (el.querySelector("[data-section-heading], [data-fold-toggle] [id]") ?? el.querySelector("h2, h3"));
      const text = (own?.innerText ?? el.getAttribute("aria-label") ?? "").replace(/\s+/g, " ").trim();
      return text.length > 60 ? `${text.slice(0, 59)}…` : text;
    };
    const blocks = [...root.querySelectorAll(BLOCKS)]
      .filter((el) => el.getBoundingClientRect().height > 0)
      .map((el) => {
        const holder = el.parentElement.closest(BLOCKS);
        return { id: name(el), heading: headingOf(el), y: Math.round(el.getBoundingClientRect().top - view.top + scroller.scrollTop), inside: holder === null || !root.contains(holder) ? null : name(holder) };
      });

    const viewer = document.querySelector("[data-viewer]");
    return {
      window: { width: innerWidth, height: innerHeight },
      view: { top: view.top, bottom: view.bottom, width: Math.round(view.width), height: Math.round(view.height), scrollTop: Math.round(scroller.scrollTop), scrollHeight: scroller.scrollHeight },
      column: Math.round(root.getBoundingClientRect().width),
      blocks,
      texts,
      firstParagraph,
      sideways: scroller.scrollWidth > scroller.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      viewer: viewer === null ? null : { kind: viewer.dataset.viewer, width: Math.round(viewer.getBoundingClientRect().width) },
      background: getComputedStyle(document.querySelector("[data-review-page]")).backgroundColor,
      comments: [...root.querySelectorAll("[data-comments-list] [data-chain-card]")].map((card) => ({ chain: Number(card.dataset.chainCard), state: card.querySelector("[data-chain-state]")?.textContent ?? null })),
    };
  });

/** What the page shows now, as reading.json records it. */
async function measure(page) {
  const { texts, firstParagraph, view, ...rest } = await collect(page);
  const screen = screenOf(texts, view);
  return {
    ...rest,
    view: { width: view.width, height: view.height, scrollTop: view.scrollTop, scrollHeight: view.scrollHeight },
    firstParagraph: firstParagraph === null ? null : { px: firstParagraph.px, widthPx: firstParagraph.widthPx, lines: linesOf(firstParagraph.chars).map((line) => line.length) },
    wordsInView: screen.words,
    sizes: screen.sizes,
  };
}

/** Waits for the fonts, the pictures and the layout to stop moving. */
async function settled(page) {
  await page.evaluate(() => document.fonts.ready);
  await until(() => page.evaluate(() => [...document.querySelectorAll("[data-page-scroll] img, [data-viewer] img")].every((img) => img.complete && img.naturalWidth > 0)), (ok) => ok, "the pictures on the page to load");
  let last = null;
  await until(
    async () => {
      const now = await page.evaluate(() => {
        const s = document.querySelector("[data-page-scroll]");
        return [s.scrollHeight, s.scrollTop, s.scrollWidth, document.querySelector("[data-viewer]")?.getBoundingClientRect().width ?? 0].join();
      });
      const still = now === last;
      last = now;
      return still;
    },
    (still) => still,
    "the page to stop moving",
  );
}

/** Opens an item from the sidebar, opening each group in turn until its row shows, as the user would. */
async function openItem(page, id) {
  const row = page.locator(`[data-sidebar-panel="review"] [data-item-row="${id}"]`);
  const shows = (timeout) => row.waitFor({ state: "visible", timeout }).then(() => true, () => false);
  if (!(await shows(500))) {
    for (const label of await page.locator("[data-chapter-label], [data-path-group-label]").all()) {
      if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
      if (await shows(1500)) break;
    }
  }
  await row.click();
  await page.locator(`[data-item-page="${id}"] h1`).waitFor();
  await settled(page);
}

// ---- the timing probe ----

/**
 * Presses J twenty times from item to item and answers how many milliseconds each took, from the key's event to the
 * frame after the one that drew the next item's title, so the time includes its paint. It is read in the page, which
 * keeps the driver's own latency out of it. After the last item the walk goes back to the overview and takes the
 * first item untimed.
 */
async function timeNext(page, itemCount) {
  const presses = 20;
  const overview = page.locator("button[data-overview]").first();
  const toFirst = async () => {
    await overview.click();
    await page.locator("[data-page-scroll] [data-overview]").waitFor();
    await page.keyboard.press("j");
    await page.locator("[data-item-page] h1").waitFor();
    await settled(page);
  };
  await toFirst();
  const samples = [];
  for (let at = 0; samples.length < presses; at += 1) {
    if (at === itemCount - 1) {
      await toFirst();
      at = 0;
    }
    await page.evaluate(() => {
      const from = document.querySelector("[data-item-page]").dataset.itemPage;
      window.__next = null;
      addEventListener(
        "keydown",
        (e) => {
          const look = () => {
            const shown = document.querySelector("[data-item-page]");
            const title = shown?.querySelector("h1");
            const r = title?.getBoundingClientRect();
            const drawn = shown != null && shown.dataset.itemPage !== from && title != null && title.textContent.trim() !== "" && r.bottom > 0 && r.top < innerHeight;
            if (drawn) requestAnimationFrame(() => (window.__next = { ms: performance.now() - e.timeStamp, to: shown.dataset.itemPage }));
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        },
        { capture: true, once: true },
      );
    });
    await page.keyboard.press("j");
    const next = await (await page.waitForFunction(() => window.__next, null, { timeout: 10_000 })).jsonValue();
    samples.push(Math.round(next.ms * 10) / 10);
    await settled(page);
  }
  return samples;
}

// ---- the run ----

const shown = (file) => relative(process.cwd(), file).replaceAll("\\", "/");
mkdirSync(out, { recursive: true });
const seeded = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(app, "scripts", "seed-demo.mjs"), "--no-open"], { cwd: app, encoding: "utf8" });
const seedLine = /^SEED (.+)$/m.exec(seeded.stdout ?? "");
if (seeded.status !== 0 || seedLine === null) {
  console.error(`the seed failed (exit ${seeded.status}):\n${seeded.stdout}${seeded.stderr}`);
  process.exit(1);
}
const seed = JSON.parse(seedLine[1]);
const server = await startHeadless(runEnv(seed.home, seed.state), app);
const browser = await chromium.launch();
const record = { at: new Date().toISOString(), commit: git(app, "rev-parse", "--short", "HEAD"), dirty: git(app, "status", "--porcelain", "--untracked-files=no") !== "", window: WINDOW, assert, scenarios: {}, nextItem: null };
const problems = [];

/** A page of its own for one scenario, opened on the review's overview. */
async function openWalk(row) {
  const context = await browser.newContext({ viewport: { width: row.width ?? WINDOW.width, height: WINDOW.height }, deviceScaleFactor: WINDOW.scale, colorScheme: row.scheme ?? WINDOW.scheme });
  const page = await context.newPage();
  const logged = [];
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && logged.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logged.push(`threw: ${String(e)}`));
  await page.goto(server.url);
  await page.locator(`[data-review-card="${seed.review}"] [data-card-open]`).click({ timeout: 30_000 });
  await page.locator("[data-page-scroll] [data-overview]").waitFor();
  return { context, page, logged, walk: { page, openItem: (id) => openItem(page, id), measure: () => measure(page), settled: () => settled(page) } };
}

try {
  if (only === null || only.includes(TIMING)) {
    let opened = null;
    try {
      opened = await openWalk({});
      const { items } = await uiClient(server).view(seed.review);
      const samples = await timeNext(opened.page, items.length);
      record.nextItem = { samples, median: median(samples) };
      console.log(`median next-item ${Math.round(record.nextItem.median)} ms`);
    } catch (e) {
      problems.push(`${TIMING}: ${e.stack ?? e}`);
      console.log(`FAIL  ${TIMING} ${e.message ?? e}`);
    } finally {
      await opened?.context.close();
    }
  }

  for (const row of SCENARIOS.filter((s) => only === null || only.includes(s.slug))) {
    const file = join(out, `${row.slug}.png`);
    let opened = null;
    try {
      opened = await openWalk(row);
      const measures = await row.run(opened.walk);
      await opened.page.screenshot({ path: file });
      const threw = opened.logged.filter((line) => !line.startsWith("warning"));
      need(threw.length === 0, `the window logged ${[...new Set(threw)].join(" | ")}`);
      const rules = rulesOf(measures, row.rules);
      const broken = rules.filter((r) => !r.holds);
      record.scenarios[row.slug] = { file: `${row.slug}.png`, rules, measures, logged: opened.logged };
      if (assert && broken.length > 0) problems.push(`${row.slug}: ${broken.map((r) => r.says).join("; ")}`);
      console.log(`${assert && broken.length > 0 ? "FAIL" : "ok  "}  ${row.slug.padEnd(22)} ${rules.length - broken.length} of ${rules.length} reading rules hold, ${measures.wordsInView} words in view  saved ${shown(file)}`);
    } catch (e) {
      await opened?.page.screenshot({ path: file }).catch(() => {});
      record.scenarios[row.slug] = { file: `${row.slug}.png`, failed: String(e.message ?? e), logged: opened?.logged ?? [] };
      problems.push(`${row.slug}: ${e instanceof Failed ? e.message : (e.stack ?? e)}`);
      console.log(`FAIL  ${row.slug.padEnd(22)} ${e.message ?? e}  saved ${shown(file)}`);
    } finally {
      const warned = (opened?.logged ?? []).filter((line) => line.startsWith("warning"));
      if (warned.length > 0) console.log(`      the window logged: ${[...new Set(warned)].join(" | ")}`);
      await opened?.context.close();
    }
  }
} finally {
  await browser.close();
  await server.stop();
  removeQuietly(seed.home);
  removeQuietly(dirname(seed.repo));
}

const jsonPath = join(out, "reading.json");
const runs = existsSync(jsonPath) ? JSON.parse(readFileSync(jsonPath, "utf8")).runs : [];
const [first, previous] = [runs[0], runs.at(-1)];
runs.push(record);
writeFileSync(jsonPath, `${JSON.stringify({ runs }, null, 1)}\n`);

const broken = Object.entries(record.scenarios).flatMap(([slug, s]) => (s.rules ?? []).filter((r) => !r.holds).map((r) => `  ${slug.padEnd(22)} ${r.rule}: ${r.says}`));
if (broken.length > 0) console.log(`reading rules that do not hold:\n${broken.join("\n")}`);

// The same commit walked twice must read the same, or the walk is too unsteady to compare commits with. A tree with
// uncommitted changes is not its commit, so it is compared with nothing.
if (previous !== undefined && previous.commit === record.commit && !record.dirty && previous.dirty !== true) {
  const differ = Object.entries(record.scenarios).flatMap(([slug, now]) => {
    const then = previous.scenarios[slug];
    if (then?.measures === undefined || now.measures === undefined) return [];
    const blocks = (s) => s.measures.blocks.map((b) => b.id).join(", ");
    return [
      ...(blocks(then) === blocks(now) ? [] : [`  ${slug}: blocks ${blocks(then)} → ${blocks(now)}`]),
      ...(then.measures.wordsInView === now.measures.wordsInView ? [] : [`  ${slug}: words in view ${then.measures.wordsInView} → ${now.measures.wordsInView}`]),
    ];
  });
  if (differ.length === 0) console.log(`same blocks and words in view as the last run at ${previous.commit}, in every scenario both ran`);
  else {
    console.log(`differs from the last run at ${previous.commit}:\n${differ.join("\n")}`);
    if (assert) problems.push(`the walk read differently from the last run at ${previous.commit}`);
  }
}
if (first?.nextItem != null && record.nextItem !== null) {
  const change = Math.round(((record.nextItem.median - first.nextItem.median) / first.nextItem.median) * 100);
  console.log(`next-item against the first run in ${shown(jsonPath)}: ${Math.round(first.nextItem.median)} ms at ${first.commit}, now ${Math.round(record.nextItem.median)} ms (${change >= 0 ? "+" : ""}${change}%)`);
}
console.log(`measures in ${shown(jsonPath)}`);

if (problems.length > 0) {
  console.error(`FAILED:\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`VERIFIED${assert ? "" : ", with the reading rules reported and not asserted"}`);
