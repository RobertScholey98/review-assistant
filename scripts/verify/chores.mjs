// The steps of npm run verify:2 for the review's other work, in the real window. The user comments on the whole review
// from the overview: a request that joins the open round, one by the keyboard, an Ask answered there and said aloud, and
// a commit trailed with the chain, whose line on the item it touched opens the chain on the overview. They read Sync
// above Overview with its count and hint, send a sync that T3 refuses, Retry it from Underway, read the author at work
// and then at rest, and read Sync off with its reason while no checkout has the tip. They press Tighten on the
// overview's banner, read the author at work in the banner and in Underway, then at rest. An item behind the code says
// so with no button, and no page offers a thread composer or a thread mode.
//
// Each read that follows an action waits for what it reads, since the window may draw from the earlier view first.
import { cli, cliJson, commit, git, reads, write } from "../lib/harness.mjs";

const REQUEST = "Put the sign-in chapter before the dashboard one.";
const KEYED = "Split the settings chapter in two.";
const QUESTION = "Which chapter should I read first?";
const ANSWER = "Read Look and feel first: the rest builds on its tokens.";
/** The item the author's change for the whole-review chain touches. */
const TOUCHED_ITEM = "card-own-header";
/** An item whose words are behind the code by now. */
const BEHIND_ITEM = "toast-becomes-notice";
const TIGHTEN_WORDS = "Some items run past the length limits or use words the review's writing rules ban. Tighten asks the author to rewrite them.";
const TIGHTEN_KEEPS = "It changes no code, and an item whose files stay the same keeps your approval.";
/** The seed's thread that writes the review is still open, and is the review's author. */
const TIGHTEN_WAIT = "The author is still writing this review, and writes the reading order and the PR description last. If it is still at work, let it finish before you tighten.";

/** Runs the steps. They leave the open round as they found it, no round underway and the tip checked out as it was. */
export async function choreSteps({ page, t3, seed, env, shot, say, at, same, openItem, openReview }) {
  // The sidebar's Overview row carries the same mark, so the page is the one that holds the review's numbers.
  const overview = page.locator("[data-overview]").filter({ has: page.locator('[data-section="progress"]') });
  const comments = overview.locator('[data-comments="review"]');
  const box = comments.locator("[data-comments-new]");
  const words = box.locator("[data-chain-words]");
  const card = (n) => comments.locator(`[data-comments-list] [data-chain-card="${n}"]`);
  const cards = () => comments.locator("[data-comments-list] [data-chain-card]").evaluateAll((all) => all.map((el) => Number(el.dataset.chainCard)));
  const entries = (n) => comments.locator(`[data-comments-list] [data-entry-chain="${n}"] [data-chain-entry]`).evaluateAll((all) => all.map((li) => [li.querySelector("[data-chain-who]").textContent, li.querySelector("[data-chain-text]").textContent]));
  /** What a live region last said, without the mark that makes the same words heard again. */
  const told = async (within) => ((await within.textContent()) ?? "").replaceAll(" ", "").trim();
  const menu = page.locator("[data-rounds-menu]");
  const popup = page.locator("[data-rounds-popup]");
  const hint = page.locator('[data-slot="tooltip-content"]');
  const syncButton = page.locator("[data-sync]");
  const banner = overview.locator('[data-banner="tighten"]');
  const goOverview = async () => {
    await page.locator("[data-overview-entry]").click();
    await overview.waitFor();
  };
  const openMenu = async () => {
    if (!(await popup.isVisible().catch(() => false))) await menu.click();
    await popup.waitFor();
    await popup.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))));
  };
  const closeMenu = async () => {
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
  };
  /** Each round underway as the dropdown lists it: its kind, its title, its status, its line and whether it offers Retry. */
  const underway = () =>
    popup.locator("[data-underway-round]").evaluateAll((all) =>
      all.map((round) => [round.dataset.roundKind, round.querySelector("[data-underway-title]").textContent, round.dataset.roundStatus, round.querySelector("[data-underway-line]").textContent, round.querySelector("[data-round-retry]") !== null]),
    );
  /** The open round's groups as the dropdown lists them, each with its rows' words, only the whole review's. */
  const wholeGroup = async () =>
    (await popup.locator("[data-round-group]").evaluateAll((all) => all.map((group) => [group.querySelector("[data-round-group-title]").textContent, [...group.querySelectorAll("[data-round-words]")].map((row) => row.textContent)]))).filter(
      ([title]) => title === "The whole review",
    );
  /** Takes chain `n` out of the open round from the dropdown, and waits for its row to go. */
  const takeOut = async (n) => {
    await openMenu();
    await popup.locator(`[data-round-row="${n}"] [data-round-take-out]`).click();
    await popup.locator(`[data-round-row="${n}"]`).waitFor({ state: "detached" });
    await closeMenu();
  };
  /** What a hint says while the pointer rests on `target`, which may be a control that is off and the wrapper that names it. */
  const hintOn = async (target) => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => document.querySelector('[data-slot="tooltip-content"]') === null, null, { timeout: 5000 });
    await target.hover();
    await hint.waitFor();
    const text = await hint.innerText();
    await page.mouse.move(0, 0);
    await hint.waitFor({ state: "detached" });
    return text;
  };
  /** Waits out every transition in `within`, so a shot shows what it settled to. */
  const settled = (within) => within.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))));
  /** Ends every run the author has, so it is at rest. */
  const rest = (author) => {
    for (let i = 0; i < 5; i += 1) t3.finish(author);
  };
  /** Puts the caret in the overview's Comments box with C, from a page that has the focus nowhere. */
  const pressC = async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("c");
    await page.waitForFunction(() => document.activeElement?.matches('[data-comments="review"] [data-comments-new] [data-chain-words]') === true, null, { timeout: 5000 });
  };
  /** What a sync would ask for now, as an agent's context reads git afresh. */
  const toSync = () => {
    const context = cliJson(env, ["context", seed.review]);
    if (!context.result.ok) throw new Error(`review context: ${JSON.stringify(context.result)}`);
    const { items, uncovered } = context.result.data;
    return { behind: items.filter((item) => item.freshness === "behind").length, uncovered: uncovered.length };
  };
  const syncWords = ({ behind, uncovered }) => {
    const items = behind === 1 ? "1 item is behind the code" : `${behind} items are behind the code`;
    const files = uncovered === 1 ? "1 changed file has no item" : `${uncovered} changed files have no item`;
    return behind > 0 && uncovered > 0 ? `${items} and ${files}` : behind > 0 ? items : files;
  };
  /** Sync's label, its count and its hint as the row draws them. */
  const syncReads = async () => [await syncButton.getAttribute("data-sync"), await page.locator("[data-sync-label]").innerText(), await page.locator("[data-sync-count]").innerText(), await page.locator("[data-sync-hint]").textContent()];

  at("the overview's box for a comment on the whole review");
  await openReview();
  await goOverview();
  await reads(
    async () => [await comments.getByRole("heading").first().innerText(), await words.getAttribute("aria-label"), await words.getAttribute("placeholder"), await box.locator("button").allInnerTexts()],
    ["Comments", "A comment on the whole review", "Ask or comment about the whole review", ["Discuss in T3", "Ask", "Request change"]],
    "the overview's Comments box",
  );
  await say("the overview's Comments box takes words about the whole review, with Discuss in T3, Ask and Request change");

  at("a request about the whole review joins the open round");
  const before = await cards();
  await words.fill(REQUEST);
  await box.locator("[data-chain-confirm]").click();
  await reads(async () => (await cards()).length, before.length + 1, "the cards under the overview's Comments");
  const requested = (await cards()).find((n) => !before.includes(n));
  await reads(async () => [await entries(requested), await told(overview.locator("[data-chain-live]"))], [[["You asked for a change", REQUEST]], "Comment added under Comments."], "the new chain and what the live region says");
  await openMenu();
  await reads(wholeGroup, [["The whole review", [REQUEST]]], "the open round with the request about the whole review");
  await closeMenu();
  await say("Request change on the overview starts a chain about the whole review, which joins the open round under The whole review");

  at("a request about the whole review by the keyboard");
  await pressC();
  await page.keyboard.type(KEYED);
  const keyedBefore = await cards();
  await page.keyboard.press("Control+Enter");
  await reads(async () => (await cards()).length, keyedBefore.length + 1, "the cards once Ctrl+Enter requests");
  const keyed = (await cards()).find((n) => !keyedBefore.includes(n));
  await reads(async () => [await entries(keyed), await words.inputValue()], [[["You asked for a change", KEYED]], ""], "the chain Ctrl+Enter started, and the box it emptied");
  await takeOut(keyed);
  await say("on the overview C puts the caret in the Comments box, and Ctrl+Enter requests the change");

  at("an Ask about the whole review by the keyboard, answered there and said aloud");
  const asksBefore = t3.started().length;
  await pressC();
  await page.keyboard.type(QUESTION);
  await page.keyboard.press("Alt+Enter");
  await reads(() => Promise.resolve(t3.started().length), asksBefore + 1, "the threads the fake T3 started", 30_000);
  const asked = t3.started().at(-1);
  const askedChain = /· chain (\d+) · ask$/m.exec(asked.message)?.[1];
  if (askedChain === undefined) throw new Error(`the Ask's first message is ${JSON.stringify(asked.message.slice(0, 160))}`);
  await card(askedChain).waitFor({ timeout: 10_000 });
  await reads(() => told(overview.locator("[data-chain-live]")), "Question asked under Comments.", "what the live region says of the Ask");
  const replied = cli({ ...env, T3CODE_THREAD_ID: asked.thread }, ["reply", seed.review, askedChain, "--", ANSWER]);
  if (replied.code !== 0) throw new Error(`review reply exited ${replied.code}: ${replied.stdout}${replied.stderr}`);
  await reads(async () => (await entries(askedChain)).at(-1), ["Answer", ANSWER], "the answer under the overview's chain", 30_000).catch(async () => {
    throw new Error(`the overview's chain reads ${JSON.stringify(await entries(askedChain))}`);
  });
  await reads(() => told(overview.locator("[data-chain-live]")), "A question has an answer.", "what the live region says of the answer");
  await card(askedChain).scrollIntoViewIfNeeded();
  await shot("overview-comments");
  await say("Alt+Enter on the overview asks in a T3 thread of the chain's own, and its answer lands on the chain under the overview's Comments, which says so aloud");

  at("an item's line for a change made for a comment on the whole review");
  const tipBefore = git(seed.repo, "rev-parse", "HEAD");
  write(seed.repo, "src/components/Card.tsx", "export function Card({ children }: { children: string }) {\n  return <section className=\"card\">{children}</section>;\n}\n");
  commit(seed.repo, `Order the chapters by what they build on\n\nReview-Comment: ${seed.review}/${requested}`);
  const touched = page.locator(`[data-item-page="${TOUCHED_ITEM}"] [data-changed-for="${requested}"]`);
  await openItem(TOUCHED_ITEM);
  await reads(() => touched.innerText(), "Changed for a comment on the whole review", "the line on the item the change touched", 30_000);
  await touched.locator("[data-changed-for-review]").click();
  await card(requested).waitFor({ timeout: 10_000 });
  await page.waitForFunction((n) => document.activeElement?.closest(`[data-comments="review"] [data-chain-card="${n}"]`) != null, requested, { timeout: 5000 });
  await reads(() => card(requested).locator("[data-chain-also-item]").allInnerTexts(), ["Cards draw their own header: a hairline under a 16px title, a border in place of the shadow"], "the items the chain lists as changed for it");
  git(seed.repo, "reset", "-q", "--hard", tipBefore);
  await card(requested).locator("[data-chain-also]").waitFor({ state: "detached", timeout: 30_000 });
  await takeOut(requested);
  await say("on the item the change touched, Changed for a comment on the whole review is a link that opens the chain on the overview, with the focus in it");

  at("Sync in the sidebar");
  const work = toSync();
  if (work.behind === 0 || work.uncovered === 0) throw new Error(`the review has nothing of one kind to sync: ${JSON.stringify(work)}`);
  const ready = `${syncWords(work)}. Sync asks the author to bring the review up to date.`;
  await reads(syncReads, ["ready", "Sync", String(work.behind + work.uncovered), ready], "Sync in the sidebar", 30_000);
  same(
    await page.locator("[data-review-panel-head] [data-sync], [data-review-panel-head] [data-overview]").evaluateAll((all) => all.map((el) => (el.hasAttribute("data-sync") ? "Sync" : "Overview"))),
    ["Sync", "Overview"],
    "the rows at the head of the sidebar, in order",
  );
  same(await hintOn(syncButton), ready, "Sync's hint");
  await syncButton.hover();
  await hint.waitFor();
  await settled(hint);
  await shot("sync");
  await page.mouse.move(0, 0);
  await hint.waitFor({ state: "detached" });
  await say("Sync sits above Overview with the count of items behind the code and changed files with no item, and its hint says what the count is made of and what a press does");

  at("a sync that T3 refuses, and Retry from Underway");
  const startsBefore = t3.started().length;
  t3.setFail(["send"]);
  await syncButton.click();
  await reads(() => told(page.locator("[data-sync-live]")), "A sync was sent to the author.", "what the live region says of Sync");
  await openMenu();
  // The round steps and the Ask steps each sent a round of changes before this.
  await reads(underway, [["sync", "Sync, round 3", "unsent", " · Not sent", true]], "Underway once T3 refused the sync", 30_000);
  t3.setFail(false);
  const sentBefore = t3.sent().length;
  await popup.locator('[data-round-kind="sync"] [data-round-retry]').click();
  await reads(() => Promise.resolve(t3.sent().slice(sentBefore).filter((m) => / · sync$/m.test(m.message.split("\n")[0])).length), 1, "the sync sent again", 30_000);
  const author = t3.sent().slice(sentBefore).find((m) => / · sync$/m.test(m.message.split("\n")[0])).thread;
  await reads(underway, [["sync", "Sync, round 3", "working", " · The author is bringing the review up to date", false]], "Underway once the sync is sent", 30_000);
  await settled(popup);
  await shot("underway-sync");
  await closeMenu();
  await reads(syncReads, ["working", "Syncing", String(work.behind + work.uncovered), `The author is at work on a sync. ${syncWords(work)}.`], "Sync while the author works");
  // The fake T3 had the sync before Underway read it at work, so a thread started for it would be listed by now.
  same(t3.started().length, startsBefore, "the threads the fake T3 started for a sync");
  await say("a sync T3 refuses reads Not sent in Underway with Retry, which sends it, and then Underway and the row, which reads Syncing, say the author is at work, with no thread started");

  at("the author rests after a sync");
  rest(author);
  await reads(syncReads, ["ready", "Sync", String(work.behind + work.uncovered), ready], "Sync once the author rests", 30_000);
  await openMenu();
  await reads(underway, [], "Underway once the author rests");
  await closeMenu();
  await say("once the author rests the sync leaves Underway, and the row shows what is left to sync");

  at("Sync with no checkout of the tip");
  git(seed.repo, "checkout", "-q", "--detach");
  try {
    await reads(() => syncButton.getAttribute("data-sync"), "blocked", "Sync with no checkout of the tip", 30_000);
    same(
      await hintOn(page.locator("[data-sync-blocked]")),
      `${syncWords(work)}. No checkout has ui/refresh out, so the author has nowhere to work on it. Check it out to sync.`,
      "Sync's hint with no checkout of the tip",
    );
  } finally {
    git(seed.repo, "checkout", "-q", "ui/refresh");
  }
  await reads(() => syncButton.getAttribute("data-sync"), "ready", "Sync once the tip is checked out again", 30_000);
  await say("while no checkout has the tip out, Sync is off and its hint says the author has nowhere to work");

  at("Tighten on the overview's banner");
  await goOverview();
  /** The banner as it reads: its state, its heading, what is wrong, what a tighten keeps, the wait line and the button. */
  const bannerReads = async () => [
    await banner.getAttribute("data-tighten"),
    await banner.locator("p[data-callout-tone]").innerText(),
    await banner.locator("[data-tighten-why]").allInnerTexts(),
    await banner.locator("[data-tighten-keeps]").innerText(),
    await banner.locator("[data-tighten-wait]").allInnerTexts(),
    await banner.locator("[data-send-tighten]").allInnerTexts(),
  ];
  const offered = ["offered", "2 items need tightening", [TIGHTEN_WORDS], TIGHTEN_KEEPS, [TIGHTEN_WAIT], ["Tighten"]];
  await reads(bannerReads, offered, "the banner's offer to tighten");
  const tightenSent = t3.sent().length;
  await banner.locator("[data-send-tighten]").click();
  await reads(() => told(overview.locator("[data-overview-live]")), "A request to tighten the review was sent to the author.", "what the live region says of Tighten");
  await reads(() => Promise.resolve(t3.sent().slice(tightenSent).filter((m) => m.thread === author && / · tighten$/.test(m.message.split("\n")[0])).length), 1, "the tighten sent to the author", 30_000);
  await reads(bannerReads, ["working", "The author is tightening this review", [], TIGHTEN_KEEPS, [], []], "the banner while the author tightens");
  await page.waitForFunction(() => document.activeElement?.closest('[data-banner="tighten"]') != null, null, { timeout: 5000 });
  await settled(banner);
  await shot("overview-tighten");
  await openMenu();
  await reads(underway, [["tighten", "Tighten, round 4", "working", " · The author is tightening the review", false]], "Underway while the author tightens");
  await closeMenu();
  await say("Tighten on the banner, which says to let the author finish writing first, sends the author one message, and the banner, with the focus on it and only what a tighten keeps under its heading, and Underway say the author is at it");

  at("the author rests after a tighten");
  rest(author);
  // The fake author changes no words, so the same 2 items still need tightening.
  await reads(bannerReads, offered, "the banner once the author rests", 30_000);
  await openMenu();
  await reads(underway, [], "Underway once the author rests");
  await closeMenu();
  await say("once the author rests the tighten leaves Underway, and the banner says again what is left to tighten and offers Tighten");

  at("an item behind the code");
  await openItem(BEHIND_ITEM);
  const behind = page.locator(`[data-item-page="${BEHIND_ITEM}"] [data-banner="behind"]`);
  await reads(async () => [await behind.locator("p[data-callout-tone]").innerText(), await behind.locator("[data-live-file]").count()], ["The code has changed", 1], "the banner on an item behind the code", 10_000);
  await say("an outdated item opens the latest file from the warning below its purpose");

  at("no thread composer or thread mode anywhere");
  /** Checks `where` has no part of a thread composer once `drawn` shows the page is drawn. */
  const noComposer = async (where, drawn) => {
    await drawn.waitFor({ timeout: 10_000 });
    same(await page.locator("[data-composer], [data-mode-blocked], [data-start-thread], [data-start-cover], [data-start-tighten], [data-start-generate]").count(), 0, `the composer's parts on ${where}`);
    same(/thread mode|new thread|composer/i.test(await page.locator("body").innerText()), false, `words about a thread composer on ${where}`);
  };
  await noComposer("an item", page.locator(`[data-item-page="${BEHIND_ITEM}"] [data-comments="item"]`));
  await goOverview();
  await noComposer("the overview", overview.locator('[data-section="keys"]'));
  await page.locator("[data-settings-open]").click();
  const settings = page.locator("[data-settings]");
  await settings.waitFor();
  await reads(() => settings.locator("[data-settings-page]").evaluateAll((all) => all.map((el) => el.getAttribute("data-settings-page"))), ["general", "appearance", "agent", "files", "updates", "shortcuts"], "the Settings pages");
  await settings.locator('[data-settings-page="shortcuts"]').click();
  await noComposer("Settings", settings.getByText("Ask in a comment"));
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  await say("no page offers a thread composer or a thread mode, and Settings has no Threads page");
}
