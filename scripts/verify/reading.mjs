// npm run verify:reading runs the reading walk, the eighth check. It seeds the demo review on a temp home, starts the
// headless server with the fake T3, and opens the window in Chromium at 1707 by 920 CSS pixels in the dark theme. First,
// J is pressed twenty times, timing each press to the next item's title on screen. Then each scenario in SCENARIOS runs
// on a page of its own, saves <out>/<slug>.png, and records its measures in <out>/reading.json: the blocks the page
// starts with, the characters a line of the item's what and why, the words and font sizes in view, and whether the page
// scrolls sideways. A reading rule that does not hold fails its scenario.
//
//   node scripts/verify/reading.mjs [--out <dir>] [--report] [--only <slug,...>] [--app <checkout>]
//
// --out     where the screenshots and reading.json go. reading.json keeps every run, and the first is the baseline.
// --report  the reading rules are reported and the run passes, for measuring a page built before them.
// --only    runs only these scenarios. `next-item` names the timing.
// --app     another checkout whose build and seed run in place of this one's, so this script can measure an older page.
//
// A scenario whose own check fails, such as a panel that never opens, fails the run either way.
import { buildLegacy } from "../lib/legacyBuild.mjs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { chromium } from "playwright";
import { fakeT3 } from "../../test/fake-t3/control.mjs";
import { cli, cliJson, git, removeQuietly, requireBuiltIn, root, runEnv, selectIn, sleep, startHeadless, tempDir, uiClient } from "../lib/harness.mjs";
import { afterTitle, linesOf, median, RULES, rulesOf, screenOf } from "../lib/reading.mjs";

const USAGE = "usage: node scripts/verify/reading.mjs [--out <dir>] [--report] [--only <slug,...>] [--app <checkout>]";
const args = process.argv.slice(2);
const option = (flag) => {
  const at = args.indexOf(flag);
  return at === -1 ? null : (args[at + 1] ?? null);
};
const known = new Set(["--out", "--report", "--only", "--app"]);
if (args.some((a) => a.startsWith("--") && !known.has(a)) || ["--out", "--only", "--app"].some((f) => args.includes(f) && option(f) === null)) {
  console.error(USAGE);
  process.exit(2);
}
const out = resolve(option("--out") ?? join(root, "test-results", "item-page", "reading"));
const assert = !args.includes("--report");
const only = option("--only")?.split(",") ?? null;
const app = resolve(option("--app") ?? root);
requireBuiltIn(app, "dist/server/headless.js", "dist/cli/main.js", "dist/renderer/index.html");
if (app === root) await buildLegacy();

/** The user's window: 2560 by 1440 at 150%, less the window's frame. */
const WINDOW = { width: 1707, height: 920, scheme: "dark", scale: 1.5 };
/**
 * Items of the demo seed: one with an open question, steps and three sections its agent added, a plain one with a
 * picture and no added section, one with no picture whose lead is a test, one with nothing to show, one written before
 * items had a why, and one with a cost, no question and a Table, Points and Note of its own.
 */
const QUESTION = "colour-tokens";
const PLAIN = "card-own-header";
const NO_PICTURE = "button-two-sizes";
const NO_EVIDENCE = "dashboard-loading-and-failure";
const OLD_ITEM = "toast-becomes-notice";
const COSTLY = "errors-say-what-failed";
const ITEM_RULES = ["lead", "line", "sizes", "sideways"];
/** The most words the question item's first screen may hold. The audit measured 250 on the page before. */
const MAX_WORDS = 250;
/** How far below the scroller's top the outline puts a section it scrolls to, as ItemPage's OUTLINE_LINE. */
const OUTLINE_LINE = 16;

/** The item page uses the card surface. The overview uses the canvas. */
function lightPage(overview = false) {
  const hex = (overview ? /--canvas:\s*#([0-9a-f]{6})/i : /--card:\s*#([0-9a-f]{6})/i).exec(readFileSync(join(app, "src", "renderer", "design.css"), "utf8"))?.[1];
  need(hex !== undefined, "design.css is missing the expected light background");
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

/** A module of the core, `src/core/<name>.ts`, bundled from this checkout, so the walk checks the page by the core's own rules. */
async function bundled(name) {
  const dir = join(root, "dist", "reading");
  await build({ entryPoints: [join(root, "src", "core", `${name}.ts`)], outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, format: "esm", platform: "node", target: "node22", logLevel: "error" });
  return import(`${pathToFileURL(join(dir, `${name}.mjs`)).href}?${Date.now()}`);
}

// ---- the scenarios ----

/** Opens an item as the user would, and answers what the server holds of it. */
async function openAndRead(w, id) {
  await w.openItem(id);
  return w.ui.item(w.review, id);
}

/** The question item's first screen: the `lead` rule holds it to the what, the why and Evidence, and it holds few words. */
async function questionFirstScreen(w) {
  await w.openItem(QUESTION);
  const m = await w.measure();
  need(m.wordsInView < MAX_WORDS, `the first screen holds ${m.wordsInView} words, against fewer than ${MAX_WORDS}`);
  return m;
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
  need(m.firstParagraph.px === 17, `the what is ${m.firstParagraph.px} px, not 17`);
  return m;
}

/** Each file row of Evidence: its path, whether it is open, what it holds open, and whether it has Full diff. */
const fileRows = (page) =>
  page.locator("[data-item-page] [data-file]").evaluateAll((all) =>
    all.map((li) => ({ path: li.dataset.file, open: li.dataset.fileRow === "open", excerpts: li.querySelectorAll("[data-excerpt]").length, tests: li.querySelectorAll("[data-test]").length, diff: li.querySelector("[data-diff-open]") !== null })),
  );

async function noPictureItem(w) {
  await w.openItem(NO_PICTURE);
  const m = await w.measure();
  const top = afterTitle(m.blocks);
  const next = top[top.findIndex((b) => b.id === "summary") + 1];
  need(next !== undefined && top.some((b) => b.id === "summary"), "the measures name no block after the summary");
  const rows = await fileRows(w.page);
  const coverage = w.page.locator("[data-item-page] [data-reading-coverage]");
  const { content } = await w.ui.item(w.review, NO_PICTURE);
  need(rows.length === content.files.length && rows.every(row => !row.open && !row.tests), "unexpected file rows for a test-led item");
  need(await coverage.isVisible() && !(await coverage.evaluate(el => el.open)), "Tests and coverage should start collapsed");
  need(await coverage.locator("[data-test]").count() === content.tests.length, "missing test citations in Tests and coverage");
  const pictures = await w.page.locator("[data-item-page] [data-shot]").count();
  need(pictures === 0, `the page draws ${pictures} picture blocks`);
  return { ...m, afterSummary: next.id, rows };
}

async function noEvidence(w) {
  await w.openItem(NO_EVIDENCE);
  const m = await w.measure();
  const { content } = await w.ui.item(w.review, NO_EVIDENCE);
  const said = (await w.page.locator('[data-item-page] [data-section="evidence"] [data-no-evidence]').innerText()).trim();
  need(said === content.noEvidence, `Evidence says "${said}", not the item's noEvidence`);
  // The item says once that nothing shows it: its word on why it has no picture is not said again under Pictures.
  const again = await w.page.locator('[data-item-page] [data-evidence="pictures"], [data-item-page] [data-no-shots]').count();
  need(again === 0, `Evidence draws ${again} Pictures parts or reasons for no picture under the noEvidence sentence`);
  const rows = await fileRows(w.page);
  need(rows.map((row) => row.path).join() === content.files.join() && rows.every((row) => row.diff), `the file rows read ${JSON.stringify(rows)}, against one with Full diff for each of ${content.files.join(", ")}`);
  return { ...m, rows };
}

async function oldItem(w) {
  await w.openItem(OLD_ITEM);
  const m = await w.measure();
  need(await w.page.locator('[data-item-page] [data-section="why"]').count() === 0, "An item without a rationale should lead directly to evidence");
  need(afterTitle(m.blocks).slice(0, 2).map((b) => b.id).join() === "summary,evidence", "Expected summary followed by evidence");
  return m;
}

/** Waits until the control is wholly inside the page scroller's view, and answers how far it sits from the view's top. */
const keptInView = (control, what) =>
  until(
    () =>
      control.evaluate((el) => {
        const [view, box] = [document.querySelector("[data-page-scroll]").getBoundingClientRect(), el.getBoundingClientRect()];
        return { top: Math.round(box.top - view.top), inside: box.top >= view.top - 0.5 && box.bottom <= view.bottom + 0.5 };
      }),
    (r) => r.inside,
    `${what} in the scroller's view`,
    3000,
  );

async function panel(w) {
  await w.openItem(PLAIN);
  const row = w.page.locator("[data-item-page] [data-file]").first();
  const path = await row.getAttribute("data-file");
  const button = row.locator("[data-diff-open]");
  await button.click();
  await w.page.locator('[data-viewer="diff"] [data-diff-view]').waitFor();
  await w.settled();
  const opened = await keptInView(button, "Full diff after the panel opened");
  const shown = await w.page.locator('[data-viewer="diff"] [data-dive-file]').getAttribute("data-dive-file");
  need(shown === path, `the panel shows the diff of ${shown}, not ${path}`);
  const outline = await w.page.locator("[data-item-page] [data-outline]").isVisible();
  need(!outline, "the outline shows beside a page the panel narrowed");
  const m = await w.measure();
  need(m.viewer?.kind === "diff" && m.viewer.width > 0, "the panel is not on screen with a diff");
  need(m.column > 0, "the page column has no width");
  await w.shot();
  await w.page.keyboard.press("Escape");
  await until(() => w.page.locator("[data-viewer]").count(), (n) => n === 0, "the panel after Esc");
  await w.settled();
  const closed = await keptInView(button, "Full diff after Esc closed the panel");
  return { ...m, path, outline, kept: { opened: opened.top, closed: closed.top } };
}

async function panelShot(w) {
  await w.openItem(QUESTION);
  const picture = w.page.locator('[data-item-page] [data-section="shot"] [data-shot-open="0"]').first();
  await picture.click();
  const sides = () => w.page.locator("[data-viewer='shot'] [data-side]").evaluateAll((all) => all.map((el) => el.dataset.side));
  const first = await until(sides, (s) => s.length > 0, "the panel's screenshot");
  await w.settled();
  const opened = await keptInView(picture, "the picture after the panel opened");
  // The two sides of the pair stay side by side in the narrowed column.
  const pair = await w.page.locator('[data-item-page] [data-shot="0"] [data-side]').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().top)));
  need(pair.length === 2 && pair[0] === pair[1], `the pair's sides start at ${pair.join(" and ")} px, not level`);
  await w.page.keyboard.press("b");
  const flipped = await until(sides, (s) => s.length > 0 && s.join() !== first.join(), `the panel after B, which showed ${first.join(" and ")}`);
  await w.settled();
  const m = await w.measure();
  await w.shot();
  await w.page.keyboard.press("Escape");
  await until(() => w.page.locator("[data-viewer]").count(), (n) => n === 0, "the panel after Esc");
  await w.settled();
  const closed = await keptInView(picture, "the picture after Esc closed the panel");
  return { ...m, sides: { first, flipped }, kept: { opened: opened.top, closed: closed.top } };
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

/** Scrolls the overview to its end, with the wheel as the user would. */
async function toOverviewEnd(w) {
  await w.page.locator('[data-page-scroll] [data-overview] [data-section="progress"], [data-page-scroll] [data-overview] [data-review-empty]').first().waitFor();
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
}

/** The overview's last section, by what the measures name it. */
function lastSection(m) {
  const last = m.blocks.filter((b) => b.inside === null).at(-1);
  need(last !== undefined, "the measures name no section of the overview");
  return { id: last.id, heading: last.heading };
}

/** The overview's end, which is the PR description, with the seed's title and its body drawn from Markdown. */
async function overviewEnd(w) {
  await toOverviewEnd(w);
  const m = await w.measure();
  const last = lastSection(m);
  need(last.id === "pr" && last.heading === "PR description", `the overview's last section is ${JSON.stringify(last)}, not the PR description`);
  const { pr } = await w.ui.view(w.review);
  const section = prSection(w.page);
  need((await section.locator("[data-pr-title]").innerText()) === pr.title, `the section's title reads ${await section.locator("[data-pr-title]").innerText()}, not the seed's ${pr.title}`);
  const drawn = await section.locator("[data-markdown]").evaluate((el) => ({ text: el.innerText, items: el.querySelectorAll("li").length, code: [...el.querySelectorAll("code")].map((c) => c.textContent) }));
  const said = pr.body.split("\n").map((line) => line.replace(/^- /, "").replaceAll("`", "")).filter((line) => line !== "");
  need(said.every((line) => drawn.text.includes(line)), `the section's body reads ${JSON.stringify(drawn.text)}, which lacks a line of the seed's body`);
  need(drawn.items === 3 && JSON.stringify(drawn.code) === JSON.stringify(["get()", "npm test"]), `the body draws ${drawn.items} list items and the code ${JSON.stringify(drawn.code)}`);
  return { ...m, last };
}

async function light(w) {
  await w.openItem(QUESTION);
  const m = await w.measure();
  const canvas = lightPage();
  need(m.background === canvas, `the page's background is ${m.background}, not the light canvas ${canvas}`);
  return m;
}

async function narrow(w) {
  await w.openItem(QUESTION);
  return w.measure();
}

/** Selects words in one place on an item's page, presses C, types and confirms, and answers the new chain. */
async function commentOn(w, item, scope, words, text) {
  const before = (await w.ui.item(w.review, item)).chains.map((chain) => chain.n);
  await selectIn(w.page, scope, words);
  await w.page.keyboard.press("c");
  const box = w.page.locator("[data-chain-box]");
  await box.waitFor({ timeout: 5000 });
  await w.page.keyboard.type(text);
  await w.page.keyboard.press("Control+Enter");
  await box.waitFor({ state: "detached", timeout: 10_000 });
  const chains = await until(() => w.ui.item(w.review, item).then((view) => view.chains), (all) => all.some((chain) => !before.includes(chain.n)), "the new chain on the server");
  return chains.find((chain) => !before.includes(chain.n));
}

async function commentOnWhy(w) {
  const { content } = await openAndRead(w, PLAIN);
  const words = content.why.split(". ")[1].replace(/\.$/, "");
  const chain = await commentOn(w, PLAIN, "[data-item-why]", words, "Say which review settled this.");
  need(chain.anchor.kind === "section" && chain.anchor.section === "why", `the chain is stored about ${JSON.stringify(chain.anchor)}`);
  await w.page.locator(`[data-chain-margin] [data-margin-chain="${chain.n}"]`).waitFor({ timeout: 5000 });
  await w.settled();
  const level = await until(() => cardFromQuote(w, chain.n, "[data-item-why]", words), (px) => px === 0, "how far the card in the margin sits from its quote's first line");
  return { ...(await w.measure()), chain: { n: chain.n, section: chain.anchor.section, level } };
}

async function commentInRow(w) {
  const { content } = await openAndRead(w, NO_PICTURE);
  const x = content.excerpts[0];
  const row = w.page.locator(`[data-item-page] [data-file="${x.file}"]`);
  need((await row.getAttribute("data-file-row")) === "shut", `the row of ${x.file} starts open`);
  await row.locator("[data-file-toggle]").click();
  await row.locator("[data-excerpt]").waitFor();
  const words = x.caption.replace(/\.$/, "");
  const chain = await commentOn(w, NO_PICTURE, `[data-file="${x.file}"] [data-excerpt]`, words, "Say what a caller that passed a height gets now.");
  need(chain.anchor.kind === "section" && chain.anchor.section === "excerpts", `the chain is stored about ${JSON.stringify(chain.anchor)}`);
  const card = w.page.locator(`[data-chain-margin] [data-margin-chain="${chain.n}"]`);
  await card.waitFor({ timeout: 5000 });
  await w.settled();
  // The quote is measured at its words' first line, as the margin places a card, and not at the caption's box, whose
  // line height puts its top above the words.
  const read = async () => ({
    quote: await cardFromQuote(w, chain.n, `[data-file="${x.file}"] [data-excerpt]`, words),
    ...(await w.page.evaluate((n) => {
      const top = (el) => Math.round(el.getBoundingClientRect().top);
      const card = document.querySelector(`[data-margin-chain="${n}"]`);
      return {
        files: top(card) - top(document.querySelector("[data-item-page] [data-section-holds]")),
        frame: top(card) - top(document.querySelector("[data-item-page]")),
        at: document.querySelector(`[data-chain-marker="${n}"]`)?.dataset.markerAt ?? null,
      };
    }, chain.n)),
  });
  const open = await until(read, (r) => r.quote === 0 && r.frame >= 0, "the card level with its quote in the open row");
  await w.shot();
  await row.locator("[data-file-toggle]").click();
  await until(() => row.getAttribute("data-file-row"), (state) => state === "shut", "the row shut");
  await w.settled();
  const shut = await until(read, (r) => r.files === 0 && r.frame >= 0 && r.quote === null, "the card at the top of the files with the row shut");
  return { ...(await w.measure()), chain: { n: chain.n, open, shut } };
}

async function diveInSteps(w) {
  const { content } = await openAndRead(w, QUESTION);
  const words = content.steps.do.at(-1).replace(/\.$/, "");
  const started = w.t3.started().length;
  await selectIn(w.page, '[data-section="steps"]', words);
  await w.page.keyboard.press("d");
  const dive = await until(() => w.ui.item(w.review, QUESTION).then((item) => item.dives.find((d) => d.section === "steps" && d.quote === words)), (d) => d !== undefined, "the dive on the server");
  const row = w.page.locator(`[data-item-page] [data-section="steps"] [data-dive-row="${dive.n}"]`);
  await row.waitFor({ timeout: 10_000 });
  const thread = await until(async () => w.t3.started().slice(started).at(-1)?.thread, (t) => t !== undefined, "the dive's thread in T3");
  const told = cliJson({ ...w.env, T3CODE_THREAD_ID: thread }, ["context", w.review], { app });
  const said = told.result.data?.dive;
  need(told.code === 0 && said?.section === "steps" && said.sectionHeading === "See it yourself", `review context for the dive says ${JSON.stringify(said ?? told.result)}`);
  await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await w.settled();
  return { ...(await w.measure()), dive: { n: dive.n, section: said.section, heading: said.sectionHeading } };
}

async function oldAnchors(w) {
  const { content } = await w.ui.item(w.review, COSTLY);
  need(content.open.length === 0, `${COSTLY} has questions, so Needs you is still on its page`);
  const { chain: risk } = await w.ui.startChain(w.review, { about: { kind: "section", item: COSTLY, section: "risk", quote: content.cons[0] }, text: "Name 403 and 429 too." });
  const { chain: gone } = await w.ui.startChain(w.review, { about: { kind: "section", item: COSTLY, section: "needs", quote: "Should 403 have its own words?" }, text: "This was asked before." });
  await w.openItem(COSTLY);
  for (const n of [risk, gone]) await w.page.locator(`[data-chain-margin] [data-margin-chain="${n}"]`).waitFor({ timeout: 5000 });
  // The rows under the costs open, so the card by the costs ends above Comments and the gone card has the top of Comments
  // to itself. The scenarios after this one read no fold of this item.
  for (const id of ["weigh", "ruling"]) {
    const row = w.page.locator(`[data-item-page] [data-section="${id}"]`);
    if ((await row.getAttribute("data-fold")) !== "open") await row.locator("[data-fold-toggle]").click();
  }
  await w.settled();
  const read = () =>
    w.page.evaluate(
      ([risk, gone]) => {
        const top = (el) => Math.round(el.getBoundingClientRect().top);
        const card = (n) => document.querySelector(`[data-margin-chain="${n}"]`);
        return {
          risk: top(card(risk)) - top(document.querySelector('[data-item-page] [data-section="risk"]')),
          gone: top(card(gone)) - top(document.querySelector("[data-item-page] [data-comments]")),
          room: top(document.querySelector("[data-item-page] [data-comments]")) - Math.round(card(risk).getBoundingClientRect().bottom),
          line: card(gone).querySelector("[data-chain-gone]")?.textContent.trim() ?? null,
          riskGone: card(risk).querySelector("[data-chain-gone]") !== null,
        };
      },
      [risk, gone],
    );
  const at = await until(read, (r) => r.risk === 0 && r.gone === 0 && r.line === "The section this was about is no longer on the page." && !r.riskGone, "the chain by the costs row and the chain whose section is gone");
  await w.page.locator(`[data-margin-chain="${gone}"]`).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await w.settled();
  return { ...(await w.measure()), anchors: at };
}

// ---- the sections an agent adds ----

/** The item whose added sections, History and Diagram, draw its own fields. */
const FROM_FIELDS = "retry-with-backoff";
const TAG = "Added by the agent";
/** The section an added section is on the page, as the core names it: the field it draws, or `page:` and its key. */
const { sectionIdOf } = await bundled("addedSections");

/** The page's own blocks in order, each with its section, its added type, its tags and its heading. Folds are not blocks. */
const blocksOf = (page) =>
  page.locator("[data-item-page] [data-section]").evaluateAll((all) =>
    all
      .filter((el) => el.parentElement.closest("[data-section]") === null && el.closest("[data-on-file]") === null)
      .map((el) => ({
        id: el.dataset.section,
        added: el.dataset.added ?? null,
        tags: [...el.querySelectorAll("[data-added-tag]")].map((t) => t.textContent.trim()),
        heading: el.querySelector("[data-section-heading]")?.textContent.trim() ?? null,
      })),
  );

/**
 * Presses the outline's entry for `label`, waits until the section it names is at the scroller's outline line, and
 * answers how far below the scroller's top it is and whether the scroller is at its end.
 */
async function scrollByOutline(w, label, target) {
  await w.page.locator("[data-item-outline]").click();
  await w.page.locator("[data-item-page] [data-outline] [data-outline-to]", { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }).click();
  const at = await until(
    () =>
      w.page.evaluate((target) => {
        const s = document.querySelector("[data-page-scroll]");
        const end = s.scrollTop + s.clientHeight >= s.scrollHeight - 1;
        return { px: Math.round(document.querySelector(`[data-item-page] ${target}`).getBoundingClientRect().top - s.getBoundingClientRect().top), end };
      }, target),
    (r) => Math.abs(r.px - OUTLINE_LINE) <= 1 || (r.end && r.px >= 0),
    `${label} at the top of the scroller after the outline's press`,
  );
  await w.settled();
  return at;
}

/** Each added section's rows of Also on file, by id, with their headings and previews. */
const onFileRows = (page) =>
  page.locator("[data-item-page] [data-on-file] [data-fold]").evaluateAll((all) =>
    all.map((el) => ({ id: el.dataset.section, heading: el.querySelector("[data-fold-toggle] span")?.textContent.trim() ?? null, preview: el.querySelector("[data-fold-preview]")?.textContent.trim() ?? null, open: el.dataset.fold === "open" })),
  );

/** The question item: its three added sections follow Needs you in the agent's order, each with the tag, and the outline names them. */
async function questionSections(w) {
  const { content } = await openAndRead(w, QUESTION);
  const want = content.sections.map(sectionIdOf);
  need(want.length === 3, `${QUESTION} adds ${want.length} sections, not 3`);
  const blocks = await blocksOf(w.page);
  const ids = blocks.map((b) => b.id);
  const after = ids.slice(ids.indexOf("needs") + 1, ids.indexOf("needs") + 1 + want.length);
  need(ids.includes("needs") && after.join() === want.join(), `after Needs you come ${after.join(", ")}, not ${want.join(", ")}`);
  const added = blocks.filter((b) => b.added !== null);
  need(added.length === 3 && added.every((b) => b.tags.length === 1 && b.tags[0] === TAG), `the added blocks read ${JSON.stringify(added)}`);
  need(blocks.filter((b) => b.added === null).every((b) => b.tags.length === 0), "a block the agent did not add carries the tag");
  const outline = await w.page.locator("[data-item-page] [data-outline] [data-outline-to]").allInnerTexts();
  const named = outline.slice(outline.indexOf("Needs you") + 1, outline.indexOf("Needs you") + 4);
  const headings = added.map((b) => b.heading);
  need(named.join() === headings.join(), `the outline names ${named.join(", ")} after Needs you, not ${headings.join(", ")}`);
  // The two sides stand side by side while the outline shows.
  const sides = await w.page.locator('[data-item-page] [data-added="BeforeAfter"] [data-side-of]').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().top)));
  need(sides.length === 2 && sides[0] === sides[1], `the BeforeAfter sides start at ${sides.join(" and ")} px, not level`);
  await scrollByOutline(w, headings[0], `[data-section="${want[0]}"]`);
  return { ...(await w.measure()), added: headings, outline };
}

/** The costs a Costs section names are drawn there, the rest under Other costs, and no cost is on the page twice. */
async function costs(w) {
  const { content } = await openAndRead(w, QUESTION);
  const named = content.sections.find((s) => s.type === "Costs")?.cons;
  need(Array.isArray(named) && named.length === 2 && content.cons.length === 3, `${QUESTION} names ${JSON.stringify(named)} of ${content.cons.length} costs, not 2 of 3`);
  const shown = await w.page.locator('[data-item-page] [data-added="Costs"] li').allInnerTexts();
  need(shown.join("|") === named.map((i) => content.cons[i]).join("|"), `the Costs section lists ${JSON.stringify(shown)}`);
  const row = w.page.locator('[data-item-page] [data-on-file] [data-fold][data-section="risk"]');
  const rows = await onFileRows(w.page);
  const other = rows.find((r) => r.id === "risk");
  need(other?.heading === "Other costs" && other.preview === "1 cost", `Also on file's row of costs reads ${JSON.stringify(other)}`);
  if ((await row.getAttribute("data-fold")) !== "open") await row.locator("[data-fold-toggle]").click();
  await until(() => row.locator("li").allInnerTexts(), (items) => items.length > 0, "the costs under Other costs");
  const rest = await row.locator("li").allInnerTexts();
  const left = content.cons.filter((_, i) => !named.includes(i));
  need(rest.join("|") === left.join("|"), `Other costs lists ${JSON.stringify(rest)}, not ${JSON.stringify(left)}`);
  const text = await w.page.locator("[data-item-page]").innerText();
  const twice = content.cons.filter((cost) => text.split(cost).length !== 2);
  need(twice.length === 0, `the page does not draw each cost once: ${JSON.stringify(twice)}`);
  await w.page.locator('[data-item-page] [data-added="Costs"]').evaluate((el) => el.scrollIntoView({ block: "start" }));
  await w.settled();
  const m = await w.measure();
  await w.shot();
  // The fold goes back as it was, since the server keeps it open for every scenario after this one.
  await row.locator("[data-fold-toggle]").click();
  await until(() => row.getAttribute("data-fold"), (state) => state === "shut", "Other costs shut again");
  return { ...m, shown, rest };
}

/** Table, Points and Note draw the agent's own words, and a code span in them is a chip. */
async function ownWords(w) {
  const { content } = await openAndRead(w, COSTLY);
  const [table, points, note] = ["Table", "Points", "Note"].map((type) => content.sections.find((s) => s.type === type));
  need(table !== undefined && points !== undefined && note !== undefined, `${COSTLY} has no Table, Points and Note`);
  const drawn = await w.page.locator('[data-item-page] [data-added="Table"] table').evaluate((t) => ({
    columns: [...t.querySelectorAll("thead th")].map((th) => th.textContent.trim()),
    rows: [...t.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent.trim())),
  }));
  need(JSON.stringify(drawn) === JSON.stringify({ columns: table.columns, rows: table.rows }), `the Table draws ${JSON.stringify(drawn)}`);
  const listed = await w.page.locator('[data-item-page] [data-added="Points"] li').allInnerTexts();
  need(listed.join("|") === points.points.join("|"), `Points lists ${JSON.stringify(listed)}`);
  const said = await w.page.locator('[data-item-page] [data-added="Note"] p').first().evaluate((p) => ({ text: p.textContent.trim(), chips: [...p.querySelectorAll('code[data-slot="code"]')].map((c) => c.textContent) }));
  const spans = [...note.text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  need(spans.length > 0 && JSON.stringify(said.chips) === JSON.stringify(spans) && said.text === note.text.replaceAll("`", ""), `the Note draws ${JSON.stringify(said)}`);
  await scrollByOutline(w, table.title, `[data-section="${sectionIdOf(table)}"]`);
  return { ...(await w.measure()), table: drawn, points: listed, note: said };
}

/** History and Diagram draw their fields, and Also on file has no row for either. */
async function fromFields(w) {
  const { content, history: earlier } = await openAndRead(w, FROM_FIELDS);
  const [history, versions] = (await w.page.locator('[data-item-page] [data-added="History"] p').allInnerTexts()).map((text) => text.trim());
  need(history === content.history, `the History section says "${history}"`);
  need(earlier.length === 1 && versions === "1 earlier version", `the History section counts "${versions}" of ${earlier.length} earlier versions`);
  const diagram = await w.page.locator('[data-item-page] [data-added="Diagram"]').evaluate((el) => ({ caption: el.querySelector("p")?.textContent.trim() ?? null, sides: el.querySelectorAll("pre, [data-diagram]").length }));
  need(diagram.caption === content.arch.caption && diagram.sides === [content.arch.before, content.arch.after].filter((s) => s !== null).length, `the Diagram section reads ${JSON.stringify(diagram)}`);
  const rows = await onFileRows(w.page);
  need(rows.length > 0, "Also on file has no rows, so it cannot show that History and Diagram left it");
  need(!rows.some((r) => r.id === "history" || r.id === "arch"), `Also on file still has rows ${rows.map((r) => r.id).join(", ")}`);
  await scrollByOutline(w, "How it got here", '[data-section="history"]');
  return { ...(await w.measure()), rows, versions };
}

/** An item with no added section draws no tag, and Also on file keeps a row for each field the item fills. */
async function noSections(w) {
  const { content, history } = await openAndRead(w, PLAIN);
  need(content.sections.length === 0, `${PLAIN} has ${content.sections.length} added sections`);
  const tags = await w.page.locator("[data-item-page] [data-added-tag], [data-item-page] [data-added]").count();
  need(tags === 0, `the page draws ${tags} tags or added blocks`);
  const filled = { risk: content.cons.length > 0, weigh: content.pros.length > 0, ruling: content.quotes.length + content.notRuled.length > 0, history: content.history !== null || history.length > 0, arch: content.arch !== null };
  const want = Object.entries(filled).filter(([, has]) => has).map(([id]) => id);
  const rows = await onFileRows(w.page);
  need(rows.map((r) => r.id).join() === want.join(), `Also on file has rows ${rows.map((r) => r.id).join(", ")}, not ${want.join(", ")}`);
  need(!rows.some((r) => r.heading === "Other costs"), "an item with no Costs section has a row of other costs");
  await w.page.locator("[data-item-page] [data-on-file]").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await w.settled();
  return { ...(await w.measure()), rows };
}

/** The heading of an added section and of the page's own sections read the same: size, weight, spacing and the block around it. */
async function sameKind(w) {
  const style = (id) =>
    w.page.locator(`[data-item-page] [data-section="${id}"]`).first().evaluate((section) => {
      const h = getComputedStyle(section.querySelector("[data-section-heading]"));
      const s = getComputedStyle(section);
      return { size: h.fontSize, weight: h.fontWeight, line: h.lineHeight, tracking: h.letterSpacing, padding: s.padding, gap: s.rowGap, radius: s.borderRadius };
    });
  await w.openItem(QUESTION);
  const [own, change] = [await style("evidence"), await style("page:change")];
  await w.openItem(COSTLY);
  const table = await style("page:statuses");
  need(JSON.stringify(change) === JSON.stringify(table), `the headings differ: ${JSON.stringify({ change, table })}`);
  need(JSON.stringify(change) === JSON.stringify(own), `an added section reads unlike Evidence: ${JSON.stringify({ change, own })}`);
  await scrollByOutline(w, "What each status says", '[data-section="page:statuses"]');
  return { ...(await w.measure()), styles: { own, change, table } };
}

/** The question item with the panel open in light: the BeforeAfter stacks in the narrowed column, and nothing scrolls sideways. */
async function panelLight(w) {
  await w.openItem(QUESTION);
  // Keep the guide open so the document has to fit between the two panes.
  await w.page.locator("[data-guide-pinned]").click({ modifiers: ["Shift"] });
  await w.page.locator('[data-item-page] [data-section="shot"] [data-shot-open="0"]').first().click();
  await until(() => w.page.locator("[data-viewer='shot'] [data-side]").count(), (n) => n > 0, "the panel's screenshot");
  await w.settled();
  const sides = w.page.locator('[data-item-page] [data-added="BeforeAfter"]');
  await sides.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await w.settled();
  const [before, after] = await sides.locator("[data-side-of]").evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), bottom: Math.round(r.bottom) })));
  need(before !== undefined && after !== undefined && after.top >= before.bottom, `the sides read ${JSON.stringify({ before, after })}, not one over the other`);
  const m = await w.measure();
  need(m.viewer?.kind === "shot" && m.background === lightPage(), `the panel is ${m.viewer?.kind} on ${m.background}`);
  await w.shot();
  await w.page.keyboard.press("Escape");
  await until(() => w.page.locator("[data-viewer]").count(), (n) => n === 0, "the panel after Esc");
  return { ...m, sides: { before, after } };
}

/** How far a chain's card in the margin sits from the first line of its quote inside `scope`, or null when the quote is not drawn. */
const cardFromQuote = (w, n, scope, words) =>
  w.page.evaluate(
    ([n, scope, words]) => {
      const holder = document.querySelector(`[data-item-page] ${scope}`);
      const card = document.querySelector(`[data-margin-chain="${n}"]`);
      if (holder === null || card === null) return null;
      const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = node.data.indexOf(words);
        if (at === -1) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        return Math.round(card.getBoundingClientRect().top - range.getClientRects()[0].top);
      }
      return null;
    },
    [n, scope, words],
  );

/** Words in the after side of the question item's BeforeAfter, which a comment and the recommits quote. */
const afterWords = (content) => content.sections.find((s) => s.type === "BeforeAfter").after.split(", ").at(-1).replace(/\.$/, "");

/** A comment on words in an added section: stored under `page:` and its key, and level with its quote after a reload. */
async function commentOnSection(w) {
  const { content } = await openAndRead(w, QUESTION);
  const words = afterWords(content);
  const chain = await commentOn(w, QUESTION, '[data-section="page:change"]', words, "Say which colours stay light.");
  need(chain.anchor.kind === "section" && chain.anchor.section === "page:change", `the chain is stored about ${JSON.stringify(chain.anchor)}`);
  await w.reload();
  await w.openItem(QUESTION);
  const stored = (await w.ui.item(w.review, QUESTION)).chains.find((c) => c.n === chain.n);
  need(stored?.anchor.section === "page:change", `after the reload the chain is about ${JSON.stringify(stored?.anchor)}`);
  await w.page.locator(`[data-chain-margin] [data-margin-chain="${chain.n}"]`).waitFor({ timeout: 5000 });
  await w.page.locator('[data-item-page] [data-section="page:change"]').evaluate((el) => el.scrollIntoView({ block: "center" }));
  await w.settled();
  const level = await until(() => cardFromQuote(w, chain.n, '[data-section="page:change"]', words), (px) => px === 0, "how far the card sits from its quote in the added section");
  return { ...(await w.measure()), chain: { n: chain.n, section: stored.anchor.section, level } };
}

/** A dive in a Points section: `review context` names the section by its title and prints its words. */
async function diveContext(w) {
  const { content } = await openAndRead(w, COSTLY);
  const points = content.sections.find((s) => s.type === "Points");
  const id = sectionIdOf(points);
  const words = points.points[0].replace(/\.$/, "");
  const started = w.t3.started().length;
  await selectIn(w.page, `[data-section="${id}"]`, words);
  await w.page.keyboard.press("d");
  const dive = await until(() => w.ui.item(w.review, COSTLY).then((item) => item.dives.find((d) => d.section === id && d.quote === words)), (d) => d !== undefined, "the dive on the server");
  const row = w.page.locator(`[data-item-page] [data-section="${id}"] [data-dive-row="${dive.n}"]`);
  await row.waitFor({ timeout: 10_000 });
  const thread = await until(async () => w.t3.started().slice(started).at(-1)?.thread, (t) => t !== undefined, "the dive's thread in T3");
  const as = { ...w.env, T3CODE_THREAD_ID: thread };
  const told = cliJson(as, ["context", w.review], { app });
  const said = told.result.data?.dive;
  need(told.code === 0 && said?.section === id && said.sectionHeading === points.title, `review context for the dive says ${JSON.stringify(said ?? told.result)}`);
  const text = cli(as, ["context", w.review], { app });
  writeFileSync(join(out, "dive-context.txt"), text.stdout);
  const missing = [points.title, ...points.points].filter((line) => !text.stdout.includes(line));
  need(text.code === 0 && missing.length === 0, `review context leaves out ${JSON.stringify(missing)}`);
  await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await w.settled();
  return { ...(await w.measure()), dive: { n: dive.n, section: said.section, heading: said.sectionHeading } };
}

/** Commits the question item again as `change` makes it, through the CLI as the agent would. */
function recommit(w, change) {
  const copy = tempDir("review-reading-sections-");
  try {
    const pulled = cliJson(w.env, ["pull", w.review, "--out", copy], { app });
    need(pulled.result.ok, `review pull: ${JSON.stringify(pulled.result)}`);
    const file = join(copy, "items", QUESTION, "item.json");
    const item = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(change(item), null, 2));
    const wrote = cliJson(w.env, ["commit", w.review, "--from", copy, "--note", "The sections again"], { app });
    need(wrote.result.ok, `review commit: ${JSON.stringify(wrote.result)}`);
  } finally {
    removeQuietly(copy);
  }
}

/**
 * New words under the same key keep the comment by its section. Once the section is removed, the comment moves to the top
 * of Comments with the gone line, and the dive in it is drawn there too. A comment on a cost the agent then rewrote sits
 * at the top of the Costs section, not by the shut row of other costs. It runs last, since it rewrites the question item.
 */
async function sectionGone(w) {
  const { content } = await w.ui.item(w.review, QUESTION);
  const words = afterWords(content);
  const about = { kind: "section", item: QUESTION, section: "page:change", quote: words };
  const n = (await w.ui.item(w.review, QUESTION)).chains.find((c) => c.anchor.kind === "section" && c.anchor.section === "page:change")?.n ?? (await w.ui.startChain(w.review, { about, text: "Say which colours stay light." })).chain;
  const { dive } = await w.ui.startDive(w.review, about);
  recommit(w, (item) => ({ ...item, sections: item.sections.map((s) => (s.key === "change" ? { ...s, title: "The dark theme, now whole", after: `Every token now has a dark value, ${words}.` } : s)) }));
  await w.openItem(QUESTION);
  const card = w.page.locator(`[data-chain-margin] [data-margin-chain="${n}"]`);
  await card.waitFor({ timeout: 5000 });
  await w.page.locator('[data-item-page] [data-section="page:change"]').evaluate((el) => el.scrollIntoView({ block: "center" }));
  await w.settled();
  const kept = await until(
    async () => ({ level: await cardFromQuote(w, n, '[data-section="page:change"]', words), gone: await card.locator("[data-chain-gone]").count(), heading: (await w.page.locator('[data-item-page] [data-section="page:change"] [data-section-heading]').innerText()).trim() }),
    (r) => r.level === 0 && r.gone === 0 && r.heading === "The dark theme, now whole",
    "the comment by the rewritten section",
  );
  const cost = content.cons[0].split("; ")[0];
  const { chain: onCost } = await w.ui.startChain(w.review, { about: { kind: "section", item: QUESTION, section: "risk", quote: cost }, text: "Say which old names are still read." });
  recommit(w, (item) => ({ ...item, cons: item.cons.map((c, i) => (i === 0 ? "Old names such as --indigo now read as nothing, with no alias." : c)), sections: item.sections.filter((s) => s.key !== "change") }));
  await w.reload();
  await w.openItem(QUESTION);
  await card.waitFor({ timeout: 5000 });
  await w.page.locator(`[data-chain-margin] [data-margin-chain="${onCost}"]`).waitFor({ timeout: 5000 });
  const changeLeft = await w.page.locator('[data-item-page] [data-section="page:change"]').count();
  need(changeLeft === 0, `the page still has ${changeLeft} blocks for the removed section`);
  const gone = await until(
    () =>
      w.page.evaluate(
        ([n, dive, onCost]) => {
          const top = (el) => Math.round(el.getBoundingClientRect().top);
          const card = document.querySelector(`[data-margin-chain="${n}"]`);
          const dives = document.querySelector('[data-item-page] [data-gone-dives="page:change"]');
          return {
            top: top(card) - top(document.querySelector("[data-item-page] [data-comments]")),
            line: card.querySelector("[data-chain-gone]")?.textContent.trim() ?? null,
            dive: dives?.querySelector(`[data-dive-row="${dive}"]`) != null,
            diveLine: dives?.querySelector("p")?.textContent.trim() ?? null,
            onCost: top(document.querySelector(`[data-margin-chain="${onCost}"]`)) - top(document.querySelector('[data-item-page] [data-added="Costs"]')),
            otherCosts: document.querySelector('[data-item-page] [data-on-file] [data-section="risk"]')?.dataset.fold ?? null,
          };
        },
        [n, dive, onCost],
      ),
    (r) => r.top === 0 && r.line === "The section this was about is no longer on the page." && r.dive && r.diveLine === r.line && r.onCost === 0 && r.otherCosts === "shut",
    "the comment and the dive at the top of Comments with the gone line, and the comment on a rewritten cost at the top of the Costs section",
  );
  await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await w.settled();
  return { ...(await w.measure()), chain: { n, kept, gone } };
}

async function keysLight(w) {
  const { walkOrder, nextUnreviewed } = await bundled("machines");
  const order = async () => {
    const [view, prefs] = await Promise.all([w.ui.view(w.review), w.ui.call("GET", "/v1/ui/prefs")]);
    return walkOrder(view.items, view.path, prefs.inOrder);
  };
  const shown = () => w.page.locator("[data-item-page]").getAttribute("data-item-page");
  const landed = [];
  const lands = async (key, want) => {
    await until(shown, (id) => id === want, `the item after ${key}, which the rules name ${want}`);
    await w.settled();
    landed.push([key, want]);
  };
  await w.openItem((await order())[0].id);
  for (const key of ["j", "k", "n"]) {
    const items = await order();
    const here = await shown();
    const at = items.findIndex((item) => item.id === here);
    const want = key === "j" ? items[at + 1] : key === "k" ? items[at - 1] : nextUnreviewed(items, here);
    need(at !== -1 && want != null, `the rules name no item for ${key.toUpperCase()} from ${here}`);
    await w.page.keyboard.press(key);
    await lands(key.toUpperCase(), want.id);
  }
  const approving = await shown();
  await w.page.keyboard.press("a");
  await until(() => w.ui.item(w.review, approving).then((item) => item.approval.state), (state) => state === "approved", `${approving} approved after A`);
  const after = nextUnreviewed(await order(), approving);
  need(after !== null, "the rules name no item after A");
  await lands("A", after.id);
  const evidence = await scrollByOutline(w, "Evidence", '[data-section="evidence"]');
  const outline = w.page.locator("[data-item-page] [data-outline] [data-outline-to]", { hasText: /^Evidence$/ });
  const current = await until(() => outline.getAttribute("aria-current"), (c) => c === "location", "the outline's mark on Evidence");
  const m = await w.measure();
  const canvas = lightPage();
  need(m.background === canvas, `the page's background is ${m.background}, not the light canvas ${canvas}`);
  return { ...m, landed, evidence, current };
}

// ---- comments as a conversation ----

/** The words the conversation lanes say on the plain item, and what its Ask thread answers. */
const TALK = {
  request: "Draw the header with the card's own padding.",
  question: "Why not keep the old header for dialogs?",
  answer: "Dialogs draw their own header since round 2, so `CardHeader` has no caller there.",
  later: "And say so in the summary.",
  draftAsked: "Words for the question, not sent.",
  draftRequested: "Words for the request, not sent.",
  afterApproval: "One more thing: name the dialog file.",
};

/** An item's Comments, or the overview's. */
const commentsOn = (w, about = "item") => w.page.locator(`[data-comments="${about}"]`);

/**
 * The conversation as the user reads it, top to bottom: each entry's chain, kind, words, who a screen reader hears, the
 * side its bubble sits on, what its head says, the time it was written, and the entry it says it answers.
 */
const talkOf = (comments) =>
  comments.evaluate((root) => {
    const list = root.querySelector("[data-comments-list]");
    if (list === null) return [];
    const frame = list.getBoundingClientRect();
    return [...list.querySelectorAll("[data-entry-chain]")].map((li) => {
      const entry = li.querySelector("[data-chain-entry]");
      const bubble = entry.querySelector("[data-chain-text]").parentElement.getBoundingClientRect();
      return {
        chain: Number(li.dataset.entryChain),
        kind: entry.dataset.chainEntry,
        text: entry.querySelector("[data-chain-text]").textContent,
        who: entry.querySelector("[data-chain-who]").textContent,
        side: frame.right - bubble.right < bubble.left - frame.left ? "right" : "left",
        head: [...entry.querySelector("[data-chain-head]").children].map((part) => part.textContent),
        at: entry.querySelector("time")?.dateTime ?? null,
        answers: entry.querySelector("[data-chain-answers]")?.textContent ?? null,
      };
    });
  });

/**
 * What the log of Comments would announce: the aria-live of the nearest element over the Ask's clock, and each row of
 * the list that is neither an entry nor marked aria-live="off", with what it holds. An entry's row holds its entry alone.
 */
const logRows = (comments) =>
  comments.evaluate((root) => {
    const list = root.querySelector("[data-comments-list]");
    const rows = [...list.querySelectorAll(":scope > ol > li")];
    return {
      clock: list.querySelector("[data-chain-ask-clock]")?.closest("[aria-live]")?.getAttribute("aria-live") ?? null,
      loud: rows.filter((li) => (li.dataset.entryChain === undefined || li.querySelector("[data-chain-state], [data-chain-reply]") !== null) && li.getAttribute("aria-live") !== "off").map((li) => li.textContent.slice(0, 40)),
    };
  });

/** The side of the conversation an element sits on. */
async function sideIn(comments, el) {
  const list = await comments.locator("[data-comments-list]").elementHandle();
  return el.evaluate((node, frame) => {
    const [a, b] = [frame.getBoundingClientRect(), node.getBoundingClientRect()];
    return a.right - b.right < b.left - a.left ? "right" : "left";
  }, list);
}

/** The font sizes of the words Comments draws: its entries, their heads, its lines and buttons, and the box with what it holds. */
const sizesIn = (comments) =>
  comments.evaluate((root) => {
    const parts = [...root.querySelectorAll("[data-comments-list], [data-comments-new], [data-comments-empty-note]")];
    const sizes = new Set(parts.flatMap((part) => [...part.querySelectorAll("textarea")].map((box) => parseFloat(getComputedStyle(box).fontSize))));
    for (const part of parts) {
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (node.data.trim() === "" || node.parentElement.closest(".sr-only") !== null || node.parentElement.getClientRects().length === 0) continue;
        sizes.add(parseFloat(getComputedStyle(node.parentElement).fontSize));
      }
    }
    return [...sizes].sort((a, b) => a - b);
  });

/** Holds the Comments of an item to the page's two body sizes, 14 px and 12 px, and answers the sizes it draws. */
async function bodySizes(comments) {
  const sizes = await sizesIn(comments);
  need(sizes.every((px) => px === 12 || px === 14), `Comments draws words at ${sizes.join(", ")} px, not only 12 and 14`);
  return sizes;
}

/**
 * Types `text` in the box at the foot of Comments and confirms it with `chord`, and answers the chain it started on
 * `item`, or on the whole review for a null `item`, from the server.
 */
async function startInBox(w, comments, item, text, chord) {
  const chainsOn = async () => (item === null ? (await w.ui.view(w.review)).chains : (await w.ui.item(w.review, item)).chains);
  const before = (await chainsOn()).map((chain) => chain.n);
  const words = comments.locator("[data-comments-new] [data-chain-words]");
  await words.scrollIntoViewIfNeeded();
  await words.fill(text);
  await words.press(chord);
  await until(() => words.inputValue(), (value) => value === "", "the box once its words are taken");
  const chains = await until(chainsOn, (all) => all.some((chain) => !before.includes(chain.n)), "the new chain on the server");
  return chains.find((chain) => !before.includes(chain.n)).n;
}

/** Presses Reply under chain `n`'s last entry, and waits for the box to point at it with the caret in it. */
async function replyTo(comments, n) {
  await comments.locator(`[data-chain-card="${n}"] [data-chain-reply]`).click();
  await until(
    () => comments.evaluate((root) => [root.querySelector("[data-comments-new]")?.dataset.commentsTo ?? null, document.activeElement?.closest("[data-comments-new]") != null]),
    ([to, focused]) => to === String(n) && focused,
    `the box pointed at chain ${n}, with the caret in it`,
  );
}

/** The thread the fake T3 started after `count` starts. */
const startedAfter = (w, count, what) => until(() => Promise.resolve(w.t3.started()), (all) => all.length > count, what, 30_000).then((all) => all[count]);

/** Answers chain `n` as T3 thread `thread`, with the built CLI, and ends the thread's run. */
function answerAs(w, thread, n, text) {
  const out = cli({ ...w.env, T3CODE_THREAD_ID: thread }, ["reply", w.review, String(n), "--", text], { app });
  need(out.code === 0, `review reply exited ${out.code}: ${out.stdout}${out.stderr}`);
  w.t3.finish(thread);
}

/** The chains about the whole plain item, oldest first. */
const wholeOn = async (w, item) => (await w.ui.item(w.review, item)).chains.filter((chain) => chain.anchor.kind === "item");

/** Brings an element to the middle of the view and lets the page settle, for a screenshot of it. */
async function centre(w, el) {
  await el.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await w.settled();
}

/**
 * An Ask about the whole item that T3 answers: the chain reads Waiting with one reply. This lane also runs against the
 * page before the conversation, with --app, so it finds the chain by the hooks both pages have, and holds the sides only here.
 */
async function askAnswered(w) {
  await w.openItem(NO_EVIDENCE);
  const comments = commentsOn(w);
  const conversation = app === root;
  if (conversation) {
    const log = await comments.locator("[data-comments-list]").evaluate((el) => [el.getAttribute("role"), el.childElementCount === 1 && el.querySelectorAll("li").length === 0, getComputedStyle(el).display !== "none" && el.getClientRects().length > 0]);
    need(JSON.stringify(log) === JSON.stringify(["log", true, true]), `before its first entry the log reads ${JSON.stringify(log)}, not an empty log laid out in the page`);
  }
  const starts = w.t3.started().length;
  const n = await startInBox(w, comments, NO_EVIDENCE, "Does the skeleton show on a cached load?", "Alt+Enter");
  const thread = (await startedAfter(w, starts, "the Ask's thread to start")).thread;
  answerAs(w, thread, n, "No. A cached load draws the cards at once.");
  const chain = comments.locator(`[data-comments-list] [data-chain-card="${n}"]`);
  const replies = `[data-comments-list] [data-entry-chain="${n}"] [data-chain-entry="reply"], [data-comments-list] [data-chain-card="${n}"] [data-chain-entry="reply"]`;
  const read = () => Promise.all([chain.locator("[data-chain-state]").innerText(), comments.locator(replies).count()]);
  const ended = await until(read, ([state, count]) => state === "Waiting" && count === 1, "the chain once its Ask is answered", 30_000);
  await centre(w, chain);
  const talk = conversation ? await talkOf(comments) : null;
  if (conversation) {
    const sides = talk.filter((entry) => entry.chain === n).map((entry) => [entry.kind, entry.side]);
    need(JSON.stringify(sides) === JSON.stringify([["ask", "right"], ["reply", "left"]]), `the question and its answer sit ${JSON.stringify(sides)}`);
  }
  return { ...(await w.measure()), chain: { n, state: ended[0], replies: ended[1] }, talk, commentSizes: conversation ? await bodySizes(comments) : null };
}

/** A comment confirmed with Ctrl+Enter in the box at the foot: on the right, Open, and the one request of the item's open round. */
async function requestLane(w) {
  await w.openItem(PLAIN);
  const comments = commentsOn(w);
  const openOn = async () => (await w.ui.view(w.review)).rounds.open.filter((row) => row.item?.id === PLAIN).map((row) => row.chain);
  const before = await openOn();
  const n = await startInBox(w, comments, PLAIN, TALK.request, "Control+Enter");
  const talk = await until(() => talkOf(comments), (all) => all.some((entry) => entry.chain === n), "the request in the conversation");
  const entry = talk.find((one) => one.chain === n);
  need(entry.kind === "request" && entry.side === "right" && entry.text === TALK.request, `the request reads ${JSON.stringify(entry)}`);
  const card = comments.locator(`[data-chain-card="${n}"]`);
  await until(() => card.locator("[data-chain-state]").innerText(), (state) => state === "Open", "the chain's state");
  const line = await card.locator("[data-chain-open-round]").innerText();
  need(line === "In the open round. Send changes sends it to the author.", `the line under the request reads ${line}`);
  const open = await openOn();
  need(JSON.stringify(open) === JSON.stringify([...before, n]), `the open round lists ${JSON.stringify(open)} on the item, against ${JSON.stringify([...before, n])}`);
  await centre(w, card);
  return { ...(await w.measure()), talk, open, commentSizes: await bodySizes(comments) };
}

/** A question confirmed with Alt+Enter: the line that it is being answered stands on the left, and gives way to the answer there. */
async function askingLane(w) {
  await w.openItem(PLAIN);
  const comments = commentsOn(w);
  const starts = w.t3.started().length;
  const n = await startInBox(w, comments, PLAIN, TALK.question, "Alt+Enter");
  const answering = comments.locator(`[data-chain-card="${n}"] [data-chain-answering]`);
  await until(() => answering.locator("[data-chain-ask-line]").innerText(), (text) => text === "Your question is being answered", "the line while the question is answered", 30_000);
  const side = await sideIn(comments, answering.locator("[data-chain-ask-line]"));
  need(side === "left", `the line that the question is being answered sits on the ${side}`);
  const quiet = await logRows(comments);
  need(quiet.clock === "off" && quiet.loud.length === 0, `the log announces more than its entries: the clock sits under aria-live ${quiet.clock}, and these rows are live: ${JSON.stringify(quiet.loud)}`);
  await centre(w, comments.locator(`[data-chain-card="${n}"]`));
  const m = await w.measure();
  const commentSizes = await bodySizes(comments);
  await w.shot();
  const thread = (await startedAfter(w, starts, "the Ask's thread to start")).thread;
  answerAs(w, thread, n, TALK.answer);
  await until(() => answering.count(), (count) => count === 0, "the line once the answer lands");
  const talk = await until(() => talkOf(comments), (all) => all.some((entry) => entry.chain === n && entry.kind === "reply"), "the answer in the conversation");
  const answer = talk.find((entry) => entry.chain === n && entry.kind === "reply");
  need(answer.side === "left" && answer.who === "Answer", `the answer reads ${JSON.stringify(answer)}`);
  return { ...m, line: side, talk, commentSizes };
}

/** A reply to the older chain after the other's answer: the entries in time order, and each that follows the other chain names what it answers. */
async function interleavedLane(w) {
  await w.openItem(PLAIN);
  const comments = commentsOn(w);
  const [requested, asked] = await wholeOn(w, PLAIN);
  need(requested !== undefined && asked !== undefined, "the plain item has no two chains about it as a whole");
  await replyTo(comments, requested.n);
  const words = comments.locator("[data-comments-new] [data-chain-words]");
  await words.fill(TALK.later);
  await words.press("Control+Enter");
  const talk = await until(() => talkOf(comments), (all) => all.at(-1)?.text === TALK.later, "the reply to the older chain, last in the conversation");
  const times = talk.map((entry) => Date.parse(entry.at));
  need(times.every((t, i) => i === 0 || t >= times[i - 1]), `the entries are not in time order: ${JSON.stringify(talk.map((entry) => entry.at))}`);
  const named = talk.map((entry) => [entry.text, entry.answers]);
  const want = [
    [TALK.request, null],
    [TALK.question, null],
    [TALK.answer.replace(/`/g, ""), null],
    [TALK.later, `Your comment: ${TALK.request}`],
  ];
  need(JSON.stringify(named) === JSON.stringify(want), `the conversation reads ${JSON.stringify(named)}`);
  need(JSON.stringify(talk.map((entry) => entry.side)) === JSON.stringify(["right", "right", "left", "right"]), `the sides read ${JSON.stringify(talk.map((entry) => entry.side))}`);
  const heads = [talk[2].head.slice(0, -1), talk[3].head.slice(0, -1)];
  need(JSON.stringify(heads) === JSON.stringify([["Answer"], ["You", "Change request"]]), `the heads of the answer and the reply read ${JSON.stringify(heads)}`);
  const frame = await comments.evaluate((root) => [[...root.querySelectorAll("[data-comments-day]")].map((day) => day.textContent), root.querySelector("[data-comments-hint]")?.textContent ?? null]);
  need(JSON.stringify(frame) === JSON.stringify([["Today"], "Ask is answered here. Request change joins the open round."]), `the day lines and the box's hint read ${JSON.stringify(frame)}`);
  const to = await comments.locator("[data-comments-new]").getAttribute("data-comments-to");
  need(to === null, `the box still points at chain ${to} once its reply is sent`);
  await centre(w, comments.locator("[data-comments-list]"));
  return { ...(await w.measure()), talk, commentSizes: await bodySizes(comments) };
}

/** Reply on one chain, then on the other, then back: each chain's words wait in the box for it, and Esc points the box back with the caret kept. */
async function replyDrafts(w) {
  await w.openItem(PLAIN);
  const comments = commentsOn(w);
  const [requested, asked] = await wholeOn(w, PLAIN);
  const box = comments.locator("[data-comments-new]");
  const words = box.locator("[data-chain-words]");
  await replyTo(comments, asked.n);
  await w.page.keyboard.type(TALK.draftAsked);
  await replyTo(comments, requested.n);
  need((await words.inputValue()) === "", "the box pointed at the other chain opens empty");
  await w.page.keyboard.type(TALK.draftRequested);
  await replyTo(comments, asked.n);
  const back = await words.inputValue();
  need(back === TALK.draftAsked, `the box pointed back at the question holds ${JSON.stringify(back)}`);
  const label = await words.getAttribute("aria-label");
  need(label === `Your next words on the comment "${TALK.question}"`, `the box is named ${label}`);
  const replying = await box.locator(`[data-comments-replying="${asked.n}"]`).innerText();
  await centre(w, box);
  await w.shot();
  const m = await w.measure();
  await w.page.keyboard.press("Escape");
  const pointed = await until(
    () => box.evaluate((el) => [el.dataset.commentsTo ?? null, el.querySelector("[data-chain-words]").getAttribute("aria-label"), document.activeElement?.matches("[data-comments-new] [data-chain-words]") ?? false]),
    ([to]) => to === null,
    "the box after Esc",
  );
  need(pointed[1] === "A comment on the whole item" && pointed[2], `after Esc the box is ${JSON.stringify(pointed)}`);
  await replyTo(comments, requested.n);
  const kept = await words.inputValue();
  need(kept === TALK.draftRequested, `the request's words after Esc read ${JSON.stringify(kept)}`);
  return { ...m, replying, commentSizes: await bodySizes(comments) };
}

/** Approve under a chain's last entry reads Approved, with the focus on its Reply, and the user's next words clear it. */
async function approveLane(w) {
  await w.openItem(PLAIN);
  const comments = commentsOn(w);
  const [, asked] = await wholeOn(w, PLAIN);
  const card = comments.locator(`[data-chain-card="${asked.n}"]`);
  await card.locator("[data-chain-approve]").click();
  await until(() => card.locator("[data-chain-state]").innerText(), (state) => state === "Approved", "the chain once approved");
  await until(() => w.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName), (name) => name === `Reply to the comment "${TALK.question}"`, "the focus on the chain's Reply once Approve goes");
  await centre(w, card);
  await w.shot();
  const m = await w.measure();
  await replyTo(comments, asked.n);
  const words = comments.locator("[data-comments-new] [data-chain-words]");
  await words.fill(TALK.afterApproval);
  await words.press("Control+Enter");
  const state = await until(() => comments.locator(`[data-chain-card="${asked.n}"] [data-chain-state]`).innerText(), (now) => now === "Open", "the chain reading Open once the user replied", 10_000);
  return { ...m, after: state, commentSizes: await bodySizes(comments) };
}

/**
 * Where a chain's control sits in the conversation: on the right or the left, and whether it is below the chain's last
 * entry and above the next row.
 */
const placeIn = (comments, n, control) =>
  comments.evaluate(
    (root, [n, control]) => {
      const list = root.querySelector("[data-comments-list]");
      const frame = list.getBoundingClientRect();
      const box = root.querySelector(`[data-chain-card="${n}"] ${control}`).getBoundingClientRect();
      const rows = [...list.querySelectorAll("ol > li")];
      const last = rows.findLastIndex((li) => li.dataset.entryChain === String(n));
      const entryOf = (li) => li?.querySelector("[data-chain-entry]").getBoundingClientRect();
      const [above, below] = [entryOf(rows[last]), entryOf(rows.slice(last + 1).find((li) => li.dataset.entryChain !== undefined))];
      return { side: frame.right - box.right < box.left - frame.left ? "right" : "left", under: box.top >= above.bottom - 0.5 && (below === undefined || box.bottom <= below.top + 0.5) };
    },
    [n, control],
  );

/** Waits for the focus to be on chain `n`'s Reply in Comments. */
const onReply = (w, n, what) =>
  until(() => w.page.evaluate((n) => document.activeElement?.matches(`[data-comments-list] [data-chain-card="${n}"] [data-chain-reply]`) ? "Reply" : (document.activeElement?.outerHTML.slice(0, 80) ?? null), n), (at) => at === "Reply", what);

/**
 * A round and an Ask T3 refuses: each chain says so with Retry under its last entry, and each Retry sends T3 the same
 * message it refused. The focus Retry leaves on the chain's Reply stays there once the author's reply or the answer lands.
 */
async function retryLane(w) {
  await w.openItem(COSTLY);
  const comments = commentsOn(w);
  const requested = await startInBox(w, comments, COSTLY, "Say which errors keep their old words.", "Control+Enter");
  const refusedBefore = w.t3.refused().length;
  w.t3.setFail(true);
  let asked;
  try {
    asked = await startInBox(w, comments, COSTLY, "Does a timeout count as the server's problem?", "Alt+Enter");
    await w.page.locator("[data-send-changes]").evaluate((el) => el.click());
    await until(() => comments.locator(`[data-chain-card="${requested}"] [data-chain-round-line]`).count(), (n) => n === 1, "the request's round line", 30_000);
    await until(() => comments.locator(`[data-chain-card="${asked}"] [data-chain-ask-retry]`).count(), (n) => n === 1, "the Ask's Retry", 30_000);
  } finally {
    w.t3.setFail(false);
  }
  const refused = w.t3.refused().slice(refusedBefore);
  const askFirst = refused.find((one) => one.command === "start" && one.message.startsWith(`[review] review ${w.review} · chain ${asked} · ask`));
  const roundFirst = refused.find((one) => / · round \d+$/.test(one.message.split("\n")[0]));
  need(askFirst !== undefined && roundFirst !== undefined, `T3 refused ${JSON.stringify(refused.map((one) => one.message.split("\n")[0]))}, not the Ask and the round`);
  const lines = await Promise.all([
    comments.locator(`[data-chain-card="${requested}"] [data-chain-round-line]`).innerText(),
    comments.locator(`[data-chain-card="${asked}"] [data-chain-ask-line]`).innerText(),
  ]);
  need(lines[0].startsWith("Round ") && lines[0].includes(" was not sent. ") && lines[1].startsWith("Your question didn't reach T3: "), `the chains read ${JSON.stringify(lines)}`);
  const places = [await placeIn(comments, requested, "[data-chain-retry]"), await placeIn(comments, asked, "[data-chain-ask-retry]")];
  need(places.every((place) => place.side === "right" && place.under), `the Retry buttons sit ${JSON.stringify(places)}, not on the right under their chain's last entry`);
  await centre(w, comments.locator(`[data-chain-card="${requested}"]`));
  await w.shot();
  const m = await w.measure();
  const commentSizes = await bodySizes(comments);

  const [sent, started] = [w.t3.sent().length, w.t3.started().length];
  await comments.locator(`[data-chain-card="${requested}"] [data-chain-retry]`).click();
  const resent = await until(() => Promise.resolve([...w.t3.sent().slice(sent), ...w.t3.started().slice(started)]), (all) => all.length > 0, "the round sent again", 30_000);
  need(resent.length === 1 && resent[0].message === roundFirst.message, `Retry sent ${JSON.stringify(resent.map((one) => one.message.split("\n")[0]))}, not the round T3 refused`);
  await onReply(w, requested, "the focus on the request's Reply once Retry goes");
  const asAuthor = cli({ ...w.env, T3CODE_THREAD_ID: resent[0].thread }, ["reply", w.review, String(requested), "--", "The errors from the server keep their words."], { app });
  need(asAuthor.code === 0, `review reply as the author exited ${asAuthor.code}: ${asAuthor.stdout}${asAuthor.stderr}`);
  await until(() => comments.locator(`[data-entry-chain="${requested}"] [data-chain-entry="reply"]`).count(), (n) => n === 1, "the author's reply under Comments", 30_000);
  await onReply(w, requested, "the focus on the request's Reply once the author's reply lands");

  const afterRound = w.t3.started().length;
  await comments.locator(`[data-chain-card="${asked}"] [data-chain-ask-retry]`).click();
  const again = await startedAfter(w, afterRound, "the Ask's thread started again");
  need(again.message === askFirst.message, `Retry started the Ask's thread with ${JSON.stringify(again.message.split("\n")[0])}, not the message T3 refused`);
  await onReply(w, asked, "the focus on the Ask's Reply once Retry goes");
  answerAs(w, again.thread, asked, "A timeout is the network's problem, not the server's.");
  await until(() => comments.locator(`[data-entry-chain="${asked}"] [data-chain-entry="reply"]`).count(), (n) => n === 1, "the answer under Comments", 30_000);
  await onReply(w, asked, "the focus on the Ask's Reply once the answer lands");
  return { ...m, lines, commentSizes };
}

/**
 * Holds every request the window makes to the server's `glob` until `release` lets the held ones go on as they were, or
 * `refuse` lets them go with their words emptied, which the server refuses with its own reason. `seen` counts them.
 */
async function holdRoute(page, glob) {
  const held = [];
  let seen = 0;
  const handler = (route) => {
    seen += 1;
    held.push(route);
  };
  await page.route(glob, handler);
  const letGo = async (body) => {
    for (const route of held.splice(0)) await route.continue(body === null ? undefined : { postData: JSON.stringify(body(route.request().postDataJSON())) });
    await page.unroute(glob, handler);
  };
  return {
    seen: () => seen,
    held: (what) => until(() => Promise.resolve(seen), (n) => n > 0, what),
    release: () => letGo(null),
    refuse: () => letGo((sent) => ({ ...sent, text: "" })),
  };
}

/** The box at the foot of Comments as the user finds it: where it points, its words, whether it takes them, and what it says beside its buttons and above its words. */
const boxOf = (box) =>
  box.evaluate((el) => {
    const words = el.querySelector("[data-chain-words]");
    return {
      to: el.dataset.commentsTo ?? null,
      words: words.value,
      readOnly: words.readOnly,
      busy: words.getAttribute("aria-busy") === "true",
      buttons: [...el.querySelectorAll("[data-chain-ask], [data-chain-confirm]")].map((button) => !button.disabled),
      line: el.querySelector("[data-comments-hint]")?.textContent ?? null,
      reason: el.querySelector("[data-chain-reason]")?.textContent ?? null,
    };
  });

/** Words the held-sends lane says on its item. */
const HELD = {
  item: "spinner-busy-state",
  first: "Name the reduced-motion token.",
  second: "Say where the spinner sits.",
  fresh: "Held words for a new comment.",
  reply: "Held words for the first comment.",
  refused: "Words the server refuses at first.",
  other: "Words for the second comment.",
};

/**
 * Sends the server holds while the user points the one box elsewhere and back. A box pointed at a target whose words are
 * on their way says so and takes no second send. A refusal that lands while the box points elsewhere is said at once in
 * a notice and shown when the box points back, with the words kept. A reply that lands leaves the box where the user
 * pointed it since.
 */
async function heldSends(w) {
  await w.openItem(HELD.item);
  const comments = commentsOn(w);
  const box = comments.locator("[data-comments-new]");
  const words = box.locator("[data-chain-words]");
  const first = await startInBox(w, comments, HELD.item, HELD.first, "Control+Enter");
  const second = await startInBox(w, comments, HELD.item, HELD.second, "Control+Enter");
  const entries = async (n) => (await wholeOn(w, HELD.item)).find((chain) => chain.n === n)?.entries.map((entry) => entry.text) ?? [];
  const sending = (what) => until(() => boxOf(box), (b) => b.busy, what);

  const starts = await holdRoute(w.page, "**/v1/ui/reviews/*/chains");
  await words.fill(HELD.fresh);
  await words.press("Control+Enter");
  await starts.held("the new comment's start, held");
  await replyTo(comments, first);
  await w.page.keyboard.press("Escape");
  await until(() => boxOf(box), (b) => b.to === null, "the box pointed back at a new comment");
  await words.press("Control+Enter");
  await sleep(300);
  need(starts.seen() === 1, `${starts.seen()} starts went for one held comment`);
  const fresh = await sending("the box pointed back at the held comment");
  need(fresh.words === HELD.fresh && fresh.readOnly && fresh.buttons.every((on) => !on) && fresh.line === "Sending your words", `the box pointed back at the held comment reads ${JSON.stringify(fresh)}`);
  await centre(w, box);
  await w.page.screenshot({ path: join(out, "held-sending.png") });
  await starts.release();
  const made = await until(() => wholeOn(w, HELD.item), (all) => all.length === 3, "the held comment's chain once let go");
  await until(() => boxOf(box), (b) => b.words === "" && !b.busy, "the box once the held comment is taken");
  await sleep(300);
  need((await wholeOn(w, HELD.item)).length === 3, `the held comment made ${(await wholeOn(w, HELD.item)).length - 2} chains`);

  const adds = await holdRoute(w.page, "**/v1/ui/reviews/*/actions");
  await replyTo(comments, first);
  await words.fill(HELD.reply);
  await words.press("Control+Enter");
  await adds.held("the reply, held");
  await w.page.keyboard.press("Escape");
  await replyTo(comments, first);
  await words.press("Control+Enter");
  await sleep(300);
  need(adds.seen() === 1, `${adds.seen()} adds went for one held reply`);
  const reply = await sending("the box pointed back at the held reply");
  need(reply.words === HELD.reply && reply.readOnly && reply.buttons.every((on) => !on), `the box pointed back at the held reply reads ${JSON.stringify(reply)}`);
  await adds.release();
  await until(() => entries(first), (all) => all.at(-1) === HELD.reply, "the held reply once let go");
  await sleep(300);
  const once = (await entries(first)).filter((text) => text === HELD.reply).length;
  need(once === 1, `the held reply landed ${once} times`);

  const refusing = await holdRoute(w.page, "**/v1/ui/reviews/*/actions");
  await replyTo(comments, first);
  await words.fill(HELD.refused);
  await words.press("Control+Enter");
  await refusing.held("the words to refuse, held");
  await replyTo(comments, second);
  w.expect("the server responded with a status of 400");
  await refusing.refuse();
  const notice = w.page.locator('[data-slot="toast"]').filter({ hasText: HELD.refused });
  await notice.waitFor({ timeout: 5000 }).catch(() => {
    throw new Failed("no notice says the refusal that landed while the box pointed at another chain");
  });
  const said = await notice.innerText();
  await replyTo(comments, first);
  const back = await boxOf(box);
  need(back.words === HELD.refused && back.reason !== null && !back.busy && said.includes(back.reason.split(". ").slice(1).join(". ")), `pointed back, the box reads ${JSON.stringify(back)} against the notice ${JSON.stringify(said)}`);
  await centre(w, box);
  await w.page.screenshot({ path: join(out, "held-refused.png") });

  const landing = await holdRoute(w.page, "**/v1/ui/reviews/*/actions");
  await words.press("Control+Enter");
  await landing.held("the words sent again, held");
  await replyTo(comments, second);
  await words.fill(HELD.other);
  await landing.release();
  await until(() => entries(first), (all) => all.at(-1) === HELD.refused, "the words once the server takes them");
  await sleep(300);
  const stayed = await boxOf(box);
  need(stayed.to === String(second) && stayed.words === HELD.other, `once the first comment's words land, the box reads ${JSON.stringify(stayed)}`);
  await words.press("Control+Enter");
  await until(() => entries(second), (all) => all.at(-1) === HELD.other, "the words sent to the second comment");
  need((await wholeOn(w, HELD.item)).length === made.length, "the words for the second comment started a chain");
  return { ...(await w.measure()), box: { fresh, reply, back, stayed }, notice: said, commentSizes: await bodySizes(comments) };
}

/** Discuss in T3 on the empty box pointed at a chain: the chain says the thread is starting, then offers Open in T3. */
async function discussLane(w) {
  await w.openItem(NO_EVIDENCE);
  const comments = commentsOn(w);
  const [chain] = await wholeOn(w, NO_EVIDENCE);
  need(chain !== undefined, "the item has no chain about it as a whole");
  await replyTo(comments, chain.n);
  const empty = await comments.locator("[data-comments-new] [data-chain-words]").inputValue();
  need(empty === "", `the box pointed at the chain holds ${JSON.stringify(empty)} before Discuss in T3`);
  const card = comments.locator(`[data-chain-card="${chain.n}"]`);
  w.t3.setHold(["start"]);
  try {
    await comments.locator("[data-comments-new] [data-chain-discuss]").click();
    await until(() => card.locator("[data-chain-discuss-line]").innerText(), (text) => text === "Starting a thread in T3", "the chain while T3 holds the start");
  } finally {
    w.t3.setHold([]);
  }
  const link = await until(() => card.locator("[data-chain-discuss-open]").getAttribute("href"), (href) => href?.startsWith("https://") === true, "Open in T3 once the thread has started", 30_000);
  await centre(w, card);
  return { ...(await w.measure()), link, commentSizes: await bodySizes(comments) };
}

/**
 * The overview's Comments draws the same conversation: a request and a question on the right, the answer on the left,
 * under the day's line, in 12 and 14 px words. A card in the margin keeps a long word in its quote, a long word in its
 * entries and a code span inside its 320 px.
 */
async function overviewAndCard(w) {
  await w.page.locator("button[data-overview]").first().click();
  const review = commentsOn(w, "review");
  await review.waitFor();
  const asked = "Should chapter 2 come before chapter 1?";
  const requested = await startInBox(w, review, null, "Split chapter 2 in two: the loading states, then the errors.", "Control+Enter");
  const starts = w.t3.started().length;
  const question = await startInBox(w, review, null, asked, "Alt+Enter");
  const overviewThread = (await startedAfter(w, starts, "the overview's Ask thread to start")).thread;
  answerAs(w, overviewThread, question, "No. Chapter 1 sets up the tokens that chapter 2 uses.");
  const talk = await until(() => talkOf(review), (all) => all.some((entry) => entry.chain === question && entry.kind === "reply"), "the answer in the overview's conversation", 30_000);
  const ours = talk.filter((entry) => entry.chain === requested || entry.chain === question).map((entry) => [entry.kind, entry.side]);
  need(JSON.stringify(ours) === JSON.stringify([["request", "right"], ["ask", "right"], ["reply", "left"]]), `the overview's conversation reads ${JSON.stringify(ours)}`);
  const days = await review.locator("[data-comments-day]").allInnerTexts();
  need(days.at(-1) === "Today", `the overview's day lines read ${JSON.stringify(days)}`);
  await centre(w, review.locator("[data-comments-list]"));
  await w.page.screenshot({ path: join(out, "overview-comments.png") });
  const overviewSizes = await bodySizes(review);

  const { content } = await openAndRead(w, NO_PICTURE);
  const long = "Rename-every-call-site-of-the-old-button-variant-before-this-lands-anywhere-else";
  const quote = `${content.summary.split(". ")[0].replace(/\.$/, "")}, as ${long}`;
  const { chain: n } = await w.ui.startChain(w.review, { about: { kind: "section", item: NO_PICTURE, section: "summary", quote }, text: `Check ${long}.` });
  const card = w.page.locator(`[data-chain-margin] [data-margin-chain="${n}"]`);
  await card.waitFor({ timeout: 10_000 });
  const quoted = await card.locator("[data-chain-quote]").innerText();
  need(quoted === quote, `the card quotes ${JSON.stringify(quoted)}`);
  const cardStarts = w.t3.started().length;
  const cardWords = card.locator("[data-chain-words]");
  await cardWords.fill("Which variant do the dialogs use?");
  await cardWords.press("Alt+Enter");
  const thread = (await startedAfter(w, cardStarts, "the card's Ask thread to start")).thread;
  answerAs(w, thread, n, `The dialogs use \`ButtonVariantOutlineWithSpinnerAndNoLabelForIconOnlyUse\` and ${long}.`);
  await until(() => card.locator("[data-chain-entry]").count(), (count) => count === 3, "the card's three entries", 30_000);
  const overflow = () =>
    card.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const out = [...el.querySelectorAll("*")].filter((node) => node.getClientRects().length > 0 && node.closest(".sr-only") === null).filter((node) => {
        const b = node.getBoundingClientRect();
        return b.width > 0 && (b.right > r.right + 0.5 || b.left < r.left - 0.5);
      });
      return { width: Math.round(r.width), out: out.map((node) => `${node.tagName.toLowerCase()}${node.dataset.chainEntry ? `[${node.dataset.chainEntry}]` : ""}`) };
    });
  await centre(w, card);
  const dark = await overflow();
  need(dark.width === 320 && dark.out.length === 0, `in the dark theme the card is ${dark.width} px and these run past it: ${dark.out.join(", ")}`);
  await w.shot();
  const m = await w.measure();
  await w.page.emulateMedia({ colorScheme: "light" });
  await w.settled();
  const light = await overflow();
  need(light.width === 320 && light.out.length === 0, `in the light theme the card is ${light.width} px and these run past it: ${light.out.join(", ")}`);
  await w.page.screenshot({ path: join(out, "overview-and-card-light.png") });
  return { ...m, overview: { talk, commentSizes: overviewSizes }, card: { dark, light } };
}

/**
 * C with nothing selected, with the panel open, in the light theme: the box that Reply pointed at a chain points back at
 * a new comment with the caret in it, the chain's words wait, and the page does not scroll sideways.
 */
async function caretPanelLight(w) {
  const about = { kind: "item", item: QUESTION };
  const chain = (await wholeOn(w, QUESTION))[0]?.n ?? (await w.ui.startChain(w.review, { about, text: "Say which tokens the dark theme keeps." })).chain;
  await w.openItem(QUESTION);
  const comments = commentsOn(w);
  await replyTo(comments, chain);
  await w.page.keyboard.type("Words for the chain, kept.");
  await w.page.locator('[data-item-page] [data-section="shot"] [data-shot-open="0"]').first().click();
  await until(() => w.page.locator("[data-viewer='shot'] [data-side]").count(), (n) => n > 0, "the panel's screenshot");
  await w.page.evaluate(() => document.activeElement?.blur());
  await w.page.keyboard.press("c");
  const box = await until(
    () => comments.locator("[data-comments-new]").evaluate((el) => ({ to: el.dataset.commentsTo ?? null, label: el.querySelector("[data-chain-words]").getAttribute("aria-label"), caret: el.querySelector("[data-chain-words]") === document.activeElement })),
    (b) => b.to === null && b.caret,
    "the box pointed at a new comment with the caret in it, after C",
  );
  need(box.label === "A comment on the whole item", `after C the box is named ${box.label}`);
  await replyTo(comments, chain);
  const kept = await comments.locator("[data-comments-new] [data-chain-words]").inputValue();
  need(kept === "Words for the chain, kept.", `the chain's words after C read ${JSON.stringify(kept)}`);
  await w.page.keyboard.press("Escape");
  await w.settled();
  const m = await w.measure();
  need(m.viewer?.kind === "shot" && m.background === lightPage(), `the panel is ${m.viewer?.kind} on ${m.background}`);
  return { ...m, box, commentSizes: await bodySizes(comments) };
}

/**
 * The time from the Enter of Ctrl+Enter in the box at the foot of Comments to the new chain's entry on screen, ten times,
 * read in the page as the next-item timing is. It finds the entry by `data-chain-card`, which the page before the conversation has too.
 */
async function commentTiming(w) {
  await w.openItem(OLD_ITEM);
  const words = commentsOn(w).locator("[data-comments-new] [data-chain-words]");
  const samples = [];
  for (let i = 1; i <= 10; i += 1) {
    await words.scrollIntoViewIfNeeded();
    await words.fill(`Timing comment ${i}: say what the notice replaces.`);
    await w.page.evaluate(() => {
      const seen = new Set([...document.querySelectorAll("[data-item-page] [data-comments-list] [data-chain-card]")].map((el) => el.dataset.chainCard));
      window.__landed = null;
      const onKey = (e) => {
        if (e.key !== "Enter") return;
        removeEventListener("keydown", onKey, { capture: true });
        const look = () => {
          const fresh = [...document.querySelectorAll("[data-item-page] [data-comments-list] [data-chain-card]")].find((el) => !seen.has(el.dataset.chainCard));
          const r = fresh?.getBoundingClientRect();
          if (r !== undefined && r.height > 0 && r.bottom > 0 && r.top < innerHeight) requestAnimationFrame(() => (window.__landed = performance.now() - e.timeStamp));
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      };
      addEventListener("keydown", onKey, { capture: true });
    });
    await words.press("Control+Enter");
    const ms = await (await w.page.waitForFunction(() => window.__landed, null, { timeout: 10_000 })).jsonValue();
    samples.push(Math.round(ms * 10) / 10);
    await until(() => words.inputValue(), (value) => value === "", "the box once its words are taken");
    await w.settled();
  }
  console.log(`      comment-timing samples ${samples.join(", ")} ms, median ${median(samples)} ms`);
  return { ...(await w.measure()), timing: { samples, median: median(samples) } };
}

// ---- the PR description ----

const prSection = (page) => page.locator('[data-page-scroll] [data-overview] [data-section="pr"]');
const copyButton = (page, part) => prSection(page).locator(`[data-pr-copy="${part}"]`);
const readClipboard = (page) => page.evaluate(() => navigator.clipboard.readText());
const focusedCopy = (page) => page.evaluate(() => document.activeElement?.getAttribute("data-pr-copy") ?? null);
const COPY_WORDS = { title: "Copy title", body: "Copy description" };

/**
 * Presses a copy button and reads it back: the window handed the clipboard `text` byte for byte, the clipboard holds it,
 * only that button reads "Copied", it keeps the focus, and the live line says what was copied. Answers once the button
 * reads "Copied", so the screenshot can show it. Windows keeps text on its clipboard with CRLF line ends, so the read
 * back is held to `text` with its line ends as Windows writes them.
 */
async function copyAndRead(w, part, text) {
  const other = part === "title" ? "body" : "title";
  await w.page.evaluate(() => {
    if (window.__copied !== undefined) return;
    window.__copied = [];
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (t) => (window.__copied.push(t), write(t));
  });
  await copyButton(w.page, part).click();
  await until(() => w.page.evaluate(() => window.__copied.at(-1)), (handed) => handed === text, `the ${part} handed to the clipboard as written`);
  await until(() => copyButton(w.page, part).innerText(), (said) => said.trim() === "Copied", `${COPY_WORDS[part]} reading Copied`);
  await until(() => copyButton(w.page, other).innerText(), (said) => said.trim() === COPY_WORDS[other], `${COPY_WORDS[other]} reading as it was`);
  const label = await copyButton(w.page, part).getAttribute("aria-label");
  need(label === (part === "title" ? "Copied the title" : "Copied the description"), `the pressed button's name is ${label}`);
  const asWritten = process.platform === "win32" ? text.replaceAll("\n", "\r\n") : text;
  await until(() => readClipboard(w.page), (got) => got === asWritten, `the clipboard holding the ${part}`);
  await until(() => focusedCopy(w.page), (at) => at === part, "the focus on the button pressed");
  const line = part === "title" ? "Copied the PR title." : "Copied the PR description.";
  await until(() => w.page.locator("[data-overview-live]").innerText(), (said) => said.trim() === line, "what the live line says of the copy");
}

/** Copy description puts the seed's body on the clipboard as written, reads Copied, and reads Copy description again after its moment. */
async function prCopied(w) {
  const { pr } = await w.ui.view(w.review);
  await toOverviewEnd(w);
  await copyAndRead(w, "body", pr.body);
  await w.shot();
  const m = await w.measure();
  await until(() => copyButton(w.page, "body").innerText(), (said) => said.trim() === COPY_WORDS.body, "Copy description back once its moment is over", 5000);
  need((await focusedCopy(w.page)) === "body", "the focus left the button once it read Copy description again");
  return m;
}

/** Copy title, pressed after Copy description, takes Copied from it and puts the title on the clipboard. */
async function prCopiedTitle(w) {
  const { pr } = await w.ui.view(w.review);
  await toOverviewEnd(w);
  await copyAndRead(w, "body", pr.body);
  await copyAndRead(w, "title", pr.title);
  await w.shot();
  return w.measure();
}

/** A clipboard that refuses the write leaves the button as it was and says so in a notice. */
async function prCopyFailed(w) {
  await toOverviewEnd(w);
  await w.page.evaluate(() => Object.defineProperty(navigator.clipboard, "writeText", { value: () => Promise.reject(new Error("The clipboard is in use.")) }));
  await copyButton(w.page, "body").click();
  await until(() => w.page.locator("[data-toast-title]").innerText(), (said) => said === "Couldn't copy the PR description", "the notice that the copy failed");
  await w.settled();
  need((await copyButton(w.page, "body").innerText()).trim() === COPY_WORDS.body, "Copy description reads Copied after a failed write");
  need((await copyButton(w.page, "body").getAttribute("data-copied")) === null, "Copy description is marked copied after a failed write");
  return w.measure();
}

/** The seed's writer, which a second review takes as its author too. */
const WRITER = "5a000000-0000-4000-8000-0000000000aa";
const SECOND_PR = { title: "Refresh the storefront's look", body: "Every screen draws its colours from one set of tokens.\n\nChecked with `npm test`." };
const MARKDOWN_PR = {
  title: "Refresh the storefront's look, and say what failed",
  body: [
    "Every screen draws its colours from one set of tokens, so both themes hold.",
    "- The spinner is one component.\n- A failed `get()` says which request failed.",
    "The tokens live in src/storefront/theme/tokens/generated/colour-tokens-for-every-screen-and-both-themes.ts, which the build writes.",
  ].join("\n\n"),
};
let second = null;

/**
 * A review of the demo's branch of its own, with no PR description: the seed's items that a new review takes without a
 * warning about their words, and the reading order cut to them. The scenarios on it run in order, from its empty
 * section to the description written, kept, rewritten and settled.
 */
function secondReview(w) {
  if (second !== null) return second;
  const copy = tempDir("review-reading-pr-");
  const ran = (args) => {
    const out = cliJson(w.env, args);
    need(out.result.ok, `review ${args.join(" ")}: ${JSON.stringify(out.result.error ?? out.result)}`);
    return out.result.data;
  };
  ran(["pull", w.review, "--out", copy]);
  const id = ran(["new", "--title", "Storefront look, undescribed", "--base", "main", "--tip", "ui/refresh", "--thread", WRITER, "--project", seed.repo]).review.id;
  const manifestFile = join(copy, "review.json");
  const { pr: _pr, ...manifest } = JSON.parse(readFileSync(manifestFile, "utf8"));
  let items = manifest.items;
  for (let round = 0; round < 5; round += 1) {
    const kept = new Set(items);
    writeFileSync(
      manifestFile,
      JSON.stringify({ ...manifest, review: id, items, path: manifest.path.map((g) => ({ ...g, items: g.items.filter((i) => kept.has(i)) })).filter((g) => g.items.length > 0) }, null, 2),
    );
    for (const item of manifest.items.filter((i) => !kept.has(i))) removeQuietly(join(copy, "items", item));
    const checked = cliJson(w.env, ["validate", id, "--from", copy]).result;
    const issues = checked.ok ? checked.data.warnings.filter((i) => ["over_limit", "style"].includes(i.code)) : checked.error.issues;
    const wrong = new Set(issues.flatMap((i) => /^items\/([^/]+)\//.exec(i.file ?? "")?.[1] ?? []));
    if (checked.ok && wrong.size === 0) break;
    need(wrong.size > 0, `the second review's copy is refused: ${JSON.stringify(issues)}`);
    items = items.filter((i) => !wrong.has(i));
  }
  ran(["commit", id, "--from", copy, "--thread", WRITER, "--note", "The items, with no PR description"]);
  second = { id, copy, manifestFile };
  return second;
}

/** Writes `pr` into the second review's copy, or takes it out with null, and commits it as its author. Answers the CLI's transcript. */
function commitSecond(w, pr) {
  const { id, copy, manifestFile } = secondReview(w);
  const { pr: _was, ...manifest } = JSON.parse(readFileSync(manifestFile, "utf8"));
  writeFileSync(manifestFile, JSON.stringify(pr === null ? manifest : { ...manifest, pr }, null, 2));
  const committed = cli(w.env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "The PR description"]);
  need(committed.code === 0, `review commit printed ${committed.stdout}${committed.stderr}`);
  return `$ review commit ${id} --from <copy> --thread <author>\n${committed.stdout}`;
}

/** Opens the second review from the list of reviews, as the user would, on its overview: from the Settled group once it is settled. */
async function openSecond(w, settled = false) {
  const { id } = secondReview(w);
  await w.page.locator("[data-title-home]").click();
  await w.page.locator("[data-home-row]").waitFor();
  const row = w.page.locator(`${settled ? "[data-settled-group] " : ""}[data-review-row="${id}"]`);
  await until(
    async () => {
      if (await row.isVisible()) return true;
      const closed = w.page.locator("[data-settled-group] [aria-expanded='false']");
      if (settled && (await closed.count()) > 0) await closed.first().click();
      return false;
    },
    (shown) => shown,
    "the second review's row in the list of reviews",
  );
  await row.click();
  await w.page.locator(`[data-page-scroll] [data-overview]`).waitFor();
  await until(() => w.page.locator("[data-page-scroll] [data-overview] h1").innerText(), (title) => title === "Storefront look, undescribed", "the second review's overview");
}

/** The second review, with no description: the section says none has been written, and the Tighten banner names it. */
async function noneWritten(w) {
  await openSecond(w);
  const banner = w.page.locator('[data-banner="tighten"]');
  await until(() => banner.innerText(), (said) => said.includes("This review has no PR description"), "the Tighten banner naming the PR description");
  await until(() => banner.locator("[data-tighten-why]").innerText(), (why) => why.includes("No PR description has been written"), "the banner saying why");
  await toOverviewEnd(w);
  const m = await w.measure();
  const last = lastSection(m);
  need(last.id === "pr" && last.heading === "PR description", `the last section is ${JSON.stringify(last)}`);
  const said = await prSection(w.page).locator("[data-pr-none]").innerText();
  need(said === "No PR description has been written. Tighten, above, asks the author for one.", `the empty section says ${said}`);
  need((await prSection(w.page).locator("[data-pr-copy]").count()) === 0, "the empty section offers a copy button");
  return { ...m, last };
}

/** review validate on the second review: no_pr_description with none, then over_limit with a body of 200 words, both exit 0. */
async function prValidate(w) {
  const { id, copy, manifestFile } = secondReview(w);
  const validate = (what) => {
    const out = cli(w.env, ["validate", id, "--from", copy]);
    return { ...out, text: `$ review validate ${id} --from <copy>   (${what})\n${out.stdout}${out.stderr}exit ${out.code}\n` };
  };
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  const none = validate("review.json has no pr");
  writeFileSync(manifestFile, JSON.stringify({ ...manifest, pr: { title: SECOND_PR.title, body: Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ") } }, null, 2));
  const long = validate("a body of 200 words");
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  writeFileSync(join(out, "validate.txt"), `${none.text}\n${long.text}`);
  need(none.code === 0 && none.stdout.includes("warning no_pr_description"), `with no pr, validate printed ${none.text}`);
  need(long.code === 0 && long.stdout.includes("warning over_limit") && long.stdout.includes("the PR body is 200 words") && !long.stdout.includes("no_pr_description"), `with a long body, validate printed ${long.text}`);
  await openSecond(w);
  return w.measure();
}

/** Tighten on the second review asks the author for the description. Once the author commits one and rests, the warning and the banner are gone. */
async function prTighten(w) {
  const { id, copy } = secondReview(w);
  await openSecond(w);
  const banner = w.page.locator('[data-banner="tighten"]');
  const before = w.t3.sent(WRITER).length;
  await banner.locator("[data-send-tighten]").click();
  const message = await until(() => Promise.resolve(w.t3.sent(WRITER).slice(before).find((m) => m.message.includes(`review ${id} · round`))), (m) => m !== undefined, "the tighten sent to the author", 30_000);
  const lines = message.message.split("\n");
  need(/ · tighten$/.test(lines[0]) && lines[1] === "This review has no PR description." && lines[2] === "Tighten this review: keep the reading order, and place any item it leaves out. Last, write the PR description in review.json's pr, from what the items say. Change no code.", `the tighten said ${JSON.stringify(lines.slice(0, 3))}`);
  writeFileSync(join(out, "tighten.txt"), `what the author received:\n${message.message}\n\n${commitSecond(w, SECOND_PR)}`);
  for (let i = 0; i < 5; i += 1) w.t3.finish(WRITER);
  await until(() => banner.count(), (n) => n === 0, "the Tighten banner gone once the description is written and the author rests", 30_000);
  const checked = cli(w.env, ["validate", id, "--from", copy]);
  need(checked.code === 0 && !checked.stdout.includes("no_pr_description"), `validate still warns: ${checked.stdout}`);
  await toOverviewEnd(w);
  need((await prSection(w.page).locator("[data-pr-title]").innerText()) === SECOND_PR.title, "the section shows the description the author wrote");
  return w.measure();
}

/** A commit that leaves pr out keeps the description the review has. */
async function prKept(w) {
  const { id } = secondReview(w);
  if ((await w.ui.view(id)).pr === null) commitSecond(w, SECOND_PR);
  const transcript = commitSecond(w, null);
  const { pr } = await w.ui.view(id);
  writeFileSync(join(out, "kept.txt"), `${transcript}\nthe review's pr after the commit: ${JSON.stringify(pr)}\n`);
  need(JSON.stringify(pr) === JSON.stringify(SECOND_PR), `the review's description after a commit that left it out is ${JSON.stringify(pr)}`);
  await openSecond(w);
  await toOverviewEnd(w);
  need((await prSection(w.page).locator("[data-pr-title]").innerText()) === SECOND_PR.title, "the overview no longer shows the description");
  return w.measure();
}

/** A body with a list, a code span and one long unbroken path draws its list and its code, and the page does not scroll sideways. */
async function prMarkdown(w) {
  commitSecond(w, MARKDOWN_PR);
  await openSecond(w);
  await until(() => prSection(w.page).locator("[data-pr-title]").innerText(), (title) => title === MARKDOWN_PR.title, "the rewritten description on the overview");
  await toOverviewEnd(w);
  const drawn = await prSection(w.page).locator("[data-markdown]").evaluate((el) => ({ items: el.querySelectorAll("li").length, code: [...el.querySelectorAll("code")].map((c) => c.textContent), wide: el.scrollWidth > el.clientWidth + 1 }));
  need(drawn.items === 2 && JSON.stringify(drawn.code) === JSON.stringify(["get()"]) && !drawn.wide, `the body draws ${JSON.stringify(drawn)}`);
  await copyAndRead(w, "body", MARKDOWN_PR.body);
  return w.measure();
}

/** The settled review keeps the section, and both copy buttons still work. */
async function prSettled(w) {
  const { id } = secondReview(w);
  if ((await w.ui.view(id)).pr === null) commitSecond(w, SECOND_PR);
  const { pr } = await w.ui.view(id);
  await w.ui.act(id, { kind: "settle", settled: true });
  await openSecond(w, true);
  await w.page.locator('[data-banner="settled"]').waitFor();
  await toOverviewEnd(w);
  await copyAndRead(w, "body", pr.body);
  await copyAndRead(w, "title", pr.title);
  return w.measure();
}

/** The overview's end in the light theme, 1280 wide: the section is on screen and nothing scrolls sideways. */
async function prLightNarrow(w) {
  await toOverviewEnd(w);
  const box = await prSection(w.page).boundingBox();
  const view = await w.page.locator("[data-page-scroll]").boundingBox();
  need(box !== null && box.y < view.y + view.height && box.y + box.height > view.y, "the PR description is off screen at the overview's end");
  const m = await w.measure();
  const canvas = lightPage(true);
  need(m.background === canvas, `the page's background is ${m.background}, not the light canvas ${canvas}`);
  return m;
}

/**
 * The perf probe: ten opens of the demo review from the list of reviews, each timed from the click's event to the frame
 * after the one that laid out the overview's Chapters heading. The heading sits below the fold in the window's 920 pixels,
 * so laid out is what on screen can mean here. It reads nothing new, so it runs on an older build.
 */
async function openTiming(w) {
  const samples = [];
  for (let i = 0; i < 10; i += 1) {
    await w.page.locator("[data-title-home]").click();
    const card = w.page.locator(`[data-review-card="${w.review}"] [data-card-open]`);
    await card.waitFor();
    await w.page.evaluate(() => {
      window.__opened = null;
      addEventListener(
        "click",
        (e) => {
          const look = () => {
            const r = document.querySelector('[data-page-scroll] [data-overview] [data-section="chapters"] h2')?.getBoundingClientRect();
            if (r !== undefined && r.height > 0) requestAnimationFrame(() => (window.__opened = performance.now() - e.timeStamp));
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        },
        { capture: true, once: true },
      );
    });
    await card.click();
    const ms = await (await w.page.waitForFunction(() => window.__opened, null, { timeout: 10_000 })).jsonValue();
    samples.push(Math.round(ms * 10) / 10);
    await w.settled();
  }
  console.log(`      open-timing samples ${samples.join(", ")} ms, median ${median(samples)} ms`);
  return { ...(await w.measure()), timing: { samples, median: median(samples) } };
}

// ---- Needs you: the item bar, the jump and Back, the box under a question, Dismiss ----

const needsOf = (page) => page.locator('[data-item-page] [data-section="needs"]');
const questionBox = (page) => needsOf(page).locator('[data-question="0"] [data-chain-words]');
const backButton = (page) => page.locator("[data-item-bar] [data-item-back]");
const needsChip = (page) => page.locator("[data-item-bar] [data-needs-chip]");
const shownItem = (page) => page.locator("[data-item-page]").getAttribute("data-item-page");
const caretInQuestion = (page, what) => until(() => page.evaluate(() => document.activeElement?.matches('[data-section="needs"] [data-question="0"] [data-chain-words]') === true), (ok) => ok, what);
const topIn = (el) => el.evaluate((e) => Math.round(e.getBoundingClientRect().top - document.querySelector("[data-page-scroll]").getBoundingClientRect().top));

/** Whether the item bar holds its parts whole: none outside the bar, none over another, and the count's words not cut. */
const barFits = (page) =>
  page.locator("[data-item-bar]").evaluate((bar) => {
    const box = bar.getBoundingClientRect();
    const parts = [...bar.querySelectorAll("[data-status], [data-item-back], [data-needs-chip]")].map((el) => ({ name: Object.keys(el.dataset)[0], r: el.getBoundingClientRect(), cut: el.matches("[data-needs-chip], [data-status]") && el.scrollWidth > el.clientWidth + 1 }));
    const outside = parts.filter(({ r }) => r.left < box.left - 0.5 || r.right > box.right + 0.5).map((p) => p.name);
    const over = parts.flatMap((a, i) => parts.slice(i + 1).filter((b) => a.r.left < b.r.right - 0.5 && b.r.left < a.r.right - 0.5 && a.r.top < b.r.bottom && b.r.top < a.r.bottom).map((b) => `${a.name} over ${b.name}`));
    const inView = box.top >= document.querySelector("[data-page-scroll]").getBoundingClientRect().top - box.height - 1 && box.height > 0;
    return { width: Math.round(box.width), outside, over, cut: parts.filter((p) => p.cut).map((p) => p.name), inView };
  });
const needFits = (fits, what) => need(fits.inView && fits.outside.length === 0 && fits.over.length === 0 && fits.cut.length === 0, `${what}: the item bar ${JSON.stringify(fits)}`);

/** Q from a picture the viewer shows: the caret in the box under the question, then Esc twice and Back to the picture. */
async function needsJump(w) {
  const page = w.page;
  await w.openItem(QUESTION);
  need((await backButton(page).count()) === 0, "Back shows in the item bar before any jump");
  need((await needsChip(page).innerText()) === "Needs you · 1", `the item bar's count reads ${JSON.stringify(await needsChip(page).innerText())}`);
  const picture = page.locator('[data-item-page] [data-section="shot"] [data-shot-open="0"]').first();
  await picture.click();
  await page.locator("[data-viewer='shot'] [data-side]").first().waitFor();
  await w.settled();
  await page.locator("[data-page-scroll]").evaluate((el) => el.scrollBy({ top: 160, behavior: "instant" }));
  await w.settled();
  const before = await topIn(picture);
  need(await picture.evaluate((el) => el === document.activeElement), "the picture lost the focus once the viewer opened");
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after Q");
  await w.settled();
  const landed = await keptInView(needsOf(page), "Needs you after Q");
  const label = await backButton(page).innerText();
  need(label.startsWith("Back to "), `Back in the item bar reads ${JSON.stringify(label)}`);
  const fits = await barFits(page);
  needFits(fits, "after Q with the viewer open");
  const m = await w.measure();
  await w.shot();
  await page.keyboard.type("Keep indigo for text.");
  await page.keyboard.press("Escape");
  await until(() => page.evaluate(() => document.activeElement?.matches('[data-section="needs"] [data-section-heading]') === true), (ok) => ok, "Needs you's heading after Esc in the box");
  need((await page.locator("[data-viewer]").count()) === 1, "Esc in the box closed the viewer too");
  await page.keyboard.press("Escape");
  await until(() => page.locator("[data-viewer]").count(), (n) => n === 0, "the viewer after the second Esc");
  await w.settled();
  await backButton(page).click();
  await w.settled();
  const after = await topIn(picture);
  need(Math.abs(after - before) <= 8, `Back put the picture ${after} px under the scroller's top, against ${before} px before Q`);
  need(await picture.evaluate((el) => el === document.activeElement), "the picture has no focus after Back");
  need((await backButton(page).count()) === 0, "Back stays in the item bar after it was used");
  need((await questionBox(page).inputValue()) === "Keep indigo for text.", "the words in the box under the question were lost");
  return { ...m, kept: { before, after }, landed: landed.top, label, bar: fits };
}

/** Whether two boxes share any area. */
const overlaps = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

/** Evidence's heading row: the heading whole and clear of its line, both inside the row. */
const evidenceHeadFits = (page) =>
  page.locator('[data-item-page] [data-section="evidence"] > div:first-child').evaluate((head) => {
    const box = head.getBoundingClientRect();
    const heading = head.querySelector("[data-section-heading]");
    const meta = head.querySelector("[data-section-meta]");
    const r = (el) => el.getBoundingClientRect().toJSON();
    return {
      width: Math.round(box.width),
      heading: r(heading),
      meta: meta === null ? null : r(meta),
      cut: heading.scrollWidth > heading.clientWidth + 1,
      outside: [heading, meta].filter((el) => el !== null && (el.getBoundingClientRect().left < box.left - 0.5 || el.getBoundingClientRect().right > box.right + 0.5)).map((el) => Object.keys(el.dataset)[0]),
    };
  });

/** Each row of The files: the room its path has and the path's lines, and whether what sits beside or under it overlaps it or leaves the row. */
const fileRowsFit = (page) =>
  page.locator('[data-item-page] [data-section="evidence"] [data-file]').evaluateAll((rows) =>
    rows.map((row) => {
      const head = row.firstElementChild;
      const box = head.getBoundingClientRect();
      const room = head.firstElementChild;
      const path = room.lastElementChild;
      const p = path.getBoundingClientRect();
      const parts = [...head.querySelector("[data-file-aside]").children].map((el) => el.getBoundingClientRect());
      const lineHeight = parseFloat(getComputedStyle(path).lineHeight);
      return {
        file: row.dataset.file,
        width: Math.round(room.getBoundingClientRect().width),
        row: Math.round(box.width),
        aside: Math.round(head.querySelector("[data-file-aside]").getBoundingClientRect().width),
        under: parts.every((q) => q.top >= p.bottom - 0.5),
        lines: Math.round(p.height / lineHeight),
        over: parts.some((q) => q.left < p.right - 0.5 && p.left < q.right - 0.5 && q.top < p.bottom - 0.5 && p.top < q.bottom - 0.5),
        outside: parts.some((q) => q.left < box.left - 0.5 || q.right > box.right + 0.5),
      };
    }),
  );

/** Q in a column the viewer narrows: the bar keeps its status and its count whole, and Back gives way first. Evidence's heading and its line stay apart, and each file's path keeps its room, with what shows it and Full diff under it when the row is short of room. */
async function needsNarrow(w) {
  const page = w.page;
  await w.openItem(QUESTION);
  await page.locator('[data-item-page] [data-section="shot"] [data-shot-open="0"]').first().click();
  await page.locator("[data-viewer='shot'] [data-side]").first().waitFor();
  await w.settled();
  needFits(await barFits(page), "with the viewer open");
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after Q");
  await page.keyboard.type("Keep indigo for text.");
  await w.settled();
  const fits = await barFits(page);
  needFits(fits, "after Q in a narrowed column");
  const head = await evidenceHeadFits(page);
  need(head.meta !== null && !head.cut && head.outside.length === 0 && !overlaps(head.heading, head.meta), `Evidence's heading row in a narrowed column ${JSON.stringify(head)}`);
  const files = await fileRowsFit(page);
  need(files.length > 0, "The files has no rows in a narrowed column");
  for (const row of files) need(row.width >= 160 && row.lines <= 2 && !row.over && !row.outside, `the row of ${row.file} in a narrowed column ${JSON.stringify(row)}`);
  const m = await w.measure();
  await w.shot();
  for (const [part, name] of [['[data-section="evidence"] > div:first-child', "needs-narrow-evidence"], ['[data-section="files"]', "needs-narrow-files"]]) {
    const el = page.locator(`[data-item-page] ${part}`);
    await el.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await el.screenshot({ path: join(out, `${name}.png`) });
  }
  return { ...m, bar: fits, evidence: { head: { width: head.width, wrapped: head.meta.top >= head.heading.bottom - 0.5 }, files } };
}

/** Dismiss with words in the box: one line that says the draft is kept, the count marked, and Q opening it again. */
async function needsDismiss(w) {
  const page = w.page;
  const needs = needsOf(page);
  await w.openItem(QUESTION);
  const chainsBefore = (await w.ui.item(w.review, QUESTION)).chains.length;
  await needsChip(page).click();
  await caretInQuestion(page, "the caret in the box under the question after the item bar's count");
  await page.keyboard.type("Keep indigo for text.");
  await needs.locator("[data-needs-dismiss]").click();
  await until(() => needs.getAttribute("data-needs"), (state) => state === "dismissed", "Needs you after Dismiss");
  const folded = await needs.evaluate((el) => ({
    line: el.querySelector("[data-needs-line]")?.textContent ?? null,
    draft: el.querySelector("[data-needs-draft]")?.textContent ?? null,
    show: document.activeElement === el.querySelector("[data-needs-show]"),
    boxes: el.querySelectorAll("[data-chain-words]").length,
  }));
  need(folded.draft === "Draft kept" && folded.show && folded.boxes === 0 && folded.line?.startsWith("In dark") === true, `Needs you folded reads ${JSON.stringify(folded)}`);
  const chip = [await needsChip(page).getAttribute("data-needs-chip"), await needsChip(page).getAttribute("aria-label")];
  need(chip[0] === "dismissed" && chip[1].includes(", dismissed"), `the item bar's count is ${JSON.stringify(chip)}`);
  need((await w.ui.item(w.review, QUESTION)).chains.length === chainsBefore, "Dismiss sent something");
  await w.settled();
  const fits = await barFits(page);
  needFits(fits, "with Needs you dismissed");
  const m = await w.measure();
  await w.shot();
  await w.openItem(PLAIN);
  need((await needsChip(page).count()) === 0 && (await needsOf(page).count()) === 0, "an item that asks nothing shows Needs you");
  await w.openItem(QUESTION);
  need((await needs.getAttribute("data-needs")) === "dismissed", "Needs you came back open on the item it was dismissed on");
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after Q on a dismissed card");
  const reopened = [await needs.getAttribute("data-needs"), await questionBox(page).inputValue()];
  need(reopened[0] === "open" && reopened[1] === "Keep indigo for text.", `Q opened Needs you as ${JSON.stringify(reopened)}`);
  return { ...m, folded, chip, bar: fits };
}

/**
 * The guards: Q types in a text box and does nothing with a modifier, a place Back keeps goes with its item, and a start
 * held on its way keeps its box busy across an item change, takes no second press, and shows the refusal with the words.
 */
async function needsGuards(w) {
  const page = w.page;
  await w.openItem(QUESTION);
  const foot = page.locator("[data-item-page] [data-comments-new] textarea");
  await foot.click();
  await page.keyboard.type("q");
  need((await foot.inputValue()) === "q" && (await backButton(page).count()) === 0, "Q in Comments' box went to the question");
  await foot.fill("");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+q");
  await page.keyboard.press("Alt+q");
  need((await backButton(page).count()) === 0, "Q with a modifier went to the question");

  await page.keyboard.press("q");
  await backButton(page).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("j");
  await until(() => shownItem(page), (id) => id !== QUESTION, "the next item after J");
  need((await backButton(page).count()) === 0, "Back followed the user to the next item");
  await page.keyboard.press("k");
  await until(() => shownItem(page), (id) => id === QUESTION, "the question item again after K");
  await w.settled();
  need((await backButton(page).count()) === 0, "Back came back with the item it was kept on");

  const box = questionBox(page);
  const chainsBefore = (await w.ui.item(w.review, QUESTION)).chains.length;
  const holding = await holdRoute(page, "**/v1/ui/reviews/*/chains");
  await box.click();
  await box.fill("Give charts a token of their own.");
  await box.press("Control+Enter");
  await holding.held("the answer's start, held");
  await w.openItem(PLAIN);
  await w.openItem(QUESTION);
  const busy = await box.evaluate((el) => ({ words: el.value, held: el.readOnly || el.getAttribute("aria-busy") === "true" }));
  need(busy.words === "Give charts a token of their own." && busy.held, `the box under the question after an item change, its start held: ${JSON.stringify(busy)}`);
  await box.press("Control+Enter");
  await sleep(300);
  need(holding.seen() === 1, `the window started the answer ${holding.seen()} times`);
  w.expect("the server responded with a status of 400");
  await holding.refuse();
  const reason = needsOf(page).locator('[data-question="0"] [data-chain-reason]');
  await reason.waitFor({ timeout: 10_000 });
  const refused = [await reason.innerText(), await box.inputValue()];
  need(refused[0].length > 0 && refused[1] === "Give charts a token of their own.", `the refused start reads ${JSON.stringify(refused)}`);
  await sleep(300);
  const notices = await page.locator('[data-slot="toast"]').filter({ hasText: "Give charts a token of their own." }).count();
  need(notices === 0, `${notices} notices said a refusal the box under the question shows`);
  need((await w.ui.item(w.review, QUESTION)).chains.length === chainsBefore, "a refused start left a chain");
  await w.settled();
  await w.shot();
  return { ...(await w.measure()), busy, refused };
}

/** Scrolls the page so the reading line sits `into` pixels below the top of the element `selector` finds in the item's page. */
const readAt = async (w, selector, into) => {
  await w.page.locator(`[data-item-page] ${selector}`).first().evaluate(
    (el, [line, into]) => {
      const scroller = document.querySelector("[data-page-scroll]");
      scroller.scrollBy({ top: el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - line + into, behavior: "instant" });
    },
    [OUTLINE_LINE, into],
  );
  await w.settled();
};

/** How far below the top of the element `selector` finds the reading line sits now, and whether it is inside it. */
const lineIn = (w, selector) =>
  w.page.locator(`[data-item-page] ${selector}`).first().evaluate((el, line) => {
    const box = el.getBoundingClientRect();
    const at = document.querySelector("[data-page-scroll]").getBoundingClientRect().top + line - box.top;
    return { at: Math.round(at), inside: at >= 0 && at < box.height };
  }, OUTLINE_LINE);

/**
 * Back across what happens between a jump and Back: a second Q after the user read on to What it costs keeps the newer
 * place, Q from the card itself keeps it, a file's row opened above it moves nothing, and an excerpt shut away leaves the line on
 * its file's row.
 */
async function needsBack(w) {
  const page = w.page;
  const toFile = '[data-section="evidence"] [data-file="src/theme/colors.css"]';
  const COSTS = '[data-section="risk"]';
  await w.openItem(QUESTION);
  await readAt(w, '[data-section="why"]', 30);
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after the first Q");
  const first = await backButton(page).innerText();
  need(first === "Back to Why it is done this way", `Back after the first Q reads ${JSON.stringify(first)}`);
  await w.settled();

  // Esc leaves the box under the question, where Q would type.
  await page.keyboard.press("Escape");
  await readAt(w, COSTS, 40);
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after Q from What it costs");
  await w.settled();
  const second = await backButton(page).innerText();
  need(second === "Back to What it costs", `Back after a second Q from What it costs reads ${JSON.stringify(second)}`);

  await page.keyboard.press("Escape");
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after Q where the last jump left the page");
  await w.settled();
  need((await backButton(page).innerText()) === second, "Back moved on a second Q where the last jump left the page");
  await page.keyboard.press("Escape");
  await page.locator("[data-page-scroll]").evaluate((el) => el.scrollBy({ top: 40, behavior: "instant" }));
  const onCard = await lineIn(w, '[data-section="needs"]');
  need(onCard.inside, `the reading line is off Needs you before the Q from the card: ${JSON.stringify(onCard)}`);
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after Q from the card");
  await w.settled();
  const kept = await backButton(page).innerText();
  need(kept === second, `Back after Q from Needs you itself reads ${JSON.stringify(kept)}, against ${JSON.stringify(second)}`);

  const row = page.locator(`[data-item-page] ${toFile}`);
  await row.locator("[data-file-toggle]").click();
  await until(() => row.getAttribute("data-file-row"), (state) => state === "open", "the colours file's row once opened");
  await w.settled();
  await backButton(page).click();
  await w.settled();
  const opened = await lineIn(w, COSTS);
  need(Math.abs(opened.at - 40) <= 2, `Back with a file's row opened above put the line ${opened.at} px into What it costs, against 40`);
  need((await backButton(page).count()) === 0, "Back stays in the item bar after it was used");

  await readAt(w, `${toFile} [data-excerpt]:nth-child(2)`, 30);
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after Q from an excerpt");
  await w.settled();
  await row.locator("[data-file-toggle]").click();
  await until(() => row.getAttribute("data-file-row"), (state) => state === "shut", "the colours file's row once shut");
  await w.settled();
  await backButton(page).click();
  await w.settled();
  const shut = await lineIn(w, toFile);
  need(shut.inside, `Back with the excerpt's row shut left the line off the row: ${JSON.stringify(shut)}`);

  await row.locator("[data-file-toggle]").click();
  await until(() => row.getAttribute("data-file-row"), (state) => state === "open", "the colours file's row open for the excerpt");
  await readAt(w, `${toFile} [data-excerpt]:nth-child(2)`, 30);
  await page.keyboard.press("q");
  await caretInQuestion(page, "the caret in the box under the question after Q from the excerpt again");
  await w.settled();
  await row.locator("[data-file-toggle]").click();
  await until(() => row.getAttribute("data-file-row"), (state) => state === "shut", "the colours file's row shut again");
  await row.locator("[data-file-toggle]").click();
  await until(() => row.getAttribute("data-file-row"), (state) => state === "open", "the colours file's row open again");
  await w.settled();
  await backButton(page).click();
  await w.settled();
  const reopened = await lineIn(w, `${toFile} [data-excerpt]:nth-child(2)`);
  need(Math.abs(reopened.at - 30) <= 2, `Back with the row shut and opened again put the line ${reopened.at} px into the excerpt, against 30`);
  await row.locator("[data-file-toggle]").click();
  await w.settled();
  await w.shot();
  return { ...(await w.measure()), back: { first, second, kept, opened: opened.at, shut: shut.at, reopened: reopened.at } };
}

/**
 * A refused answer whose box is gone by then: dismissed while its start is held, or left on another item. A notice says
 * the refusal with the words at once, and the box shows the reason and the words on return, until the user changes them.
 */
async function needsRefusedAway(w) {
  const page = w.page;
  const needs = needsOf(page);
  const box = questionBox(page);
  const reason = needs.locator('[data-question="0"] [data-chain-reason]');
  const words = ["Words refused while Needs you is dismissed.", "Words refused while another item shows."];
  const noticeOf = (text) => page.locator('[data-slot="toast"]').filter({ hasText: text });
  await w.openItem(QUESTION);
  const chainsBefore = (await w.ui.item(w.review, QUESTION)).chains.length;

  const dismissed = await holdRoute(page, "**/v1/ui/reviews/*/chains");
  await needsChip(page).click();
  await caretInQuestion(page, "the caret in the box under the question");
  await box.fill(words[0]);
  await box.press("Control+Enter");
  await dismissed.held("the answer's start, held");
  await needs.locator("[data-needs-dismiss]").click();
  await until(() => needs.getAttribute("data-needs"), (state) => state === "dismissed", "Needs you after Dismiss");
  w.expect("the server responded with a status of 400");
  await dismissed.refuse();
  await noticeOf(words[0]).waitFor({ timeout: 5000 }).catch(() => {
    throw new Failed("no notice says the refusal that landed while Needs you was dismissed");
  });
  const said = await noticeOf(words[0]).innerText();
  await w.settled();
  await w.shot();
  await needs.locator("[data-needs-show]").click();
  await reason.waitFor({ timeout: 5000 });
  const shown = [await reason.innerText(), await box.inputValue()];
  need(shown[1] === words[0] && said.includes(shown[0].split(". ").slice(1).join(". ")), `shown again, the box reads ${JSON.stringify(shown)} against the notice ${JSON.stringify(said)}`);
  await box.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" More.");
  await until(() => reason.count(), (n) => n === 0, "the reason once the words changed");

  const away = await holdRoute(page, "**/v1/ui/reviews/*/chains");
  await box.fill(words[1]);
  await box.press("Control+Enter");
  await away.held("the second answer's start, held");
  await w.openItem(PLAIN);
  await away.refuse();
  await noticeOf(words[1]).waitFor({ timeout: 5000 }).catch(() => {
    throw new Failed("no notice says the refusal that landed while another item showed");
  });
  await w.openItem(QUESTION);
  await reason.waitFor({ timeout: 5000 });
  const back = [await reason.innerText(), await box.inputValue(), await box.evaluate((el) => el.readOnly)];
  need(back[0].length > 0 && back[1] === words[1] && !back[2], `back on the item, the box reads ${JSON.stringify(back)}`);
  await box.fill("");
  await until(() => reason.count(), (n) => n === 0, "the reason once the words were cleared");
  need((await w.ui.item(w.review, QUESTION)).chains.length === chainsBefore, "a refused start left a chain");
  return { ...(await w.measure()), notice: said, shown, back };
}

/**
 * The walk, in the order it runs. A row is a scenario: the screenshot's name, the reading rules it is held to, the window
 * it runs in when that differs from the user's, and the function that drives the page there and returns its measures.
 * The function throws when the scenario's own check fails.
 *
 * Every scenario shares one server, which keeps the open folds, the approvals and the comments. So a scenario that opens
 * a fold or comments comes after every scenario that reads its item, and the timing runs before them all. The keys come
 * before the comments and dives too, which leave A no unreviewed item to land on. The conversation's lanes build on one
 * another, on the plain item from request to approve and on the item with nothing to show from ask-answered to discuss,
 * so `--only` runs one of them alone only where it starts its own chain. The section-gone scenario commits the question
 * item again without one of its sections, so it runs after every other on that item. Retry sends the open round, which
 * folds every request waiting there to its marker, so it runs after the rest on the demo review. The PR description's
 * scenarios from none-written on build on one review of their own, which they make and settle, and only they read it.
 */
const SCENARIOS = [
  { slug: "question-first-screen", rules: ITEM_RULES, run: questionFirstScreen },
  { slug: "question-item", rules: ITEM_RULES, run: questionItem },
  { slug: "plain-item", rules: [...ITEM_RULES, "why"], run: plainItem },
  { slug: "no-picture-item", rules: [...ITEM_RULES, "why"], run: noPictureItem },
  { slug: "no-evidence", rules: ITEM_RULES, run: noEvidence },
  { slug: "old-item", rules: ["line", "sizes", "sideways"], run: oldItem },
  { slug: "light", rules: ITEM_RULES, scheme: "light", run: light },
  { slug: "narrow", rules: ITEM_RULES, width: 1280, run: narrow },
  { slug: "needs-jump", rules: ["sideways"], run: needsJump },
  { slug: "needs-narrow", rules: ["sideways"], width: 1100, run: needsNarrow },
  { slug: "needs-dismiss", rules: ["sideways"], scheme: "light", width: 1280, run: needsDismiss },
  { slug: "needs-guards", rules: ["sideways"], run: needsGuards },
  { slug: "needs-back", rules: ["sideways"], run: needsBack },
  { slug: "needs-refused-away", rules: ["sideways"], run: needsRefusedAway },
  { slug: "question-sections", rules: ["sizes", "sideways"], run: questionSections },
  { slug: "costs", rules: ["sizes", "sideways"], run: costs },
  { slug: "own-words", rules: ["sizes", "sideways"], run: ownWords },
  { slug: "from-fields", rules: ["sizes", "sideways"], run: fromFields },
  { slug: "no-sections", rules: ["sizes", "sideways"], run: noSections },
  { slug: "same-kind", rules: ["sizes", "sideways"], run: sameKind },
  { slug: "overview-end", rules: ["sideways"], run: overviewEnd },
  { slug: "keys-light", rules: ["sideways"], scheme: "light", run: keysLight },
  { slug: "panel", rules: ["sideways"], run: panel },
  { slug: "panel-shot", rules: ["sideways"], run: panelShot },
  { slug: "panel-light", rules: ["sideways"], scheme: "light", width: 1280, run: panelLight },
  { slug: "comments", rules: ["sideways"], run: comments },
  { slug: "comment-on-why", rules: ["sideways"], run: commentOnWhy },
  { slug: "comment-in-row", rules: ["sideways"], run: commentInRow },
  { slug: "comment-on-section", rules: ["sideways"], run: commentOnSection },
  { slug: "dive-in-steps", rules: ["sideways"], run: diveInSteps },
  { slug: "old-anchors", rules: ["sideways"], run: oldAnchors },
  { slug: "dive-context", rules: ["sideways"], run: diveContext },
  { slug: "ask-answered", rules: ["sideways"], run: askAnswered },
  { slug: "discuss", rules: ["sideways"], run: discussLane },
  { slug: "request", rules: ["sideways"], run: requestLane },
  { slug: "asking", rules: ["sideways"], run: askingLane },
  { slug: "interleaved", rules: ["sideways"], run: interleavedLane },
  { slug: "reply-drafts", rules: ["sideways"], run: replyDrafts },
  { slug: "approve", rules: ["sideways"], run: approveLane },
  { slug: "held-sends", rules: ["sideways"], run: heldSends },
  { slug: "overview-and-card", rules: ["sideways"], run: overviewAndCard },
  { slug: "caret-panel-light", rules: ["sideways"], scheme: "light", run: caretPanelLight },
  { slug: "comment-timing", rules: ["sideways"], run: commentTiming },
  { slug: "section-gone", rules: ["sideways"], run: sectionGone },
  { slug: "retry", rules: ["sideways"], run: retryLane },
  { slug: "copied", rules: ["sideways"], clipboard: true, run: prCopied },
  { slug: "copied-title", rules: ["sideways"], clipboard: true, run: prCopiedTitle },
  { slug: "copy-failed", rules: ["sideways"], clipboard: true, run: prCopyFailed },
  { slug: "light-narrow", rules: ["sideways"], scheme: "light", width: 1280, run: prLightNarrow },
  { slug: "open-timing", rules: ["sideways"], run: openTiming },
  { slug: "none-written", rules: ["sideways"], run: noneWritten },
  { slug: "validate", rules: ["sideways"], run: prValidate },
  { slug: "tighten", rules: ["sideways"], run: prTighten },
  { slug: "kept", rules: ["sideways"], run: prKept },
  { slug: "markdown", rules: ["sideways"], clipboard: true, run: prMarkdown },
  { slug: "settled", rules: ["sideways"], clipboard: true, run: prSettled },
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
    // The state banners above an item's head keep the 13 px text of the kit's callout, a sixth size on the page. They are
    // not the item's reading, so their words count and their size does not.
    const BANNER = "[data-banner]";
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
      texts.push({ top: r.top, bottom: r.bottom, px: parseFloat(getComputedStyle(node.parentElement).fontSize), words: text.split(/\s+/).length, banner: node.parentElement.closest(BANNER) !== null });
    }

    /** A paragraph's characters as the page lays them out, with its size and width, or null when the page has none. */
    const laidOut = (paragraph) => {
      if (paragraph === null) return null;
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
      return { chars, px: parseFloat(getComputedStyle(paragraph).fontSize), widthPx: Math.round(paragraph.getBoundingClientRect().width) };
    };
    const firstParagraph = laidOut(root.querySelector("[data-item-summary]"));
    const why = laidOut(root.querySelector("[data-item-why]:not([data-no-why])"));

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
    const pair = root.querySelector("[data-shot-pair]")?.getBoundingClientRect() ?? null;
    return {
      window: { width: innerWidth, height: innerHeight },
      view: { top: view.top, bottom: view.bottom, width: Math.round(view.width), height: Math.round(view.height), scrollTop: Math.round(scroller.scrollTop), scrollHeight: scroller.scrollHeight },
      column: Math.round(root.getBoundingClientRect().width),
      blocks,
      texts,
      firstParagraph,
      why,
      sideways: scroller.scrollWidth > scroller.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      viewer: viewer === null ? null : { kind: viewer.dataset.viewer, width: Math.round(viewer.getBoundingClientRect().width) },
      // The first screenshot pair, from the view's top, and how much of it the first screen shows.
      pair: pair === null ? null : { top: Math.round(pair.top - view.top), bottom: Math.round(pair.bottom - view.top), width: Math.round(pair.width), shown: Math.max(0, Math.min(1, (view.bottom - pair.top) / pair.height)) },
      background: getComputedStyle(document.querySelector("[data-review-page]")).backgroundColor,
      comments: [...root.querySelectorAll("[data-comments-list] [data-chain-card]")].map((card) => ({ chain: Number(card.dataset.chainCard), state: card.querySelector("[data-chain-state]")?.textContent ?? null })),
    };
  });

/** What the page shows now, as reading.json records it. */
async function measure(page) {
  const { texts, firstParagraph, why, view, ...rest } = await collect(page);
  const screen = screenOf(texts, view);
  const read = screenOf(
    texts.filter((text) => !text.banner),
    view,
  );
  const lined = (p) => (p === null ? null : { px: p.px, widthPx: p.widthPx, lines: linesOf(p.chars).map((line) => line.length) });
  return {
    ...rest,
    view: { width: view.width, height: view.height, scrollTop: view.scrollTop, scrollHeight: view.scrollHeight },
    firstParagraph: lined(firstParagraph),
    why: lined(why),
    wordsInView: screen.words,
    sizes: read.sizes,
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
const seeded = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(app, "scripts", app === root ? "legacy-seed.mjs" : "seed-demo.mjs"), "--no-open"], { cwd: app, encoding: "utf8" });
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

const ui = uiClient(server);
const t3 = fakeT3(seed.state);
const env = runEnv(seed.home, seed.state);

/**
 * A page of its own for one scenario, opened on the review's overview. `file` is where its screenshot goes, which a
 * scenario can take itself with `shot` when the moment to keep is before its last step. A line the window logs fails the
 * scenario, unless the scenario said with `expect` that it causes a line with those words.
 */
async function openWalk(row, file = null) {
  const context = await browser.newContext({
    viewport: { width: row.width ?? WINDOW.width, height: WINDOW.height },
    deviceScaleFactor: WINDOW.scale,
    colorScheme: row.scheme ?? WINDOW.scheme,
    permissions: row.clipboard === true ? ["clipboard-read", "clipboard-write"] : [],
  });
  const page = await context.newPage();
  const logged = [];
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && logged.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logged.push(`threw: ${String(e)}`));
  await page.goto(server.url);
  const toReview = async (startOnOverview = false) => {
    await page.locator(`[data-review-card="${seed.review}"] [data-card-open]`).click({ timeout: 30_000 });
    // A new browser context can still resume the last page saved by the server.
    const overview = page.locator("[data-page-scroll] [data-overview]");
    await page.locator("[data-review-page]").first().waitFor();
    if (startOnOverview) {
      const entry = page.locator("[data-overview-entry]");
      if (await entry.getAttribute("aria-current") !== "page") await entry.click();
      await overview.waitFor();
    }
  };
  await toReview(true);
  // Loads the window again from the server's URL, since the token the page was opened with is spent once it is read. The
  // window opens on the review it last showed, or on the list of reviews.
  const reload = async () => {
    await page.goto(server.url);
    const card = page.locator(`[data-review-card="${seed.review}"] [data-card-open]`);
    await card.or(page.locator("[data-page-scroll] [data-overview], [data-item-page] h1")).first().waitFor({ timeout: 30_000 });
    if (await card.isVisible()) await toReview();
  };
  const opened = { context, page, logged, shot: false, expected: [] };
  const shot = async () => {
    await page.screenshot({ path: file });
    opened.shot = true;
  };
  opened.walk = { page, ui, t3, env, review: seed.review, openItem: (id) => openItem(page, id), measure: () => measure(page), settled: () => settled(page), shot, reload, expect: (line) => opened.expected.push(line) };
  return opened;
}

try {
  if (only === null || only.includes(TIMING)) {
    let opened = null;
    try {
      opened = await openWalk({});
      const { items } = await ui.view(seed.review);
      const samples = await timeNext(opened.page, items.length);
      const threw = opened.logged.filter((line) => !line.startsWith("warning"));
      need(threw.length === 0, `the window logged ${[...new Set(threw)].join(" | ")}`);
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
      opened = await openWalk(row, file);
      const measures = await row.run(opened.walk);
      if (!opened.shot) await opened.page.screenshot({ path: file });
      const threw = opened.logged.filter((line) => !line.startsWith("warning") && !opened.expected.some((part) => line.includes(part)));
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
  if (second !== null) removeQuietly(second.copy);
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
console.log(`VERIFIED${assert ? "" : ", with the reading rules reported and not asserted (--report)"}`);
