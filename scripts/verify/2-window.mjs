// npm run verify:2 — the Electron app, on a temp home, against its real server, a real git repo and the fake T3.
// It seeds the demo review, opens the window, takes the review's reading order away and gives it one, reads the
// sidebar in that order, and reads the offer to tighten a review. It reads an item's blocks, its file rows and the
// rows of Also on file, opens one row and finds it open on the next item and after a reload, opens a screenshot and a
// diff, reads a chapter, a title and a screenshot whose words name code, and a shut row's button as a screen reader
// hears it, reads the verdict bar's buttons, commits on the branch of the thread the seed started from an item
// and merges it the way an agent would, and approves. It dives deeper from a selection, with the steps in dives.mjs,
// comments, with the steps in chains.mjs, and sends a round of requests to the review's author, with the steps in
// rounds.mjs, asks in chains, with the steps in asks.mjs, and discusses chains in disposable T3 threads, with the
// steps in discuss.mjs, comments on the whole review and sends a sync and a tighten, with the steps in chores.mjs,
// lists a review's comments on the Comments page, with the steps in comments.mjs, and reads once that T3 gave a
// thread a worktree it did not ask for, with the notice standing through a step that raises its own. A thread an
// earlier version started to cover new files still shows its line, and Retry starts it. Then it settles the review
// from its card, reads it settled, brings it back, settles it again from its overview and deletes it, and last has a
// card suggest settling a review whose tip the base holds. Screenshots go to test-results/verify-2/.
// It prints VERIFIED, or exits non-zero with what failed. Any error or warning the window logs fails it.
import { buildLegacy } from "../lib/legacyBuild.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { fakeT3 } from "../../test/fake-t3/control.mjs";
import { askSteps, settledAsks } from "./asks.mjs";
import { chainSteps, settledChains } from "./chains.mjs";
import { commentSteps } from "./comments.mjs";
import { choreSteps } from "./chores.mjs";
import { DISCUSS_ITEM, discussSteps, settledDiscuss } from "./discuss.mjs";
import { diveSteps, settledDives } from "./dives.mjs";
import { roundSteps, settledRounds } from "./rounds.mjs";
import { cli, cliJson, commitOnBranch, git, OLD_START_ERROR, readJson, removeQuietly, requireBuilt, root, runEnv, storeOldThread, tempDir, write } from "../lib/harness.mjs";

requireBuilt("dist/cli/main.js", "dist/server/headless.js", "dist/electron/main.cjs", "dist/renderer/index.html");
await buildLegacy({ electron: true });
const out = join(root, "test-results", "verify-2");
mkdirSync(out, { recursive: true });

const seeded = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "scripts", "legacy-seed.mjs"), "--no-open"], { encoding: "utf8" });
const line = /^SEED (.+)$/m.exec(seeded.stdout ?? "");
if (seeded.status !== 0 || line === null) {
  console.error(`the seed failed (exit ${seeded.status}):\n${seeded.stdout}${seeded.stderr}`);
  process.exit(1);
}
const seed = JSON.parse(line[1]);
const env = runEnv(seed.home, seed.state);
const t3 = fakeT3(seed.state);

const problems = [];
/**
 * Errors a step expects the window to log, such as the browser's note of a refusal the server answers with a 400. Each
 * is `{ status, route, what }`: an error whose request matches `route` and that names `status` passes, once. One that never
 * came fails the run.
 */
const expectedLogs = [];
let step = "starting the app";
const app = await electron.launch({ args: [join(root, "dist/legacy/electron/main.cjs")], env: { ...env, REVIEW_APP: "" }, cwd: root });
let failed = null;
try {
  const page = await app.firstWindow();
  // The window opens under the user's own cursor. A real move would shift the page's hover from where the script put it, so
  // the window takes no OS mouse input; the script's input comes through DevTools, not the OS.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
  page.on("console", (m) => {
    if (m.type() !== "error" && m.type() !== "warning") return;
    const known = m.type() === "error" ? expectedLogs.findIndex((want) => want.route.test(m.location().url) && m.text().includes(`status of ${want.status}`)) : -1;
    if (known === -1) problems.push(`the window logged: ${m.text()}${m.location().url ? ` (${m.location().url})` : ""}`);
    else expectedLogs.splice(known, 1);
  });
  page.on("pageerror", (e) => problems.push(`the window threw: ${String(e)}`));
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const say = (text) => {
    step = text;
    console.log(`ok    ${text}`);
  };
  const openItem = async (id) => {
    const row = page.locator(`[data-item-row="${id}"]`);
    if (!(await row.isVisible().catch(() => false))) {
      for (const label of await page.locator("[data-chapter-label], [data-path-group-label]").all()) {
      // One group is open at a time, so each is opened in turn until the row shows.
      if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
      if (await row.isVisible().catch(() => false)) break;
    }
    }
    await row.click();
    await page.locator(`[data-item-page="${id}"]`).waitFor();
  };
  /** Every picture in `scope` has loaded with pixels: the bearer fetch, the object URL and the CSP all held. */
  const drawn = async (scope, what) => {
    await page.waitForFunction(
      (selector) => {
        const images = [...document.querySelectorAll(`${selector} img`)];
        return images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0);
      },
      scope,
      { timeout: 10_000 },
    ).catch(() => {
      throw new Error(`${what} didn't draw`);
    });
  };

  step = "the home page listing the seeded review";
  await page.locator(`[data-review-card="${seed.review}"]`).waitFor({ timeout: 20_000 });
  await shot("1-home");
  say("home lists the seeded review");

  const card = page.locator(`[data-review-card="${seed.review}"]`);
  await card.locator("[data-card-threads]").waitFor();
  const cardThreads = `${await card.locator("[data-card-failed]").innerText()} · ${await card.locator("[data-card-threads]").innerText()}`;
  if (cardThreads !== "1 thread couldn't start · 5 threads open") throw new Error(`the card says "${cardThreads}"`);
  say("the card counts the threads that started, and the start that failed apart from them");

  if (await page.locator("[data-slot=sidebar], [data-sidebar=trigger]").count()) throw new Error("Home still shows a sidebar");
  if (await page.locator("[data-new-review]").count() !== 1) throw new Error("Home should have one New review action");
  if (await card.locator("[data-card-open]").innerText() !== "Storefront UI refresh") throw new Error("the Home row lost the review title");
  if (!/^(now|\d+[mhd])$/.test(await card.locator("[data-card-age]").innerText())) throw new Error("the Home row lost the review age");
  if (await card.locator('[data-status-mark="failed"]').count() !== 1) throw new Error("the Home row has no mark for the failed start");
  say("Home shows one list with the review's title, age and failed start");

  await card.locator("[data-card-open]").click();
  await page.locator("[data-overview]").first().waitFor();
  await page.locator('[data-section="progress"]').waitFor();
  await shot("2-overview");
  say("the overview shows the review's numbers");

  const same = (got, want, what) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}`);
  };
  /** What the one element under `scope` whose whole text is `text` draws as code. Words that keep a backtick find none. */
  const codeIn = async (scope, text, what) => {
    const found = scope.getByText(text, { exact: true });
    if ((await found.count()) !== 1) throw new Error(`${what} reads ${JSON.stringify(await scope.innerText())}, with no "${text}"`);
    return found.locator("code").allInnerTexts();
  };

  step = "a chapter whose title and blurb name code";
  const chapterCard = page.locator('[data-overview] [data-chapter-card="2"]');
  same(await codeIn(chapterCard, "When get() fails", "the chapter's card"), [], "the code in a chapter card's title");
  same(await codeIn(chapterCard, "What a screen shows while it loads, when get() fails, and how often it tries again.", "the chapter's card"), ["get()"], "the code in a chapter card's blurb");
  same(await codeIn(page.locator('[data-chapter="2"] [data-chapter-label]'), "When get() fails", "the chapter's row in the sidebar"), [], "the code in a chapter row's title");
  say("a chapter's title is one plain line on its card and in the sidebar, and its blurb draws what sits between backticks as code");

  step = "what a chapter's card counts";
  /** What each chapter's card counts under its meter, in chapter order. A chapter still to come has no such line. */
  const chapterCounts = () => page.locator("[data-overview] [data-chapter-count]").allInnerTexts();
  same(await chapterCounts(), ["1 of 4 approved · 2 in a thread · 1 changed · 6 files", "0 of 4 approved · 3 in a thread · 7 files"], "what the chapter cards count while git is read");
  say("a chapter's card counts its items and its files while git is read");

  const listed = page.locator('[data-overview] [data-section="threads"] [data-thread]');
  await listed.first().waitFor();
  if ((await listed.count()) !== 6) throw new Error(`the overview lists ${await listed.count()} threads, not 6`);
  await page.locator('[data-overview] [data-thread-purpose="generate"]').waitFor();
  const aheadLine = await listed.filter({ has: page.locator('[data-thread-item="retry-with-backoff"]') }).locator("[data-thread-line]").innerText();
  if (!/^owns changes on branch review\/r_\w+\/retry-with-backoff-\d+ · 1 commit ahead of ui\/refresh$/.test(aheadLine)) throw new Error(`the overview's line reads "${aheadLine}"`);
  const writer = listed.filter({ has: page.locator('[data-thread-purpose="generate"]') });
  const writerLine = await writer.locator("[data-thread-line]").innerText();
  if (writerLine !== 'Thread "Write the review: Storefront UI refresh" works on ui/refresh') throw new Error(`the writer's line reads "${writerLine}"`);
  const writerLink = await writer.locator("[data-open-thread]").getAttribute("href");
  if (!/^https:\/\/app\.t3\.codes\/threads\/fake\/[0-9a-f-]+$/.test(writerLink ?? "")) throw new Error(`the writer's Open in T3 goes to ${writerLink}`);
  await page.locator('[data-overview] [data-section="threads"]').scrollIntoViewIfNeeded();
  await shot("3-overview-threads");
  say("the overview lists each open thread under its item or purpose, and the thread an agent attached opens in T3");

  // ---- a reading order, and the thread that tightens a review ----
  const inOrder = page.getByRole("switch", { name: "In order" });
  const NO_ORDER = "This review has no reading order yet";
  /** Commits `path` as the review's reading order the way an agent does: a pull, an edit of review.json and a commit. */
  const commitPath = (path, as = env) => {
    const copy = tempDir("review-verify-order-");
    try {
      const pulled = cliJson(as, ["pull", seed.review, "--out", copy]);
      if (!pulled.result.ok) throw new Error(`review pull: ${JSON.stringify(pulled.result)}`);
      writeFileSync(join(copy, "review.json"), JSON.stringify({ ...readJson(join(copy, "review.json")), path }, null, 2));
      const wrote = cliJson(as, ["commit", seed.review, "--from", copy]);
      if (!wrote.result.ok) throw new Error(`review commit: ${JSON.stringify(wrote.result)}`);
      return wrote.result.data;
    } finally {
      removeQuietly(copy);
    }
  };
  /** Waits until `read` gives `want`, since the window hears of an agent's commit a moment after it lands. */
  const reads = async (read, want, what) => {
    const deadline = Date.now() + 10_000;
    let got = await read();
    while (got !== want && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      got = await read();
    }
    if (got !== want) throw new Error(`${what} reads ${JSON.stringify(got)}`);
  };
  /** Each group of the reading order as its row says it: its place, its why, and how many of its items are approved. */
  const pathGroups = () =>
    page.locator("[data-path-group]").evaluateAll((rows) => rows.map((row) => [row.getAttribute("data-path-group"), row.querySelector("[data-group-title]")?.textContent, row.querySelector('[data-slot="count"]')?.textContent]));
  /** The items under one group, which this opens. */
  const groupItems = async (n) => {
    const label = page.locator(`[data-path-group="${n}"] [data-path-group-label]`);
    if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
    const rows = page.locator(`[data-path-group-items="${n}"] [data-item-row]`);
    await rows.first().waitFor();
    return rows.evaluateAll((all) => all.map((row) => row.getAttribute("data-item-row")));
  };
  const offer = page.locator('[data-overview] [data-banner="tighten"]');
  const offered = () => offer.locator("p[data-callout-tone]").innerText();

  step = "In order on a review with no reading order";
  same([await inOrder.getAttribute("aria-checked"), await inOrder.getAttribute("aria-disabled")], ["false", null], "the switch on the seeded review, which has a reading order");
  // An agent takes the reading order away, which an empty path does.
  if (commitPath([]).path !== true) throw new Error("a commit with an empty path left the reading order as it was");
  const blocked = page.locator("[data-in-order-blocked]");
  await blocked.waitFor({ timeout: 10_000 });
  same([await inOrder.getAttribute("aria-checked"), await inOrder.getAttribute("aria-disabled"), await page.locator("[data-chapters]").count()], ["false", "true", 1], "the switch with no reading order");
  const describedBy = await inOrder.getAttribute("aria-describedby");
  const description = describedBy === null ? null : await page.locator(`[id="${describedBy}"]`).textContent();
  if (description !== NO_ORDER) throw new Error(`the switch is described as ${JSON.stringify(description)}`);
  await blocked.hover();
  const hint = page.locator('[data-slot="tooltip-content"]');
  await hint.waitFor();
  if ((await hint.innerText()) !== NO_ORDER) throw new Error(`the switch's hint reads "${await hint.innerText()}"`);
  await shot("3d-no-reading-order");
  await page.mouse.move(0, 0);
  await hint.waitFor({ state: "detached" });
  say("with no reading order the In order switch is off and disabled, and says why in a hint and in its description");

  step = "the offer to tighten the review";
  await reads(offered, "2 items need tightening, and there is no reading order", "the offer to tighten");
  same(
    await offer.locator("[data-tighten-wait]").innerText(),
    "The author is still writing this review, and writes the reading order and the PR description last. If it is still at work, let it finish before you tighten.",
    "what the offer says of the thread that writes the review",
  );
  same(
    [await offer.getAttribute("data-tighten"), await offer.locator("[data-tighten-why]").innerText(), await offer.locator("[data-send-tighten]").innerText()],
    [
      "offered",
      "Some items run past the length limits or use words the review's writing rules ban, and nothing says what order to read them in. Tighten asks the author to rewrite those items and write the order.",
      "Tighten",
    ],
    "the offer to tighten a review with long items and no reading order",
  );
  await offer.scrollIntoViewIfNeeded();
  await shot("3e-tighten-offered");
  say("the overview's banner says what is wrong with a review with long items and no reading order, and offers Tighten");

  step = "In order once the review has a reading order";
  // The author writes the reading order, and leaves one item out of it.
  const author = writerLink.split("/").at(-1);
  const order = [
    { why: "Same failed-request path", items: ["dashboard-loading-and-failure", "retry-with-backoff", "errors-say-what-failed"] },
    { why: "Tokens the rest uses", items: ["colour-tokens", "spinner-busy-state"] },
    { why: "Components built on them", items: ["card-own-header", "button-two-sizes"] },
  ];
  const ordered = commitPath(order, { ...env, T3CODE_THREAD_ID: author });
  same(
    ordered.warnings.filter((w) => w.code === "unplaced_item").map((w) => w.message),
    ["no group of the reading order names toast-becomes-notice; add it to a group of review.json's path"],
    "the commit's warning about the item its path leaves out",
  );
  await blocked.waitFor({ state: "detached", timeout: 10_000 });
  same([await inOrder.getAttribute("aria-checked"), await inOrder.getAttribute("aria-disabled"), await page.locator("[data-chapters]").count()], ["false", null, 1], "the switch once the review has a reading order");
  await reads(offered, "2 items need tightening", "the offer to tighten once there is a reading order");
  await inOrder.click();
  await page.locator("[data-path-groups]").waitFor();
  same(
    [await inOrder.getAttribute("aria-checked"), await page.locator("[data-chapters]").count(), ...(await pathGroups())],
    ["true", 0, ["1", "Same failed-request path", "0/3"], ["2", "Tokens the rest uses", "1/2"], ["3", "Components built on them", "0/2"], ["unplaced", "Not placed yet", "0/1"]],
    "the sidebar with In order on",
  );
  same(
    [await groupItems(1), await groupItems(2), await groupItems(3), await groupItems("unplaced")],
    [["dashboard-loading-and-failure", "retry-with-backoff", "errors-say-what-failed"], ["colour-tokens", "spinner-busy-state"], ["card-own-header", "button-two-sizes"], ["toast-becomes-notice"]],
    "the items under each group",
  );
  await shot("3f-in-order");
  say("once an agent commits a reading order the switch turns on, and the sidebar lists its groups by their why, with the item no group names under Not placed yet");

  step = "J, K and Next unreviewed with In order on";
  await openItem("errors-say-what-failed");
  // The next item in the reading order opens the next group. In the review's own order it would be toast-becomes-notice.
  await page.keyboard.press("j");
  const boundary = page.locator("[data-review-status]");
  await boundary.waitFor();
  if (!(await boundary.innerText()).includes("Tokens the rest uses")) throw new Error("The checkpoint omits the next reading group");
  await boundary.getByRole("button", { name: "Continue", exact: true }).click();
  await page.locator('[data-item-page="colour-tokens"]').waitFor();
  await page.locator('[data-path-group-items="2"] [data-item-row="colour-tokens"][aria-current="true"]').waitFor();
  await page.keyboard.press("k");
  await page.locator('[data-item-page="errors-say-what-failed"]').waitFor();
  // From here the next item the user hasn't reviewed is button-two-sizes by the reading order, and toast-becomes-notice without it.
  await openItem("retry-with-backoff");
  await page.keyboard.press("n");
  await page.locator('[data-item-page="button-two-sizes"]').waitFor();
  await page.locator('[data-path-group-items="3"] [data-item-row="button-two-sizes"][aria-current="true"]').waitFor();
  await shot("3g-in-order-item");
  say("with In order on, J, K and Next unreviewed follow the reading order, and the sidebar opens the group they land in");

  step = "In order after a reload";
  await page.reload();
  await page.locator(`[data-review-card="${seed.review}"] [data-card-open]`).click();
  await page.locator("[data-path-groups]").waitFor({ timeout: 10_000 });
  same([await inOrder.getAttribute("aria-checked"), ...(await pathGroups()).map(([, why]) => why)], ["true", "Same failed-request path", "Tokens the rest uses", "Components built on them", "Not placed yet"], "the sidebar after a reload");
  await inOrder.click();
  await page.locator("[data-chapters]").waitFor();
  same([await inOrder.getAttribute("aria-checked"), await page.locator("[data-path-group]").count()], ["false", 0], "the sidebar with In order off again");
  say("the choice to read in order outlasts a reload, and turning it off brings the chapters back");

  /** The threads block at the foot of the item on the page. */
  const foot = page.locator('[data-item-page] [data-section="threads"]');
  const lineText = (phase) => foot.locator(`[data-thread][data-phase="${phase}"] [data-thread-line]`).first().innerText();

  // ---- an item reads top down ----
  const itemPage = page.locator("[data-item-page]");
  const section = (id) => itemPage.locator(`[data-section="${id}"]`);
  /** The sections the page shows, top to bottom. */
  const sections = () => itemPage.locator("[data-section]").evaluateAll((all) => all.map((el) => el.getAttribute("data-section")));
  /** Each fold on the page: its id, whether it is open, and the preview its row shows. */
  const folds = () => itemPage.locator("[data-section][data-fold]").evaluateAll((all) => all.map((el) => [el.getAttribute("data-section"), el.getAttribute("data-fold"), el.querySelector("[data-fold-preview]")?.textContent ?? null]));
  const toggle = (id) => section(id).locator("[data-fold-toggle]").click();
  // Chromium's own accessibility tree, which is what a screen reader is told of a control.
  const ax = await page.context().newCDPSession(page);
  /** The buttons the accessibility tree names exactly `name`: for each, whether it is expanded, and its description. */
  const buttonsNamed = async (name) => {
    const { root: doc } = await ax.send("DOM.getDocument", { depth: 0 });
    const { nodes } = await ax.send("Accessibility.queryAXTree", { nodeId: doc.nodeId, role: "button", accessibleName: name });
    return nodes.filter((node) => !node.ignored).map((node) => [node.properties?.find((p) => p.name === "expanded")?.value.value ?? null, node.description?.value ?? ""]);
  };

  step = "the top of an item";
  await openItem("colour-tokens");
  // The item's agent added three sections: a BeforeAfter, a Costs that names two of the three costs, and a Ruling. They
  // follow Needs you, and the costs the Costs leaves out stay in Also on file, in a row that is the section risk too.
  same(await sections(), ["summary", "why", "evidence", "shot", "shots", "steps", "files", "excerpts", "tests", "needs", "page:change", "risk", "ruling", "risk", "weigh", "tests", "threads"], "the item's sections, top to bottom");
  same(await itemPage.locator("[data-section-heading]").allInnerTexts(), ["What it does", "Why", "Evidence", "Needs you", "The dark theme", "What it costs", "What you ruled", "Further context", "Comments", "Threads"], "the item's blocks, top to bottom");
  same(await itemPage.locator("section[data-why-source]").count(), 0, "legacy content with no source remains unattributed");
  if (!(await itemPage.locator("[data-item-summary]").innerText()).startsWith("On main the stylesheet had a variable per colour")) throw new Error(`the summary reads "${await itemPage.locator("[data-item-summary]").innerText()}"`);
  if (!(await itemPage.locator("[data-item-why]").innerText()).startsWith("The user ruled that the dark theme comes from the tokens")) throw new Error(`the why reads "${await itemPage.locator("[data-item-why]").innerText()}"`);
  await drawn('[data-item-page] [data-section="shot"] [data-shot="0"]', "the first screenshot pair");
  await drawn('[data-item-page] [data-section="shots"] [data-shot="1"]', "the second screenshot pair");
  const needs = section("needs");
  same(
    [await needs.locator("[data-section-heading]").innerText(), await needs.locator("[data-question]").count(), await needs.locator("[data-question] [data-chain-words]").count(), await needs.locator("[data-needs-dismiss]").count()],
    ["Needs you", 1, 1, 1],
    "Needs you: its question, the box under it and Dismiss",
  );
  same(
    [
      await page.locator("[data-item-bar] [data-item-place]").evaluate((el) => el.firstElementChild?.textContent),
      await page.locator("[data-item-bar] [data-item-place] [data-status]").count(),
      await page.locator("[data-item-bar] [data-needs-chip]").innerText(),
      await page.locator("[data-item-bar] [data-item-back]").count(),
    ],
    ["Look and feel", 1, "Needs you · 1", 0],
    "the item bar: where the item sits and its status, the question count, and no Back before a jump",
  );
  same(
    await itemPage.locator('[data-added="Ruling"]').evaluate((el) => ({
      quotes: [...el.querySelectorAll("[data-quote]")].map((q) => q.dataset.quote),
      label: [...el.querySelectorAll("p")].some((p) => p.textContent === "Decided without a ruling"),
      points: [...el.querySelectorAll("li")].map((li) => li.textContent),
    })),
    {
      quotes: ["said", "recorded"],
      label: true,
      points: ["The dark values themselves: the panel grey, and the lighter indigo used for text on dark (#c7d2fe).", "Removing the old variable names in the same commit, with no aliases left behind."],
    },
    "the Ruling section: the user's words, the decision recorded without them, and the two points decided without a ruling",
  );
  await shot("3a-item-top");
  say("an item reads its what, its why and its evidence, with both screenshot pairs, then Needs you with a box under its question, and the item bar names its place and counts the question");

  step = "the rows of Also on file";
  /** The lines the review's diff adds to and takes from `paths`, as git counts them now and as a file's row says them. */
  const linesOf = (...paths) => {
    const rows = git(seed.repo, "diff", "--numstat", "main...ui/refresh", "--", ...paths).split("\n").map((row) => row.split("\t").map(Number));
    return `+${rows.reduce((sum, row) => sum + row[0], 0)}−${rows.reduce((sum, row) => sum + row[1], 0)}`;
  };
  same(
    await folds(),
    [
      ["risk", "shut", "1 cost"],
      ["weigh", "shut", "2 reasons"],
    ],
    "the item's rows of Also on file on first sight, with What you ruled and two costs drawn in the sections the agent added",
  );
  if ((await section("arch").count()) + (await section("history").count()) !== 0) throw new Error("a row with nothing in it shows");
  if ((await itemPage.locator('[data-section][data-fold] li, [data-section][data-fold] [data-quote], [data-file] [data-test], [data-excerpt]').count()) !== 0) throw new Error("a shut row or file shows its body");
  same(
    await itemPage.locator("[data-file]").evaluateAll((all) => all.map((li) => [li.dataset.file, li.dataset.fileRow, li.querySelector("[data-lines]")?.textContent ?? null])),
    [
      ["src/theme/colors.css", "shut", linesOf("src/theme/colors.css")],
      ["src/theme/tokens.ts", "shut", linesOf("src/theme/tokens.ts")],
    ],
    "the item's file rows, with the lines git counts",
  );
  say("every row of Also on file starts shut and says in one line what it holds, a row with nothing in it is absent, and each file's row gives git's line counts");

  // Test citations have their own disclosure, including tests outside the item's file list.
  const coverage = itemPage.locator("[data-reading-coverage]");
  const cited = coverage.locator("[data-test]");
  same([await coverage.getAttribute("open"), await cited.count(), await cited.first().isVisible()], [null, 1, false], "one cited test, initially collapsed");
  await coverage.locator("summary").click();
  await cited.getByText("renders a label", { exact: true }).waitFor();
  await coverage.getByRole("button", { name: "test/button.test.ts", exact: true }).waitFor();

  step = "a row that stays open";
  await toggle("risk");
  // The agent's Costs section is the section risk too, so the row of other costs is read inside Also on file.
  const otherCosts = itemPage.locator('[data-on-file] [data-section="risk"]');
  const riskToggle = otherCosts.locator("[data-fold-toggle]");
  await reads(() => riskToggle.getAttribute("aria-expanded"), "true", "the row of other costs, opened");
  await reads(async () => (await riskToggle.getAttribute("aria-controls")) !== null, true, "the open row naming its body");
  const riskBody = page.locator(`[id="${await riskToggle.getAttribute("aria-controls")}"]`);
  await riskBody.waitFor();
  await reads(() => riskBody.locator("li").count(), 1, "the costs in the open row's body");
  same([await riskToggle.evaluate((el) => el.tagName), await otherCosts.locator("[data-fold-preview]").count()], ["BUTTON", 0], "the open row's button, with no preview");
  same(await riskBody.locator("li").allInnerTexts(), ["In dark the chart bars borrow the lighter indigo that was meant for text."], "the cost under Other costs, the one the agent's Costs section leaves out");
  same(
    await itemPage.locator('[data-added="Costs"] li').allInnerTexts(),
    ["Anything that still reads --indigo or --grey-700 gets nothing; no alias catches it.", "No test checks contrast. The dark values were chosen by looking at them."],
    "the two costs the agent's Costs section names",
  );
  await shot("3b-fold-open");
  const buttonFolds = [
    ["risk", "open", null],
    ["weigh", "shut", "1 reason"],
    ["ruling", "shut", "1 quote"],
  ];
  await openItem("button-two-sizes");
  same(await folds(), buttonFolds, "the next item's rows, with What it costs left open");
  same(await section("risk").locator("li").allInnerTexts(), ["Callers that passed outline now fail to compile until they drop it."], "the cost the next item's open row draws");
  say("a row opened on one item is open on the next, and its button names the body it opens");

  step = "an item with no screenshot, and a banner";
  same(await sections(), ["summary", "why", "evidence", "files", "excerpts", "tests", "shot", "steps", "risk", "weigh", "ruling", "tests"], "the sections of an item with no screenshot and no question, whose lead is a test");
  same(await section("shot").locator("[data-no-shots]").innerText(), "The buttons show in every other item's screenshots.", "the reason in place of the pictures");
  same(await itemPage.locator("[data-shot]").count(), 0, "the picture blocks on an item with no screenshot");
  same(
    await itemPage.locator("[data-file]").evaluateAll((all) => all.map((li) => [li.dataset.file, li.dataset.fileRow, li.querySelectorAll("[data-test]").length])),
    [
      ["src/components/Button.tsx", "shut", 0],
      ["test/button.test.ts", "shut", 0],
    ],
    "both changed files, without duplicate test citations",
  );
  same([await coverage.getAttribute("open"), await cited.count()], [null, 2], "the next item starts with its own two tests collapsed");
  await coverage.locator("summary").click();
  await cited.first().getByText("is 36px tall by default", { exact: true }).waitFor();
  await cited.last().getByText("shows a spinner and is disabled while busy", { exact: true }).waitFor();
  const cost = section("risk").locator("li").first();
  same([await cost.innerText(), await cost.locator("code").allInnerTexts()], ["Callers that passed outline now fail to compile until they drop it.", ["outline"]], "a cost that names code");
  const bannerPlaced = await itemPage.evaluate((el) => {
    const banner = el.querySelector('[data-banner="stale"]');
    const above = el.querySelector("[data-item-summary]");
    const below = el.querySelector('[data-evidence]');
    return banner && above && below && (above.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
      (banner.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
  if (!bannerPlaced) throw new Error("the stale approval's banner isn't between the item's purpose and the evidence");
  await shot("3c-item-no-shot");
  say("an item with no screenshot says why where the pictures go, keeps both cited tests in Tests and coverage, leaves out Needs you, draws what sits between backticks as code, and shows the approval warning between its purpose and the evidence");

  step = "the open row after a reload";
  await page.reload();
  await page.locator(`[data-review-card="${seed.review}"] [data-card-open]`).click();
  await page.locator("[data-chapter-label]").first().waitFor();
  await openItem("button-two-sizes");
  same(await folds(), buttonFolds, "the rows after a reload");
  say("the open row is still open after the window reloads");

  await openItem("card-own-header");
  await foot.locator('[data-thread][data-phase="started"]').waitFor();
  const owned = await lineText("started");
  if (!/^Thread ".+" owns changes on branch review\/r_\w+\/card-own-header-\d+ · no commits yet$/.test(owned)) throw new Error(`the thread's line reads "${owned}"`);
  const link = await foot.locator("[data-open-thread]").getAttribute("href");
  if (!/^https:\/\/app\.t3\.codes\/threads\/fake\/[0-9a-f-]+$/.test(link ?? "")) throw new Error(`Open in T3 goes to ${link}`);
  await foot.scrollIntoViewIfNeeded();
  await shot("4-item-thread");
  say("an item's open thread is one line at its foot: the branch it owns, what git knows, and the way to T3");

  const archPreview = await section("arch").locator("[data-fold-preview]").innerText();
  if (archPreview !== "On main each page drew its own heading inside the card. Now the card owns its header and every page goes through it.") throw new Error(`the diagram's row says "${archPreview}"`);
  step = "a shut row's button";
  same(await buttonsNamed("How it fits together"), [[false, archPreview]], "the buttons named How it fits together");
  say("a shut row's button is named by its heading alone, and the preview is its description");
  await toggle("arch");
  await section("arch").scrollIntoViewIfNeeded();
  await drawn('[data-section="arch"]', "the SVG diagram");
  await shot("5-item-diagram");
  say("the diagram's row shows its caption while shut, and an SVG diagram draws through <img> once it is open");

  await section("shot").locator('[data-shot-open="0"]').first().click();
  await drawn("[data-viewer='shot']", "the screenshot in the viewer");
  await shot("6-viewer-shot");
  await page.keyboard.press("Escape");
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  say("the first screenshot pair opens in the viewer and Escape closes it");

  await itemPage.locator('[data-file="src/components/Card.tsx"] [data-diff-open]').click();
  await page.locator("[data-diff-view]").waitFor();
  const diffText = await page.locator("[data-diff-view]").innerText();
  if (!/Card/.test(diffText)) throw new Error("the file's diff shows none of the file");
  await shot("7-viewer-diff");
  await page.keyboard.press("Escape");
  say("Full diff on a file's row opens that file's diff");

  await openItem("spinner-busy-state");
  await foot.locator('[data-thread][data-phase="started"]').waitFor();
  const onTip = await lineText("started");
  if (!/^Thread ".+" works on ui\/refresh$/.test(onTip)) throw new Error(`the tip thread's line reads "${onTip}"`);
  say("a thread on the tip branch says so, with no branch of its own");

  await openItem("toast-becomes-notice");
  const behind = await page.locator('[data-item-place] [data-status="behind"]').innerText();
  if (behind !== "Words behind the code") throw new Error(`the item's tag reads "${behind}"`);
  await page.locator('[data-item-row="toast-becomes-notice"][data-status="behind"]').waitFor();
  say("an item whose code moved after it was written is marked as behind the code");

  step = "a title that names code";
  const renamed = "Toast is renamed Notice, and nothing about it changes";
  same(await codeIn(page.locator('[data-item-row="toast-becomes-notice"]'), renamed, "the item's row in the sidebar"), [], "the code in a sidebar row's title");
  same(await page.locator("[data-topbar]").getByText(renamed).count(), 0, "the title is absent from the top bar");
  const head = itemPage.locator("[data-item-head]");
  same(await codeIn(head, renamed, "the item's heading"), ["Toast", "Notice"], "the code in the item's heading");
  same(await codeIn(page.locator("[data-item-bar] [data-item-place]"), "When get() fails", "the item's chapter line"), [], "the code in the item bar's chapter line");
  say("a title that names code is one plain line in the sidebar and the item bar, and the item page draws the code in it");

  step = "a screenshot whose label and note name code";
  await section("shot").locator('[data-shot-open="0"]').first().click();
  await drawn("[data-viewer='shot']", "the screenshot in the viewer");
  const viewer = page.locator("[data-viewer='shot']");
  same(await codeIn(viewer.locator("[data-viewer-head]"), "A saved Notice, before and after the rename.", "the viewer's heading"), ["Notice"], "the code in the viewer's heading");
  same(await codeIn(viewer.locator("[data-viewer-body]"), "No pixel differs, as a rename of Toast.tsx should leave it.", "the viewer's note"), ["Toast.tsx"], "the code in the viewer's note");
  same(await viewer.locator("img").evaluateAll((all) => all.map((img) => img.alt)), ["Before: A saved Notice, before and after the rename."], "the alt text of the viewer's picture");
  await page.keyboard.press("Escape");
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  say("the viewer draws the code in a screenshot's label and note, and its picture's alt text is one plain line");

  // retry-with-backoff's agent draws How it got here in a section of its own, so the item has no row of it to read here.
  // A shut row's button is read on card-own-header's diagram row above.
  await openItem("retry-with-backoff");
  step = "a branch that is ahead";
  await foot.locator('[data-thread][data-thread-work="ahead"]').waitFor();
  await foot.locator("[data-thread-files]").click();
  const branchFiles = await foot.locator("[data-branch-file]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-branch-file")));
  if (branchFiles.join() !== "src/http/retry.ts,test/retry.test.ts") throw new Error(`the branch lists ${branchFiles.join()}`);
  await foot.locator('[data-branch-diff="src/http/retry.ts"]').click();
  await page.locator("[data-diff-view]").waitFor();
  if (!/ClientError/.test(await page.locator("[data-diff-view]").innerText())) throw new Error("the branch's diff shows none of its change");
  await shot("8-viewer-branch");
  await page.keyboard.press("Escape");
  say("a branch that is ahead lists its files, and each opens its diff against the tip");

  await openItem("errors-say-what-failed");
  await foot.locator('[data-thread][data-phase="start_failed"]').waitFor();
  const refused = await lineText("start_failed");
  if (!/^Thread ".+" couldn't start: fake t3 failure: the server is not responding$/.test(refused)) throw new Error(`the failed start reads "${refused}"`);
  await foot.scrollIntoViewIfNeeded();
  await shot("9-thread-start-failed");
  // T3 is held back while the line is read, and let go whatever the reading finds, or the app would wait on it for good.
  t3.setHold(["start"]);
  const starting = await (async () => {
    await foot.locator("[data-thread-retry]").click();
    await foot.locator('[data-thread][data-phase="starting"]').waitFor();
    return lineText("starting");
  })().finally(() => t3.setHold([]));
  if (!/^Thread ".+" is starting in T3$/.test(starting)) throw new Error(`while T3 is starting it the line reads ${JSON.stringify(starting)}`);
  await foot.locator('[data-thread][data-phase="started"]').waitFor({ timeout: 15_000 });
  say("a start that failed says why on its line, and Retry shows it starting, then started");

  // The thread the seed started on this item, read through git alone: a commit on its branch, the merge, then a commit after the merge.
  await openItem("dashboard-loading-and-failure");
  const mine = t3.started().find((s) => /\/dashboard-loading-and-failure-\d+$/.test(s.worktree?.branch ?? ""));
  if (mine === undefined) throw new Error("the fake T3 started no worktree thread for dashboard-loading-and-failure");
  if (!/^\[review\] review r_\w+ · thread \d+ · item dashboard-loading-and-failure\n/.test(mine.message)) throw new Error(`the thread's first message is ${JSON.stringify(mine.message.slice(0, 120))}`);
  const branch = mine.worktree.branch;
  await foot.locator('[data-thread][data-phase="started"]').waitFor();
  const fresh = await lineText("started");
  if (!fresh.endsWith(`owns changes on branch ${branch} · no commits yet`)) throw new Error(`the thread's line reads "${fresh}"`);
  await shot("10-thread-started");
  say("a thread the item already has shows its line: the branch it owns, with no commits yet");

  step = "the verdict bar";
  const verdictBar = page.locator("[data-verdict-bar]");
  same(
    await verdictBar.locator("button").evaluateAll((buttons) => buttons.map((b) => b.hasAttribute("data-next") ? "Next" : b.getAttribute("aria-label"))),
    ["Previous item", "Park for later", "Private note", "Learn from a selection", "Comment", "Approve item", "Next"],
    "the verdict bar's buttons",
  );
  same(await verdictBar.locator("textarea, input").count(), 0, "the text boxes in the verdict bar");
  await verdictBar.scrollIntoViewIfNeeded();
  await shot("verdict-bar");
  await openItem("button-two-sizes");
  await page.locator('[data-item-place] [data-status="stale"]').waitFor();
  same(await page.locator('[data-item-page] [data-section="threads"]').count(), 0, "the Threads sections on an item with no threads");
  await openItem("dashboard-loading-and-failure");
  await foot.locator('[data-thread][data-phase="started"]').waitFor();
  say("the verdict bar holds navigation, reading actions and approval and no text box, and an item with no threads has no Threads section");

  commitOnBranch(seed.repo, branch, "Add a Retry button to the failure state", (tree) => write(tree, "src/pages/Dashboard.tsx", "export function Dashboard() {\n  return <button>Retry</button>;\n}\n"));
  await foot.locator('[data-thread][data-thread-work="ahead"]').waitFor({ timeout: 30_000 });
  const ahead = await lineText("started");
  if (!ahead.endsWith(`owns changes on branch ${branch} · 1 commit ahead of ui/refresh`)) throw new Error(`after the commit the line reads "${ahead}"`);
  await foot.locator("[data-thread-files]").click();
  await foot.locator('[data-branch-file="src/pages/Dashboard.tsx"]').waitFor();
  await shot("11-thread-ahead");
  say("a commit on that branch shows as ahead of the tip, with its file, without a refresh");

  git(seed.repo, "merge", "-q", "--ff-only", branch);
  await foot.locator("[data-closed-threads]").waitFor({ timeout: 30_000 });
  if ((await foot.locator('[data-thread][data-phase="started"]').count()) !== 0) throw new Error("the merged thread is still listed as open");
  await foot.locator("[data-closed-threads]").click();
  const merged = await lineText("merged");
  if (!merged.endsWith(`owns changes on branch ${branch} · merged`)) throw new Error(`after the merge the line reads "${merged}"`);
  const mergedLine = foot.locator('[data-thread][data-phase="merged"]');
  await mergedLine.locator("[data-open-thread]").waitFor();
  if ((await mergedLine.locator("[data-thread-reopen], [data-thread-close]").count()) !== 0) throw new Error("the merged thread offers Reopen or Close");
  await shot("12-thread-merged");
  say("merging the branch moves the thread behind the closed fold, reading merged, with Open in T3 and no Reopen or Close");

  const moved = await page.locator('[data-item-place] [data-status="behind"]').innerText();
  if (moved !== "Words behind the code") throw new Error(`after the merge the item's tag reads "${moved}"`);
  await page.locator('[data-item-row="dashboard-loading-and-failure"][data-status="behind"]').waitFor();
  say("the merge brought in code the item's words don't describe, so the item is marked as behind the code");

  commitOnBranch(seed.repo, branch, "Say what failed beside Retry", (tree) =>
    write(tree, "src/pages/Dashboard.tsx", "export function Dashboard() {\n  return (\n    <>\n      <p>Orders didn't load.</p>\n      <button>Retry</button>\n    </>\n  );\n}\n"),
  );
  await foot.locator('[data-thread][data-phase="started"][data-thread-work="ahead"]').waitFor({ timeout: 30_000 });
  const back = await lineText("started");
  if (!back.endsWith(`owns changes on branch ${branch} · 1 commit ahead of ui/refresh`)) throw new Error(`with a new commit on its branch the line reads "${back}"`);
  if ((await foot.locator("[data-closed-threads]").count()) !== 0) throw new Error("the fold of closed threads is still there with nothing behind it");
  await foot.locator('[data-thread][data-phase="started"] [data-thread-close]').waitFor();
  say("a new commit on the merged branch brings the thread back to the open lines, without a click");

  git(seed.repo, "branch", "-D", branch);
  await foot.locator('[data-thread][data-phase="started"][data-thread-work="missing"]').waitFor({ timeout: 30_000 });
  const gone = await lineText("started");
  if (!gone.endsWith(`owns changes on branch ${branch} · branch gone`)) throw new Error(`with its branch deleted the line reads "${gone}"`);
  say("a thread whose branch was deleted stays open and says the branch is gone");

  await openItem("card-own-header");
  await foot.locator('[data-thread][data-phase="started"]').waitFor();
  await page.locator("[data-approve]").click();
  await page.locator('[data-item-place] [data-status="approved"]').waitFor({ timeout: 10_000 });
  await foot.locator('[data-thread][data-phase="started"]').waitFor({ state: "detached" });
  await foot.locator("[data-closed-threads]").click();
  await foot.locator('[data-thread][data-phase="closed"] [data-thread-reopen]').waitFor();
  await shot("13-approved");
  say("Approve marks the item approved and closes its open thread, which can be reopened");

  if ((await page.locator("[data-filter-chip]").count()) !== 0) throw new Error("the Review items tab still shows filter chips");
  await page.locator('[data-sidebar-tab="files"]').click();
  await page.locator("[data-file-tree]").waitFor();
  await page.locator('[data-filter-chip="uncovered"]').waitFor();
  await shot("14-files");
  say("the items list has no filter chips, and the file map keeps its own");

  step = "an item's title under its file in the file map";
  for (const dir of ["src", "src/components"]) {
    const row = page.locator(`[data-tree-dir="${dir}"]`);
    if ((await row.count()) === 1 && (await row.getAttribute("aria-expanded")) === "false") await row.click();
  }
  const noticeFile = page.locator('[data-tree-file="src/components/Notice.tsx"]');
  await noticeFile.click();
  same(await codeIn(page.locator('[data-file-item="toast-becomes-notice"]'), renamed, "the item under its file"), [], "the code in a file map row's title");
  await noticeFile.click();
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  say("the file map lists an item under its file by a title that is one plain line");

  step = "the banner of changed files no item covers";
  await page.locator("[data-review-panel-head] [data-overview]").click();
  const banner = page.locator('[data-overview] [data-banner="uncovered"]');
  await banner.waitFor();
  const context = cliJson(env, ["context", seed.review]);
  if (!context.result.ok) throw new Error(`review context: ${JSON.stringify(context.result)}`);
  const uncovered = context.result.data.uncovered.length;
  same(
    [await banner.locator("p").allInnerTexts(), await banner.locator("button").allInnerTexts()],
    [[`${uncovered} changed files aren't covered by any item`, "They changed on ui/refresh after the review was written, or were left out of it. Nothing here describes them yet.", "Sync in the sidebar asks the author to cover them."], ["Show them"]],
    "the banner of uncovered files",
  );
  say("the banner of uncovered files sends the user to Sync in the sidebar, and offers no thread");

  step = "a thread an earlier version started to cover new files";
  // That version started a thread to cover them from this banner, in a worktree of its own by default. Its start failed
  // as the app closed, and it is read on a fresh load.
  storeOldThread(seed.home, seed.review, { scope: { kind: "review", purpose: "cover" }, title: "Cover new changes: Storefront UI refresh", message: "", mode: "worktree" });
  await page.reload();
  await page.locator(`[data-review-card="${seed.review}"] [data-card-open]`).click();
  await page.locator("[data-overview]").first().waitFor();
  const reviewThreads = page.locator('[data-overview] [data-section="threads"]');
  const coverLine = (phase) => reviewThreads.locator(`[data-thread][data-phase="${phase}"]`).filter({ has: page.locator('[data-thread-purpose="cover"]') });
  await coverLine("start_failed").waitFor({ timeout: 15_000 });
  const failedLine = await coverLine("start_failed").locator("[data-thread-line]").innerText();
  if (!failedLine.includes(OLD_START_ERROR)) throw new Error(`the old thread's line reads "${failedLine}"`);
  await coverLine("start_failed").locator("[data-thread-retry]").click();
  await coverLine("started").waitFor({ timeout: 15_000 });
  await shot("15-old-cover-thread");
  say("a thread an earlier version started to cover new files still shows its line, and Retry starts it");
  const closeName = await coverLine("started").locator("[data-thread-close]").getAttribute("aria-label");
  if (closeName !== 'Close thread "Cover new changes: Storefront UI refresh"') throw new Error(`the Close button is named "${closeName}"`);
  await coverLine("started").locator("[data-thread-close]").click();
  await reviewThreads.locator("[data-closed-threads]").click();
  await coverLine("closed").locator("[data-thread-reopen]").waitFor();
  await shot("16-overview-closed");
  await coverLine("closed").locator("[data-thread-reopen]").click();
  await coverLine("started").waitFor();
  say("the overview folds away a closed thread of the review itself, and Reopen brings it back");

  const empty = cliJson(env, ["new", "--title", "Sign-in pages", "--base", "main", "--tip", "ui/refresh", "--thread", "5a000000-0000-4000-8000-0000000000bb", "--project", seed.repo]);
  if (!empty.result.ok) throw new Error(`review new: ${JSON.stringify(empty.result)}`);
  await page.locator("[data-title-home]").click();
  const written = page.locator(`[data-review-card="${empty.result.data.review.id}"]`);
  await written.locator("[data-card-writing]").waitFor({ timeout: 10_000 });
  const writing = await written.locator("[data-card-writing]").innerText();
  if (writing !== "A thread was started to write it") throw new Error(`the card of a review with no items reads "${writing}"`);
  await written.locator("[data-card-open]").click();
  await page.locator("[data-overview] [data-review-empty]").waitFor();
  const emptyWords = await page.locator("[data-review-empty]").innerText();
  if (!/^This review has no items yet\nStart a writer from New review or run \/use-review in T3 on \S+\.$/.test(emptyWords)) throw new Error(`a review with no items reads ${JSON.stringify(emptyWords)}`);
  same(await page.locator("[data-review-empty] button").count(), 0, "the buttons of a review with no items");
  const heading = await page.locator('[data-overview] [data-section="threads"]').getByRole("heading").first().innerText();
  if (heading !== "A thread was started to write this review") throw new Error(`the threads of a review with no items are headed "${heading}"`);
  await shot("17-no-items");
  say("a review with no items says a thread was started to write it, and who writes its items, with no button");

  // ---- settling ----
  const goHome = async () => {
    await page.locator("[data-title-home]").click();
    await page.locator("[data-home]").waitFor();
  };
  const startedOn = (item) => t3.started().find((s) => new RegExp(`/${item}-\\d+$`).test(s.worktree?.branch ?? ""));
  /** Resolves once a dialog has finished opening, so its screenshot shows it whole. */
  const opened = (dialog) => dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))));
  /** The words of each element a dialog's `aria-describedby` names, which a screen reader reads out as the dialog opens. */
  const describedAs = (dialog) =>
    dialog.evaluate((el) =>
      (el.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .filter((id) => id !== "")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" "),
    );
  /** The part of the Settle dialog that is read out when it changes, where the counts arrive. */
  const live = '[aria-live="polite"]';
  const storefront = page.locator(`[data-review-card="${seed.review}"]`);

  // From a page of either review, or from Home after a reload, into the seeded review.
  const openReview = async () => {
    if ((await page.locator("[data-title-home]").count()) === 1) await goHome();
    await storefront.locator("[data-card-open]").click();
    // The review remembers the Files tab we were using. Switch back to Items for the per-item checks.
    await page.locator('[data-sidebar-tab="items"]').click();
    await page.locator("[data-chapter-label]").first().waitFor();
  };

  // ---- dive deeper ----
  const dives = await diveSteps({ page, t3, seed, env, shot, say, same, openItem, at: (text) => (step = text), openReview });

  // ---- comment chains ----
  // Exercise markers before the wide margin scenarios. A 720px article leaves room for cards sooner.
  await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.setSize(1320, win.getSize()[1]); });
  const chains = await chainSteps({ app, page, shot, say, same, openItem, at: (text) => (step = text), openReview, expectLog: (want) => expectedLogs.push(want) });

  // ---- a round of requests ----
  await roundSteps({ app, page, t3, seed, env, shot, say, same, openItem, at: (text) => (step = text), openReview }, chains);

  // ---- Asks ----
  await askSteps({ app, page, t3, seed, env, shot, say, same, openItem, at: (text) => (step = text), expectLog: (want) => expectedLogs.push(want) });

  // ---- Discuss in T3 ----
  const discussed = await discussSteps({ app, page, t3, seed, shot, say, same, openItem, at: (text) => (step = text) });

  // ---- the review's other work: comments on the whole of it, Sync and Tighten ----
  await choreSteps({ page, t3, seed, env, shot, say, at: (text) => (step = text), same, openItem, openReview });

  // ---- the Comments page, on a review of its own ----
  await commentSteps({ app, page, t3, seed, env, shot, say, at: (text) => (step = text), same, openItem, expectLog: (want) => expectedLogs.push(want) });
  await openReview();

  // ---- a worktree T3 gave a thread that asked for none ----
  step = "the notice that T3 gave a thread a worktree";
  // From here the fake T3 gives every thread a worktree, as a T3 project whose default makes one does.
  t3.setEveryThreadWorktree(true);
  const worktreeNotice = page.locator('[data-slot="toast"]').filter({ hasText: "a worktree" });
  /** Discusses the whole item from its Comments box, and waits for the new thread's Open in T3, read by the same show that reads its worktree. */
  const discussWhole = async (words) => {
    await openItem(DISCUSS_ITEM);
    const itemPage = page.locator(`[data-item-page="${DISCUSS_ITEM}"]`);
    const foot = itemPage.locator("[data-comments-new]");
    const before = t3.started().length;
    await foot.locator("[data-chain-words]").fill(words);
    await foot.locator("[data-chain-discuss]").click();
    await reads(() => t3.started().length, before + 1, "the count of threads the fake T3 started");
    const { thread } = t3.started().at(-1);
    await itemPage.locator(`[data-comments-list] [data-chain-discuss-open][href="https://app.t3.codes/threads/fake/${thread}"]`).waitFor({ timeout: 30_000 });
  };
  await discussWhole("Does describe() need a test of its own?");
  await worktreeNotice.waitFor({ timeout: 10_000 });
  const worktreeWords = [
    "T3 gave a discussion thread a worktree",
    "The app asked for no worktree, since this thread changes no code, and the thread works anyway. T3's defaultThreadEnvMode setting is worktree, so it starts every thread in a new one. Set it to local, for this project or for every project in T3's preferences, and threads like this start in the project folder.",
  ];
  const readNotice = async () => [await worktreeNotice.locator("[data-toast-title]").innerText(), await worktreeNotice.locator("p").nth(1).innerText()];
  same(await readNotice(), worktreeWords, "the notice of a worktree T3 gave a thread");
  await shot("worktree-notice");
  say("the window says that T3 gave a thread a worktree, naming defaultThreadEnvMode, both of its levels and local");

  // A step that succeeds clears the window's notice and raises its own, and the worktree notice stands through both.
  step = "the worktree notice through a step that succeeds and raises its own notice";
  await openItem("retry-with-backoff");
  const retryDives = page.locator('[data-item-page="retry-with-backoff"] [data-dive]');
  const divesBefore = await retryDives.count();
  await retryDives.first().locator(":scope > [data-dive-head] [data-dive-remove]").click();
  const removed = page.locator('[data-slot="toast"]').filter({ hasText: "Removed" });
  await removed.waitFor({ timeout: 10_000 });
  same(await readNotice(), worktreeWords, "the worktree notice beside the notice of a dive removed");
  await removed.locator("[data-toast-action]").click();
  await reads(() => retryDives.count(), divesBefore, "the dives once Undo put the removed one back");
  await removed.waitFor({ state: "detached" });
  same(await readNotice(), worktreeWords, "the worktree notice once Undo succeeded");
  await worktreeNotice.locator("[data-toast-close]").click();
  await worktreeNotice.waitFor({ state: "detached" });
  say("the worktree notice stays through a removal that succeeds and raises its own notice, and through its Undo, until it is closed");

  // A thread of another kind in the same class is read with a worktree, and the window says nothing more. The window
  // keeps the words of dives a later step reads, so it is not reloaded here. A reloaded window hearing nothing more is
  // the routes' to show.
  step = "a second thread that only talks, read with a worktree";
  await openItem("button-two-sizes");
  const askFoot = page.locator('[data-item-page="button-two-sizes"] [data-comments-new]');
  const asksBefore = t3.started().length;
  await askFoot.locator("[data-chain-words]").fill("Is 48px the touch size the rest of the app uses?");
  await askFoot.locator("[data-chain-ask]").click();
  await reads(() => t3.started().length, asksBefore + 1, "the count of threads the fake T3 started");
  const asked = t3.started().at(-1);
  if (asked.worktree !== null) throw new Error("the Ask's thread asked T3 for a worktree");
  // A request of the agent's own puts the answer in T3, and the window offers Open in T3 only once a reading of the
  // thread, which reads its worktree too, has given its link.
  t3.request(asked.thread, 1);
  await page.locator(`[data-item-page="button-two-sizes"] a[href="https://app.t3.codes/threads/fake/${asked.thread}"]`).first().waitFor({ timeout: 30_000 });
  same(await worktreeNotice.count(), 0, "the notices once an Ask's thread read with a worktree after a discussion thread did");
  t3.request(asked.thread, 0);
  t3.setEveryThreadWorktree(false);
  // The thread answers, so the settle below owes it no message.
  const askedChain = /· chain (\d+) · ask$/m.exec(asked.message)?.[1];
  if (askedChain === undefined) throw new Error(`the Ask's first message is ${JSON.stringify(asked.message.slice(0, 120))}`);
  const replied = cli({ ...env, T3CODE_THREAD_ID: asked.thread }, ["reply", seed.review, askedChain, "--", "Yes. Every touch target is 48px."]);
  if (replied.code !== 0) throw new Error(`review reply exited ${replied.code}: ${replied.stdout}${replied.stderr}`);
  await page.locator('[data-item-page="button-two-sizes"] [data-chain-entry="reply"]').first().waitFor({ timeout: 30_000 });
  say("an Ask's thread read with a worktree after a discussion thread was raises no second notice of its class");

  step = "a second open thread whose branch isn't merged";
  const second = startedOn("errors-say-what-failed");
  if (second === undefined) throw new Error("the fake T3 started no worktree thread for errors-say-what-failed");
  commitOnBranch(seed.repo, second.worktree.branch, "Give 403 its own sentence", (tree) => write(tree, "src/http/errors.ts", "export const describe = (e: unknown) => 'You are not allowed to do that';\n"));
  await goHome();
  await storefront.locator("[data-card-open]").click();
  // The chapters are in the sidebar once the review has loaded, and openItem looks through them.
  await page.locator("[data-chapter-label]").first().waitFor();
  await openItem("errors-say-what-failed");
  await foot.locator('[data-thread][data-thread-work="ahead"]').waitFor({ timeout: 30_000 });
  await goHome();

  const settleDialog = page.locator("[data-settle-dialog]");
  const askToSettle = async () => {
    await storefront.hover();
    await storefront.locator("[data-settle]").click();
    await settleDialog.locator('[data-settle-threads="read"]').waitFor({ timeout: 10_000 });
  };

  step = "the question a card's Settle asks while git can't read the review";
  // The tip goes by another name for a moment, so git can say nothing of the review's branches. An agent's context reads
  // git afresh, so the window's next reading is no older than the rename.
  const readAfresh = () => {
    const context = cliJson(env, ["context", seed.review]);
    if (!context.result.ok) throw new Error(`review context: ${JSON.stringify(context.result)}`);
    return context.result.data.git.kind;
  };
  git(seed.repo, "branch", "-m", "ui/refresh", "ui/refresh-away");
  try {
    if (readAfresh() !== "unavailable") throw new Error("git still reads the review with its tip renamed");
    await askToSettle();
    const unchecked = await settleDialog.locator(`${live} [data-settle-unchecked]`).innerText();
    if (unchecked !== "Git can't be read just now, so 4 open threads have branches that couldn't be checked for work that isn't merged.") throw new Error(`with git unreadable the dialog says "${unchecked}"`);
    if ((await settleDialog.locator("[data-settle-unmerged]").count()) !== 0) throw new Error("the dialog counts unmerged branches that git couldn't read");
    await opened(settleDialog);
    await shot("18-settle-dialog-no-git");
    await settleDialog.getByRole("button", { name: "Cancel" }).click();
    await settleDialog.waitFor({ state: "hidden" });
  } finally {
    git(seed.repo, "branch", "-m", "ui/refresh-away", "ui/refresh");
  }
  if (readAfresh() !== "ok") throw new Error("git can't read the review with its tip back");
  say("while git can't read the review, Settle says how many open threads have branches it couldn't check, and counts none as unmerged");

  step = "the question a card's Settle asks";
  if ((await storefront.locator("[data-delete-review], [data-bring-back]").count()) !== 0) throw new Error("a review that isn't settled offers Delete or Bring back on its card");
  await askToSettle();
  const unmerged = await settleDialog.locator(`${live} [data-settle-unmerged]`).innerText();
  if (unmerged !== "2 threads have branches that aren't merged into ui/refresh") throw new Error(`the warning reads "${unmerged}"`);
  const closes = await settleDialog.locator(`${live} [data-settle-threads]`).innerText();
  if (closes !== "It closes 6 open threads here. 6 T3 threads are asked to settle themselves.") throw new Error(`the dialog says "${closes}"`);
  await opened(settleDialog);
  await shot("18-settle-dialog");
  say("Settle on a card asks first: it counts the open threads, and warns of the two whose branches aren't merged");

  const settleSays = await describedAs(settleDialog);
  if (settleSays !== "Storefront UI refresh moves to Settled. Your approvals stay as you gave them, and git is no longer read for it.") throw new Error(`the Settle dialog is described as "${settleSays}"`);
  say("the Settle dialog's description names the review, and its warning and its counts sit where a screen reader reads them out as they arrive");

  step = "the review among the settled ones, and what T3 was sent";
  // The dives sent their threads messages of their own, so the settle's are counted from here.
  const sentBefore = t3.sent().length;
  await settleDialog.locator("[data-settle-confirm]").click();
  await settleDialog.waitFor({ state: "hidden" });
  const leftWords = page.locator('[data-slot="toast"]').filter({ hasText: "A dive ended before your words were sent" });
  await leftWords.waitFor({ timeout: 5000 });
  same(await leftWords.locator("p").nth(1).innerText(), dives.left.map((dive) => dive.words).join("\n"), "the notice of the words left in a dropped dive's chat, as the settle from Home drops it");
  await leftWords.locator("[data-toast-close]").click();
  say("settling from Home quotes the words the user left in the chat of a dive it drops");
  await page.locator("[data-home-settled]").click();
  const settledCard = page.locator(`[data-review-card="${seed.review}"][data-settled]`);
  await settledCard.waitFor({ timeout: 10_000 });
  if ((await settledCard.locator("[data-settle]").count()) !== 0) throw new Error("the settled card still offers Settle");
  await settledCard.locator("[data-bring-back]").waitFor({ state: "attached" });
  await settledCard.locator("[data-delete-review]").waitFor({ state: "attached" });
  await page.locator("[data-settled-group]").waitFor();
  const settledMessage = (n) => `[review] review ${seed.review} · thread ${n} · settled\nThe user settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.`;
  const sendsBy = Date.now() + 30_000;
  const sinceSettle = () => t3.sent().slice(sentBefore);
  const toThread = (m) => /^\[review\] review r_\w+ · thread \d+ · /.test(m.message);
  while (sinceSettle().length < 6 + dives.left.length && Date.now() < sendsBy) await new Promise((r) => setTimeout(r, 250));
  const since = sinceSettle();
  const sent = since.filter(toThread);
  if (sent.length !== 6 || new Set(sent.map((m) => m.thread)).size !== 6) throw new Error(`T3 was sent ${sent.length} messages: ${JSON.stringify(sent.map((m) => m.thread))}`);
  const mineN = /· thread (\d+) ·/.exec(mine.message)?.[1];
  const toMine = sent.filter((m) => m.thread === mine.thread);
  if (toMine.length !== 1 || toMine[0].message !== settledMessage(mineN)) throw new Error(`the thread the user started was sent ${JSON.stringify(toMine)}`);
  if (!sent.every((m) => /^\[review\] review r_\w+ · thread \d+ · settled\n/.test(m.message))) throw new Error(`a message isn't the settled one: ${JSON.stringify(sent.map((m) => m.message.split("\n")[0]))}`);
  const approvedBefore = startedOn("card-own-header");
  if (approvedBefore === undefined || sent.some((m) => m.thread === approvedBefore.thread)) throw new Error("the thread the user's approval had closed was sent the message too");
  await shot("19-home-settled");
  say("settling moves the review under Settled, and each T3 thread that was open is sent the settled message once");

  step = "what settling does to a dive in progress";
  const toDives = since.filter((m) => !toThread(m));
  same(
    toDives.map((m) => [m.thread, m.message.split("\n")[0]]),
    dives.left.map((d) => [d.thread, `[review] review ${seed.review} · dive ${d.n} · dropped`]),
    "what the threads of the dives in progress were sent",
  );
  const sentAfter = t3.sent().length;
  say("settling drops a dive in progress and tells its thread");

  step = "the settled review's pages";
  await settledCard.locator("[data-card-open]").click();
  await page.locator('[data-item-page="errors-say-what-failed"]').waitFor();
  await page.locator("[data-review-panel-head] [data-overview]").click();
  const callout = page.locator('[data-overview] [data-banner="settled"]');
  await callout.waitFor();
  const calloutText = await callout.innerText();
  if (!calloutText.includes("This review is settled") || !calloutText.includes("Its diffs are not read while it is settled")) throw new Error(`the callout reads "${calloutText}"`);
  if ((await page.locator("[data-overview] [data-settle-review]").count()) !== 0) throw new Error("a settled review still offers Settle");
  if ((await page.locator('[data-overview] [data-banner="git"]').count()) !== 0) throw new Error("a settled review says git can't read its branches");
  // Git isn't read for a settled review, so a card has no file count to give, and gives none in place of "0 files".
  same(await chapterCounts(), ["3 of 4 approved · 1 commented on", "0 of 4 approved · 3 commented on"], "what a settled review's chapter cards count, an item with a chain the user hasn't approved among them");
  await shot("20-overview-settled");
  await openItem("retry-with-backoff");
  const words = await page.locator("[data-item-summary]").innerText();
  if (!words.includes("A 4xx is the exception")) throw new Error(`the settled item's summary reads "${words}"`);
  await page.locator("[data-verdict-settled]").waitFor();
  const bar = page.locator("[data-verdict-bar]");
  if (!(await bar.locator("[data-approve]").isDisabled())) throw new Error("Approve is still on for a settled review");
  if ((await foot.locator("[data-thread-reopen], [data-thread-close], [data-thread-retry]").count()) !== 0) throw new Error("a settled review's thread offers Reopen, Close or Retry");
  await shot("21-item-settled");
  say("a settled review's overview says so, offers Bring back and Delete and gives no file count on a chapter's card, and its items show their words with Approve off");

  step = "a settled item's layout";
  await openItem("spinner-busy-state");
  same(await sections(), ["summary", "why", "evidence", "files", "excerpts", "tests", "shot", "steps", "needs", "risk", "weigh", "ruling", "tests", "threads"], "a settled item's sections");
  same(
    [await section("needs").locator("[data-question]").count(), await section("needs").locator("[data-chain-words]").count(), await page.locator("[data-item-bar] [data-needs-chip]").count()],
    [1, 0, 1],
    "a settled item's questions, with no box under them, and the item bar's count that still jumps to them",
  );
  // The step sets the rows it reads: What it costs and What speaks for it open, What you ruled shut. A row the user opens
  // on one item is open on every item, so earlier steps can leave any of them either way.
  for (const [id, want] of [["risk", "open"], ["weigh", "open"], ["ruling", "shut"]]) {
    if ((await section(id).getAttribute("data-fold")) !== want) await toggle(id);
    await reads(() => section(id).getAttribute("data-fold"), want, `the ${id} row`);
  }
  same(await folds(), [["risk", "open", null], ["weigh", "open", null], ["ruling", "shut", "1 decided without a ruling"]], "a settled item's rows of Also on file");
  same([await section("risk").locator("li").count() > 0, await section("weigh").locator("li").count() > 0], [true, true], "the bodies of the settled item's open rows");
  // Git isn't read for a settled review, so no file's row counts lines.
  same(await itemPage.locator("[data-file] [data-lines]").count(), 0, "the line counts on a settled item's file rows");
  await shot("21a-item-settled-top");
  say("a settled item reads in the same layout, with its questions and no box under them, and its file rows count no lines");

  step = "a settled item's dives";
  await settledDives({ page, same, openItem }, dives);
  await shot("21b-item-settled-dives");
  say("a settled item shows its landed dives with Open in T3, and offers no dive action, no button on a selection and nothing on D");

  step = "a settled item's chains";
  await settledChains({ app, page, shot, same, openItem }, chains);
  say("a settled item shows its chains and their words, and offers no box, no Approve, no Comment and nothing on C");

  step = "a settled item offers no Ask";
  await settledAsks({ page, same, openItem });
  say("a settled item's chains and its foot offer no Ask");

  step = "a settled chain's disposable thread";
  await settledDiscuss({ page, t3, same, openItem }, discussed);
  say("a settled chain keeps its disposable thread's line and Open in T3, with no Discuss in T3 and no Retry, and the settle sent the threads nothing");

  step = "Send changes on a settled review";
  await settledRounds({ page, same });
  say("a settled review's Send changes is off, with a hint that says why");

  step = "bringing the review back";
  await page.locator("[data-review-panel-head] [data-overview]").click();
  await callout.locator("[data-bring-back-review]").click();
  await callout.waitFor({ state: "detached" });
  await page.locator("[data-overview] [data-settle-review]").waitFor();
  await page.locator('[data-overview] [data-banner="uncovered"]').waitFor({ timeout: 10_000 });
  const fold = reviewThreads.locator("[data-closed-threads]");
  const foldText = (await fold.innerText()).trim();
  if (foldText !== "2 closed threads") throw new Error(`the overview's fold reads "${foldText}"`);
  await fold.click();
  for (const purpose of ["generate", "cover"]) {
    await reviewThreads.locator('[data-thread][data-phase="closed"]').filter({ has: page.locator(`[data-thread-purpose="${purpose}"]`) }).locator("[data-thread-reopen]").waitFor();
  }
  if ((await reviewThreads.locator('[data-thread]:not([data-phase="closed"])').count()) !== 0) throw new Error("bringing the review back reopened a thread");
  if (t3.sent().length !== sentAfter) throw new Error(`bringing the review back sent T3 ${t3.sent().length - sentAfter} more messages`);
  await shot("22-brought-back");
  say("Bring back reads git for the review again, leaves the review's own two threads behind the closed fold, and sends nothing");

  step = "settling the open review, and deleting it";
  await page.locator("[data-overview] [data-settle-review]").click();
  await settleDialog.locator('[data-settle-threads="read"]').waitFor({ timeout: 10_000 });
  const nothingOpen = await settleDialog.locator("[data-settle-threads]").innerText();
  if (nothingOpen !== "It has no open threads to close.") throw new Error(`with no thread open the dialog says "${nothingOpen}"`);
  if ((await settleDialog.locator("[data-settle-unmerged]").count()) !== 0) throw new Error("the dialog warns of unmerged branches when no thread is open");
  // The box the warnings arrive in is always there for a screen reader. Empty, it takes no room above the first line.
  // The dialog grows as it opens, so it is measured once it has stopped.
  await opened(settleDialog);
  const lead = await settleDialog.evaluate((el) => {
    const top = (slot) => el.querySelector(`[data-slot="${slot}"]`)?.getBoundingClientRect().top ?? Number.NaN;
    return Math.round(top("dialog-description") - top("dialog-body"));
  });
  if (lead !== 16) throw new Error(`with no warning, the dialog's first line starts ${lead} px down its body, not 16`);
  await settleDialog.locator("[data-settle-confirm]").click();
  await callout.waitFor({ timeout: 10_000 });
  if (t3.sent().length !== sentAfter) throw new Error(`settling a review with no open thread sent T3 ${t3.sent().length - sentAfter} more messages`);
  await callout.locator("[data-delete-settled]").click();
  const deleteDialog = page.locator("[data-delete-dialog]");
  const goes = await deleteDialog.locator("[data-delete-what]").innerText();
  if (goes !== "Storefront UI refresh goes for good: its items, your approvals, its thread records, and each image no other review uses.") throw new Error(`the delete dialog says "${goes}"`);
  const deleteSays = await describedAs(deleteDialog);
  if (deleteSays !== goes) throw new Error(`the Delete dialog is described as "${deleteSays}"`);
  await opened(deleteDialog);
  await shot("23-delete-dialog");
  await deleteDialog.locator("[data-delete-confirm]").click();
  await page.locator("[data-home]").waitFor({ timeout: 10_000 });
  const signIn = empty.result.data.review.id;
  const signInCard = page.locator(`[data-review-card="${signIn}"]`);
  await signInCard.waitFor();
  await storefront.waitFor({ state: "detached", timeout: 10_000 });
  await page.locator(`[data-review-row="${seed.review}"]`).waitFor({ state: "detached" });
  await page.locator("[data-home-settled]").waitFor({ state: "detached" });
  const left = cliJson(env, ["list", "--project", seed.repo]);
  if (!left.result.ok || left.result.data.map((r) => r.id).join() !== signIn) throw new Error(`after the delete the CLI lists ${JSON.stringify(left.result)}`);
  await shot("24-deleted");
  say("Delete names the review and what goes, removes it for good, and the window goes Home");

  step = "a card that suggests settling";
  const copy = tempDir("review-verify-copy-");
  try {
    const pulled = cliJson(env, ["pull", signIn, "--out", copy]);
    if (!pulled.result.ok) throw new Error(`review pull: ${JSON.stringify(pulled.result)}`);
    writeFileSync(join(copy, "review.json"), JSON.stringify({ ...readJson(join(copy, "review.json")), chapters: [{ n: 1, title: "Sign-in", blurb: "The signed-out pages." }], items: ["sign-in-wording"] }, null, 2));
    write(copy, "items/sign-in-wording/item.json", JSON.stringify({ chapter: 1, title: "The button says Sign in", summary: "The sign-in button's label changed from Log in to Sign in.", why: "The decision record calls it signing in.", noEvidence: "The check commits the item and opens it, and needs nothing more.", files: ["src/pages/SignIn.tsx"] }));
    const wrote = cliJson(env, ["commit", signIn, "--from", copy]);
    if (!wrote.result.ok) throw new Error(`review commit: ${JSON.stringify(wrote.result)}`);
  } finally {
    removeQuietly(copy);
  }
  await signInCard.locator("[data-card-open]").click();
  await page.locator("[data-chapter-label]").first().waitFor();
  await openItem("sign-in-wording");
  await page.locator("[data-approve]").click();
  await page.locator('[data-item-place] [data-status="approved"]').waitFor({ timeout: 10_000 });
  await goHome();
  if ((await signInCard.locator("[data-card-merged]").count()) !== 0) throw new Error("the card reads merged while main lacks the tip's commits");
  // main takes in the tip, as a fast-forward merge does.
  git(seed.repo, "fetch", "-q", ".", "ui/refresh:main");
  await signInCard.locator("[data-card-merged]").waitFor({ timeout: 30_000 });
  const suggestion = (await signInCard.locator("[data-card-merged]").innerText()).split(/\s*\n\s*/).join(" | ");
  if (suggestion !== "Merged into main | Settle") throw new Error(`the card's row reads "${suggestion}"`);
  if ((await signInCard.locator("[data-settle]").count()) !== 1) throw new Error("the merged card has more than one Settle");
  await shot("25-card-merged");
  await signInCard.locator("[data-card-merged] [data-settle]").click();
  await settleDialog.locator('[data-settle-threads="read"]').waitFor({ timeout: 10_000 });
  const one = await settleDialog.locator("[data-settle-threads]").innerText();
  if (one !== "It closes 1 open thread here. One T3 thread is asked to settle itself.") throw new Error(`the merged review's dialog says "${one}"`);
  if ((await settleDialog.locator("[data-settle-unmerged]").count()) !== 0) throw new Error("the merged review's dialog warns of an unmerged branch");
  await settleDialog.getByRole("button", { name: "Cancel" }).click();
  await settleDialog.waitFor({ state: "hidden" });
  if ((await signInCard.getAttribute("data-settled")) !== null) throw new Error("Cancel settled the review");
  say("a card whose tip main holds, with every item approved, reads Merged into main and offers Settle, which asks first");
} catch (e) {
  failed = e instanceof Error ? e.message.split("\n")[0] : String(e);
  const page = app.windows()[0];
  if (page !== undefined) await page.screenshot({ path: join(out, "FAILED.png") }).catch(() => {});
}
await app.close().catch(() => {});

if (failed === null) for (const want of expectedLogs) problems.push(`the window never logged ${want.what}`);
if (failed !== null) problems.unshift(`failed at "${step}": ${failed}`);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`the home is left at ${seed.home}; screenshots are in ${out}`);
  process.exit(1);
}
removeQuietly(seed.home);
console.log(`\nVERIFIED\nscreenshots: ${out}`);
