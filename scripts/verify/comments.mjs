// The steps of npm run verify:2 for the Comments page, in the real window, on a review of their own that they settle and
// delete at the end. The user comments on a selection, on the diff, on whole items and on the whole review, asks and
// is answered, and the agent removes an item, one while it is on screen. The steps read the sidebar's Comments entry and
// its count, the page's groups in order and each kind of row, a row's Open taking the focus to its chain in view, Back
// by its button, by Alt+Left and by the mouse's back button, and a text box keeping both, each filter with its count,
// Back to the filtered page, the overview's counts and a count opening the page filtered, the sidebar's marks of an item
// commented on and of a reply that waits, Next unreviewed passing over items with a chain, Copy all's text and its
// Copied, a drag and a double-click on a row opening nothing, Approve on a removed item's chain, and the page on the
// settled review.
//
// Each read that follows an action waits for what it reads, since the window may draw from the earlier view first.
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { cli, cliJson, readJson, reads, removeQuietly, selectInSummary, tempDir, write } from "../lib/harness.mjs";

const SPINNER = "spinner-says-working";
const BUSY = "busy-button-spins";
const CARD = "card-header-line";
const GONE = "sign-in-error-line";
const TITLES = {
  [SPINNER]: "The spinner says Working",
  [BUSY]: "A busy button shows the spinner",
  [CARD]: "Cards draw a line under their header",
  [GONE]: "Sign-in shows its error",
};
const ITEMS = {
  [SPINNER]: { summary: "The spinner tells a screen reader that the page is working.", files: ["src/components/Spinner.tsx"] },
  [BUSY]: { summary: "A busy button turns off and shows the spinner beside its label.", files: ["src/components/Button.tsx"] },
  [CARD]: { summary: "A card's title sits in a header with a line under it.", files: ["src/components/Card.tsx"] },
  [GONE]: { summary: "The sign-in form shows its error above the email field.", files: ["src/pages/SignIn.tsx"] },
};

const SELECTED = "tells a screen reader";
const SECTION_REQUEST = "Say Loading, which is the word the rest of the app uses.";
const DIFF_QUESTION = "Does anything else render a spinner?";
const DIFF_ANSWER = "Only Button, while it is busy.";
const BUSY_QUESTION = "Should the button keep its width while it spins?";
const CARD_QUESTION = "Is the line a token, or a colour of its own?";
const CARD_ANSWER = "It uses the border token.";
const GONE_REQUEST = "Put the error under the field it is about.";
const REVIEW_REQUEST = "Read the buttons before the cards.";
/** Each item's sidebar mark while every item has a chain the user hasn't approved. */
const STATUSES_COMMENTED = [SPINNER, BUSY, CARD, GONE].map((id) => [id, "commented", "Commented on"]);
/** The settled review's filters: what each is, whether it is pressed and its count. */
const SETTLED_CHIPS = [["all", "true", "6"], ["open", "false", "2"], ["working", "false", "0"], ["waiting", "false", "2"], ["approved", "false", "2"]];

/** Runs the steps, and leaves the window on Home with the review they made deleted. */
export async function commentSteps({ app, page, t3, seed, env, shot, say, at, same, openItem, expectLog }) {
  const sidebar = page.locator('[data-sidebar-panel="review"]');
  const entry = sidebar.locator("[data-comments-entry]");
  const comments = page.locator("[data-comments-page]");
  const overview = page.locator("[data-overview]").filter({ has: page.locator('[data-section="progress"]') });
  const itemPage = (id) => page.locator(`[data-item-page="${id}"]`);
  /** What a live region last said, without the mark that makes the same words heard again. */
  const told = async (within) => ((await within.textContent()) ?? "").replaceAll(" ", "").trim();
  const focusIn = (selector, what) =>
    page.waitForFunction((sel) => document.activeElement?.closest(sel) != null, selector, { timeout: 5000 }).catch(() => {
      throw new Error(`${what} doesn't have the focus`);
    });
  /** Closes the notices an answer raises, which would cover the shots' corner. */
  const closeNotices = async () => {
    const notices = page.locator('[data-slot="toast"]');
    for (const close of await notices.locator("[data-toast-close]").all()) await close.click().catch(() => undefined);
    await notices.first().waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  };
  /** Whether the review shows `kind` of page, read once two frames have passed, for a press that should change nothing. */
  const stillOn = async (kind) => {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    return page.locator("[data-review-page]").getAttribute("data-review-page").then((got) => got === kind);
  };
  /** Whether the chain card with the focus is in the window's view, once the page has scrolled to it. */
  const focusedCardInView = (what) =>
    reads(
      () =>
        page.evaluate(() => {
          const card = document.activeElement?.closest("[data-chain-card]");
          if (card == null) return false;
          const box = card.getBoundingClientRect();
          return box.top >= 0 && box.top < innerHeight && box.bottom > 0;
        }),
      true,
      what,
    );
  const cdp = await page.context().newCDPSession(page);
  /** Presses and lets go of the mouse's back button over `over`, as a mouse with one does. */
  const mouseBack = async (over) => {
    const spot = await over.boundingBox();
    const x = spot.x + spot.width / 2;
    const y = spot.y + Math.min(spot.height / 2, 12);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "back", buttons: 8, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "back", buttons: 0, clickCount: 1 });
  };
  const settled = (within) => within.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))));
  /** The chains the page shows, by their markers and their cards. */
  const chainsShown = (within) => within.locator("[data-chain-marker], [data-comments-list] [data-chain-card]").evaluateAll((all) => [...new Set(all.map((el) => Number(el.dataset.chainMarker ?? el.dataset.chainCard)))]);
  /** The chain `act` starts, once `within` shows it. */
  const started = async (within, act, what) => {
    const before = await chainsShown(within);
    await act();
    await reads(async () => (await chainsShown(within)).length, before.length + 1, what);
    return (await chainsShown(within)).find((n) => !before.includes(n));
  };
  /** The thread an Ask that `act` makes starts, and the chain the Ask is in. */
  const asked = async (act, what) => {
    const before = t3.started().length;
    await act();
    await reads(() => Promise.resolve(t3.started().length), before + 1, what, 30_000);
    const thread = t3.started().at(-1);
    const n = Number(/· chain (\d+) · ask$/m.exec(thread.message)?.[1]);
    if (Number.isNaN(n)) throw new Error(`the Ask's first message is ${JSON.stringify(thread.message.slice(0, 160))}`);
    return { thread: thread.thread, n };
  };
  const answer = ({ thread, n }, text) => {
    const replied = cli({ ...env, T3CODE_THREAD_ID: thread }, ["reply", review, String(n), "--", text]);
    if (replied.code !== 0) throw new Error(`review reply exited ${replied.code}: ${replied.stdout}${replied.stderr}`);
    t3.finish(thread);
  };
  const goHome = async () => {
    await page.locator("[data-review-panel-head] [data-back]").click();
    await page.locator("[data-home-row]").click();
    await page.locator("[data-home]").waitFor();
  };
  const goOverview = async () => {
    await page.locator("[data-review-title]").click();
    await overview.waitFor();
  };
  const goComments = async () => {
    await entry.click();
    await comments.waitFor();
  };
  const setFold = async (within, id, want) => {
    const section = within.locator(`[data-section="${id}"]`);
    if ((await section.getAttribute("data-fold")) !== want) await section.locator("[data-fold-toggle]").click();
    await reads(() => section.getAttribute("data-fold"), want, `the ${id} fold`);
  };
  /** Each group of the page: its key, its heading and its rows' chains. */
  const groups = () =>
    comments.locator("[data-comment-group]").evaluateAll((all) => all.map((group) => [group.dataset.commentGroup, group.querySelector("h2").textContent, [...group.querySelectorAll("[data-comment-row]")].map((row) => Number(row.dataset.commentRow))]));
  /** A row's parts: its state, what it is about, its quote, its first words, its latest reply, its entries, its line of a removed item and its button, by what a screen reader hears it named. */
  const row = (n) =>
    comments.locator(`[data-comment-row="${n}"]`).evaluate((li) => {
      const text = (sel) => li.querySelector(sel)?.textContent ?? null;
      const button = li.querySelector("[data-comment-open], [data-comment-approve]");
      return [li.dataset.chainState, text("[data-chain-state]"), text("[data-comment-about]"), text("[data-comment-quote]"), text("[data-comment-first]"), text("[data-comment-reply]"), text("[data-comment-entries]"), text("[data-comment-gone]"), button?.getAttribute("aria-label") ?? null];
    });
  /** Each filter: its value, whether it is pressed and its count. */
  const chips = () => comments.locator("[data-filter-chip]").evaluateAll((all) => all.map((chip) => [chip.dataset.filterChip, chip.getAttribute("aria-pressed"), chip.querySelector('[data-slot="count"]')?.textContent ?? ""]));
  const shownRows = () => comments.locator("[data-comment-row]").evaluateAll((all) => all.map((li) => Number(li.dataset.commentRow)));
  /** The overview's counts: each state, its words and whether it is a link. */
  const counts = () => overview.locator("[data-comment-counts] [data-comment-count]").evaluateAll((all) => all.map((el) => [el.dataset.commentCount, el.textContent, el.hasAttribute("data-comment-count-link")]));
  /** Each item's status, by the sidebar's mark and the words a screen reader hears for it. */
  const statuses = () => sidebar.locator("[data-item-row]").evaluateAll((all) => all.map((el) => [el.dataset.itemRow, el.querySelector("[data-status-mark]")?.dataset.statusMark ?? null, el.querySelector(":scope > .sr-only")?.textContent ?? null]));
  /** The items the sidebar marks with a reply that waits, and the Comments entry's count. */
  const marks = async () => [await sidebar.locator("[data-item-row]:has([data-reply-mark])").evaluateAll((all) => all.map((el) => el.dataset.itemRow)), await entry.locator("[data-comments-waiting]").allTextContents()];

  at("a review to comment on");
  const made = cliJson(env, ["new", "--title", "Busy states", "--base", "main", "--tip", "ui/refresh", "--project", seed.repo]);
  if (!made.result.ok) throw new Error(`review new: ${JSON.stringify(made.result)}`);
  const review = made.result.data.review.id;
  const copy = tempDir("review-verify-comments-");
  try {
    const pulled = cliJson(env, ["pull", review, "--out", copy]);
    if (!pulled.result.ok) throw new Error(`review pull: ${JSON.stringify(pulled.result)}`);
    const ids = Object.keys(ITEMS);
    writeFileSync(join(copy, "review.json"), JSON.stringify({ ...readJson(join(copy, "review.json")), chapters: [{ n: 1, title: "Busy states", blurb: "The spinner and what shows it." }], items: ids }, null, 2));
    for (const id of ids) write(copy, `items/${id}/item.json`, JSON.stringify({ chapter: 1, title: TITLES[id], why: "It is the smallest change that does it.", noEvidence: "A repo made for the check has nothing to show.", ...ITEMS[id] }));
    const wrote = cliJson(env, ["commit", review, "--from", copy]);
    if (!wrote.result.ok) throw new Error(`review commit: ${JSON.stringify(wrote.result)}`);
  } finally {
    removeQuietly(copy);
  }
  await goHome();
  await page.locator(`[data-review-card="${review}"] [data-card-open]`).click();
  await page.locator("[data-chapter-label]").first().waitFor();
  await reads(() => sidebar.evaluate((el) => {
    const labels = el.querySelectorAll("[data-chapter-label]");
    const last = labels[labels.length - 1];
    const comments = el.querySelector("[data-comments-entry]");
    return comments !== null && last !== undefined && (last.compareDocumentPosition(comments) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? comments.textContent : null;
  }), "Comments", "the sidebar's Comments entry after the chapters, with no count");
  await say("the sidebar has Comments after the chapters, with no count while no reply waits");

  at("comments of each kind");
  await openItem(SPINNER);
  const spinner = itemPage(SPINNER);
  const onSection = await started(
    spinner,
    async () => {
      await selectInSummary(page, SELECTED);
      await page.locator("[data-dive-pill] [data-pill-comment]").click();
      await page.locator("[data-chain-box]").waitFor();
      await page.keyboard.type(SECTION_REQUEST);
      await page.keyboard.press("Control+Enter");
      await page.locator("[data-chain-box]").waitFor({ state: "detached", timeout: 10_000 });
    },
    "the chain about the selection",
  );
  await setFold(spinner, "files", "open");
  await spinner.locator('[data-section="files"] [data-diff-open="src/components/Spinner.tsx"]').click();
  const line = page.locator('[data-viewer="diff"] [data-diff-line][data-new="1"]');
  await line.waitFor({ timeout: 10_000 });
  const diffQuote = (
    await page.evaluate(() => {
      const el = document.querySelector('[data-viewer="diff"] [data-diff-line][data-new="1"]');
      el.scrollIntoView({ block: "center" });
      getSelection().selectAllChildren(el);
      return getSelection().toString();
    })
  ).trim();
  await page.locator("[data-viewer] [data-dive-pill] [data-pill-comment]").click();
  const diffBox = page.locator("[data-viewer] [data-chain-box]");
  await diffBox.waitFor({ timeout: 5000 });
  await diffBox.locator("[data-chain-words]").fill(DIFF_QUESTION);
  const onDiff = await asked(() => diffBox.locator("[data-chain-ask]").click(), "the Ask from the diff to start its thread");
  await diffBox.waitFor({ state: "detached", timeout: 10_000 });
  await page.locator("[data-viewer-close]").click();
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  answer(onDiff, DIFF_ANSWER);

  /** Starts a chain about the whole of item `id` from its Comments box, with Ask or Request change. */
  const aboutItem = async (id, words, ask) => {
    await openItem(id);
    const foot = itemPage(id).locator("[data-comments-new]");
    await foot.locator("[data-chain-words]").fill(words);
    if (ask) return asked(() => foot.locator("[data-chain-ask]").click(), `the Ask about ${id} to start its thread`);
    return { n: await started(itemPage(id), () => foot.locator("[data-chain-confirm]").click(), `the request about ${id}`) };
  };
  const onBusy = await aboutItem(BUSY, BUSY_QUESTION, true);
  const onCard = await aboutItem(CARD, CARD_QUESTION, true);
  answer(onCard, CARD_ANSWER);
  const onGone = await aboutItem(GONE, GONE_REQUEST, false);
  await goOverview();
  const box = overview.locator('[data-comments="review"] [data-comments-new]');
  await box.locator("[data-chain-words]").fill(REVIEW_REQUEST);
  const onReview = await started(overview.locator('[data-comments="review"]'), () => box.locator("[data-chain-confirm]").click(), "the request about the whole review");
  same([onSection, onDiff.n, onBusy.n, onCard.n, onGone.n, onReview], [1, 2, 3, 4, 5, 6], "the chains' numbers, in the order they started");
  await say("the user commented on a selection and on the diff, asked about two whole items, asked for a change to another and to the whole review");

  at("the overview's counts, and the sidebar's marks");
  const answeredOn = [onDiff, onCard].map(({ n }) => n);
  await reads(counts, [["open", "3 open", true], ["working", "1 working", true], ["waiting", "2 waiting on you", true], ["approved", "0 approved", false]], "the overview's counts", 30_000);
  await reads(statuses, STATUSES_COMMENTED, "each item's mark in the sidebar");
  await reads(marks, [[SPINNER, CARD], ["2"]], "the items the sidebar marks, and the Comments entry's count");
  same(await entry.locator(".sr-only").textContent(), "2 comments wait on you", "what the Comments entry's count says to a screen reader");
  same(await sidebar.locator(`[data-item-row="${SPINNER}"] [data-reply-mark]`).textContent(), "A reply waits on you", "what the mark says to a screen reader");
  await overview.locator("[data-comment-counts]").scrollIntoViewIfNeeded();
  await closeNotices();
  await shot("overview-counts");
  await say(`the overview counts 3 open, 1 working, 2 waiting on you and 0 approved, the last no link, the sidebar marks an item whose chains the user hasn't approved Commented on, and marks the two items with chains ${answeredOn.join(" and ")} that wait, with 2 on Comments`);

  at("Next unreviewed while every item has a chain");
  await reads(() => page.locator("[data-next-unreviewed]").isDisabled(), true, "Next unreviewed with every item commented on");
  await say("Next unreviewed is off while every item has a chain the user hasn't approved");

  at("an item the agent removes while it is on screen");
  await openItem(GONE);
  await itemPage(GONE).waitFor();
  // The item on the page is read again with the review, before the review says the item went.
  expectLog({ status: 404, route: new RegExp(`/v1/ui/reviews/[^/]+/items/${GONE}$`), what: "the 404 of the removed item read again" });
  const removed = cli(env, ["remove", review, GONE]);
  if (removed.code !== 0) throw new Error(`review remove exited ${removed.code}: ${removed.stdout}${removed.stderr}`);
  await sidebar.locator(`[data-item-row="${GONE}"]`).waitFor({ state: "detached", timeout: 30_000 });
  await overview.waitFor({ timeout: 10_000 });
  same(await itemPage(GONE).count(), 0, "the removed item's page once the overview showed");
  await say("the agent removes an item the user asked for a change to while it is on screen, and the overview takes its place");

  at("the Comments page");
  await goComments();
  await focusIn("[data-comments-entry]", "the Comments entry once pressed");
  await reads(groups, [
    ["review", "The whole review", [onReview]],
    [`item ${SPINNER}`, TITLES[SPINNER], [onSection, onDiff.n]],
    [`item ${BUSY}`, TITLES[BUSY], [onBusy.n]],
    [`item ${CARD}`, TITLES[CARD], [onCard.n]],
    [`gone ${GONE}`, "A removed item", [onGone.n]],
  ], "the page's groups");
  same(await comments.locator(`[data-comment-group="gone ${GONE}"] .font-mono`).textContent(), GONE, "the removed item's id beside its group's heading");
  same(await comments.locator('[data-slot="page-header"] h1').textContent(), "Comments", "the page's heading");
  await say("the page lists the whole review's chain first, then each item's in the review's order under its title, then the removed item's");

  at("a row of each kind");
  same(await row(onReview), ["open", "Open", "About the whole review", null, `You asked for a change: ${REVIEW_REQUEST}`, null, "1 entry", null, `Open the comment on the whole review: ${REVIEW_REQUEST}`], "the row of the chain about the whole review");
  same(await row(onSection), ["open", "Open", "Under Summary", SELECTED, `You asked for a change: ${SECTION_REQUEST}`, null, "1 entry", null, `Open the comment on ${TITLES[SPINNER]}: ${SECTION_REQUEST}`], "the row of the chain about a selection");
  same(await row(onDiff.n), ["waiting", "Waiting", "Selected in the diff of src/components/Spinner.tsx, line 1 as the tip has it", diffQuote, `You asked: ${DIFF_QUESTION}`, `Answer: ${DIFF_ANSWER}`, "2 entries", null, `Open the comment on ${TITLES[SPINNER]}: ${DIFF_QUESTION}`], "the row of the chain from the diff");
  same(await row(onBusy.n), ["working", "Working", "About the whole item", null, `You asked: ${BUSY_QUESTION}`, null, "1 entry", null, `Open the comment on ${TITLES[BUSY]}: ${BUSY_QUESTION}`], "the row of the chain about a whole item");
  same(await row(onGone.n), ["open", "Open", "About the whole item", null, `You asked for a change: ${GONE_REQUEST}`, null, "1 entry", "Its item was removed, so this comment opens nowhere.", `Approve the comment on a removed item: ${GONE_REQUEST}`], "the row of the removed item's chain");
  await closeNotices();
  await shot("comments-page");
  await say("a row gives the chain's state, what it is about, the file and line of the diff or the quote of a selection, the user's first words, the latest reply with who wrote it, the entries and an Open named for its item and its first words, and a removed item's row says it opens nowhere and has Approve in place of Open");

  at("a row opens its chain");
  await comments.locator(`[data-comment-row="${onDiff.n}"] [data-comment-open]`).click();
  await spinner.waitFor();
  await focusIn(`[data-chain-card="${onDiff.n}"]`, "the chain from the diff, opened from its row");
  await focusedCardInView("the chain from the diff in view");
  await page.locator("[data-page-back]").click();
  await comments.waitFor();
  await focusIn(`[data-comment-row="${onDiff.n}"] [data-comment-open]`, "the row the chain was opened from, once Back returned");
  await page.keyboard.press("Shift+Tab");
  await focusIn(`[data-comment-row="${onSection}"] [data-comment-open]`, "the Open of the row before, once Shift+Tab moved");
  await page.keyboard.press("Enter");
  await spinner.waitFor();
  const sectionCard = `[role="dialog"][data-chain-card="${onSection}"]`;
  await focusIn(sectionCard, "the chain about the selection, opened by Enter on its row's Open");
  same(await page.evaluate((sel) => document.activeElement?.matches(sel) ?? false, sectionCard), true, "the focus on the card itself, with no caret in its box");
  await focusedCardInView("the chain about the selection in view");
  // A chain opened to be read takes the focus itself, so Alt+Left goes Back at once.
  await page.keyboard.press("Alt+ArrowLeft");
  await comments.waitFor();
  await focusIn(`[data-comment-row="${onSection}"] [data-comment-open]`, "the row once Alt+Left returned");
  // A text box keeps Alt+Left and the mouse's back button.
  await comments.locator(`[data-comment-row="${onSection}"] [data-comment-open]`).click();
  await spinner.waitFor();
  await focusIn(sectionCard, "the chain about the selection, opened again");
  const sectionWords = page.locator(`${sectionCard} [data-chain-words]`);
  await sectionWords.focus();
  await page.keyboard.press("Alt+ArrowLeft");
  same(await stillOn("item"), true, "the item page once Alt+Left was pressed in the chain's box");
  await mouseBack(sectionWords);
  same(await stillOn("item"), true, "the item page once the mouse's back button was pressed over the chain's box");
  await focusIn(`${sectionCard} [data-chain-words]`, "the chain's box, which kept the caret");
  await page.locator(sectionCard).focus();
  await mouseBack(page.locator(`${sectionCard} [data-chain-state]`).first());
  await comments.waitFor();
  await focusIn(`[data-comment-row="${onSection}"] [data-comment-open]`, "the row once the mouse's back button returned");
  await comments.locator(`[data-comment-row="${onReview}"] [data-comment-open]`).click();
  await overview.waitFor();
  await focusIn(`[data-comments="review"] [data-chain-card="${onReview}"]`, "the chain about the whole review, opened from its row");
  await focusedCardInView("the chain about the whole review in view");
  await page.locator("[data-page-back]").click();
  await comments.waitFor();
  await say("a row's Open opens its chain on its item, or on the overview for the whole review's, in view with the focus on its card, and Back, Alt+Left or the mouse's back button returns to the row, while the chain's box keeps Alt+Left and the back button");

  at("each filter");
  const filtered = {
    all: [["all", "6 comments showing."], [onReview, onSection, onDiff.n, onBusy.n, onCard.n, onGone.n]],
    open: [["open", "3 open comments showing."], [onReview, onSection, onGone.n]],
    working: [["working", "1 working comment showing."], [onBusy.n]],
    waiting: [["waiting", "2 waiting comments showing."], [onDiff.n, onCard.n]],
    approved: [["approved", "You haven't approved a comment yet."], []],
  };
  for (const filter of ["open", "working", "approved", "waiting", "all"]) {
    await comments.locator(`[data-filter-chip="${filter}"]`).click();
    const [[value, words], rows] = filtered[filter];
    await reads(async () => [await comments.getAttribute("data-comments-page"), await told(comments.locator("[data-comments-live]")), await shownRows()], [value, words, rows], `the page filtered to ${filter}`);
    await focusIn(`[data-filter-chip="${filter}"]`, `the ${filter} filter once pressed`);
  }
  same(await chips(), [["all", "true", "6"], ["open", "false", "3"], ["working", "false", "1"], ["waiting", "false", "2"], ["approved", "false", "0"]], "the filters and their counts");
  await comments.locator('[data-filter-chip="approved"]').click();
  await reads(() => comments.locator("[data-comments-empty]").textContent(), "You haven't approved a comment yet.", "what the page says with no approved chain");
  same(await comments.locator("[data-comments-copy]").isDisabled(), true, "Copy all with nothing showing");
  await comments.locator('[data-filter-chip="waiting"]').click();
  await reads(shownRows, [onDiff.n, onCard.n], "the waiting chains");
  await closeNotices();
  await settled(comments);
  await shot("comments-filtered");
  await say("each filter shows its state's chains with its count and says how many, an empty filter says so in words, and Copy all is off with nothing showing");

  at("Back to the filtered page");
  await comments.locator(`[data-comment-row="${onCard.n}"] [data-comment-open]`).click();
  await itemPage(CARD).waitFor();
  await focusIn(`[data-chain-card="${onCard.n}"]`, "the chain about the whole item, opened from the waiting filter");
  await page.locator("[data-page-back]").click();
  await reads(async () => [await comments.getAttribute("data-comments-page"), await shownRows()], ["waiting", [onDiff.n, onCard.n]], "the page Back returns to");
  await focusIn(`[data-comment-row="${onCard.n}"] [data-comment-open]`, "the row once Back returned to the waiting filter");
  await say("Back from a chain the waiting filter opened returns to the page filtered to waiting");

  at("approving a chain, and the counts that follow");
  await comments.locator(`[data-comment-row="${onCard.n}"] [data-comment-open]`).click();
  const cardChain = itemPage(CARD).locator(`[data-comments-list] [data-chain-card="${onCard.n}"]`);
  await cardChain.locator("[data-chain-approve]").click();
  await reads(() => cardChain.locator("[data-chain-state]").first().textContent(), "Approved", "the chain once approved");
  await reads(marks, [[SPINNER], ["1"]], "the sidebar's marks once a waiting chain is approved");
  await goOverview();
  await reads(counts, [["open", "3 open", true], ["working", "1 working", true], ["waiting", "1 waiting on you", true], ["approved", "1 approved", true]], "the overview's counts once a chain is approved");
  await overview.locator('[data-comment-count="approved"]').click();
  await reads(async () => [await comments.getAttribute("data-comments-page"), await shownRows()], ["approved", [onCard.n]], "the page the approved count opens");
  await focusIn('[data-filter-chip="approved"]', "the approved filter once the count opened the page");
  await page.locator("[data-page-back]").click();
  await overview.waitFor();
  await say("once a chain is approved the overview counts it, its count opens the page filtered to approved, and Back returns to the overview");

  at("Next unreviewed passes over the items with a chain");
  await reads(() => page.locator("[data-next-unreviewed]").isDisabled(), false, "Next unreviewed once an item's chains are all approved");
  await page.locator("[data-next-unreviewed]").click();
  await itemPage(CARD).waitFor();
  await say("Next unreviewed passes over the items with a request or an Ask, and goes to the item whose one chain the user approved");

  at("Copy all");
  await goComments();
  await comments.locator('[data-filter-chip="all"]').click();
  await reads(shownRows, [onReview, onSection, onDiff.n, onBusy.n, onCard.n, onGone.n], "every chain");
  // The step reads what the page hands the clipboard, not the clipboard itself. Windows refuses the clipboard while the
  // screen is locked, and a check that wrote to it would take whatever the user had copied.
  const handClipboard = (refuses) =>
    page.evaluate((refuse) => {
      window.__copied = [];
      const writeText = (text) => (refuse ? Promise.reject(new Error("The clipboard refused the write.")) : (window.__copied.push(text), Promise.resolve()));
      Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: writeText });
    }, refuses);
  const copyButton = comments.locator("[data-comments-copy]");
  await handClipboard(true);
  await copyButton.click();
  const refused = page.locator('[data-slot="toast"]').filter({ hasText: "Couldn't copy the comments" });
  await refused.waitFor({ timeout: 10_000 });
  await reads(async () => [await refused.locator("[data-toast-title]").innerText(), await copyButton.textContent()], ["Couldn't copy the comments", "Copy all"], "Copy all when the clipboard refuses");
  await refused.locator("[data-toast-close]").click();
  await handClipboard(false);
  await copyButton.click();
  await reads(() => told(comments.locator("[data-comments-live]")), "Copied 6 comments to the clipboard.", "what the page says of Copy all");
  const clipped = await page.evaluate(() => window.__copied.at(-1));
  await page.evaluate(() => delete navigator.clipboard.writeText);
  await reads(async () => [await copyButton.getAttribute("data-comments-copy"), await copyButton.textContent()], ["copied", "Copied"], "Copy all once it copied");
  await reads(async () => [await copyButton.getAttribute("data-comments-copy"), await copyButton.textContent()], ["ready", "Copy all"], "Copy all a couple of seconds later");
  same(
    clipped,
    [
      `The whole review\n\nAsked for a change:\n${REVIEW_REQUEST}`,
      `${TITLES[SPINNER]}\n\nUnder Summary:\n> ${SELECTED}\n\nAsked for a change:\n${SECTION_REQUEST}`,
      `${TITLES[SPINNER]}\n\nSelected in the diff of src/components/Spinner.tsx, line 1 as the tip has it:\n> ${diffQuote}\n\nAsked:\n${DIFF_QUESTION}\n\nAnswer:\n${DIFF_ANSWER}`,
      `${TITLES[BUSY]}\n\nAbout the whole item\n\nAsked:\n${BUSY_QUESTION}`,
      `${TITLES[CARD]}\n\nAbout the whole item\n\nAsked:\n${CARD_QUESTION}\n\nAnswer:\n${CARD_ANSWER}`,
      `A removed item (${GONE})\n\nAbout the whole item\n\nAsked for a change:\n${GONE_REQUEST}`,
    ].join("\n\n---\n\n") + "\n",
    "what Copy all handed the clipboard",
  );
  // A drag across a row's words selects them, and the press that ends it opens nothing.
  const firstWords = comments.locator(`[data-comment-row="${onSection}"] [data-comment-first]`);
  const spot = await firstWords.boundingBox();
  await page.mouse.move(spot.x + 2, spot.y + spot.height / 2);
  await page.mouse.down();
  await page.mouse.move(spot.x + spot.width - 2, spot.y + spot.height / 2, { steps: 8 });
  await page.mouse.up();
  await reads(() => page.evaluate(() => getSelection().toString().includes("Say Loading")), true, "the words a drag across a row selected");
  same(await stillOn("comments"), true, "the Comments page once a drag across a row ended");
  // A double-click on a row's words selects one, and opens nothing either.
  await page.evaluate(() => getSelection().removeAllRanges());
  const word = await comments.locator(`[data-comment-row="${onDiff.n}"] [data-comment-reply]`).evaluate((p) => {
    const text = [...p.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.includes("Button"));
    const range = document.createRange();
    const from = text.textContent.indexOf("Button");
    range.setStart(text, from);
    range.setEnd(text, from + "Button".length);
    const box = range.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await page.mouse.dblclick(word.x, word.y);
  await reads(() => page.evaluate(() => getSelection().toString().trim()), "Button", "the word a double-click on a row selected");
  same(await stillOn("comments"), true, "the Comments page once a row was double-clicked");
  await page.evaluate(() => getSelection().removeAllRanges());
  await say("Copy all puts every chain showing on the clipboard as plain text, with its item, what it is about and each entry with what it was, says so, and reads Copied for a couple of seconds, and a drag or a double-click on a row selects its words and opens nothing");

  at("approving a removed item's chain from its row");
  await reads(marks, [[SPINNER], ["1"]], "the marks before the removed item's chain is approved");
  await comments.locator(`[data-comment-row="${onGone.n}"] [data-comment-approve]`).click();
  await reads(async () => [(await row(onGone.n))[0], await told(comments.locator("[data-comments-live]"))], ["approved", "Comment approved."], "the removed item's chain once approved from its row");
  same(await row(onGone.n).then((read) => read[8]), null, "the removed item's row once its chain is approved, with no button");
  await focusIn(`[data-comment-row="${onGone.n}"]`, "the removed item's row once its Approve went");
  await say("a removed item's chain is approved from its row, which keeps the focus as its Approve goes");

  at("the page on a settled review");
  answer(onBusy, "Yes. It keeps its width.");
  await reads(() => row(onBusy.n).then((read) => read[0]), "waiting", "the working chain once answered", 30_000);
  const sentBefore = t3.sent().length;
  await goOverview();
  await page.locator("[data-overview] [data-settle-review]").click();
  const settleDialog = page.locator("[data-settle-dialog]");
  await settleDialog.locator('[data-settle-threads="read"]').waitFor({ timeout: 10_000 });
  await settleDialog.locator("[data-settle-confirm]").click();
  const callout = page.locator('[data-overview] [data-banner="settled"]');
  await callout.waitFor({ timeout: 10_000 });
  await goComments();
  await reads(groups, [
    ["review", "The whole review", [onReview]],
    [`item ${SPINNER}`, TITLES[SPINNER], [onSection, onDiff.n]],
    [`item ${BUSY}`, TITLES[BUSY], [onBusy.n]],
    [`item ${CARD}`, TITLES[CARD], [onCard.n]],
    [`gone ${GONE}`, "A removed item", [onGone.n]],
  ], "the settled review's page");
  await reads(marks, [[], []], "the sidebar's marks and count on a settled review, which none waits on");
  same(await chips(), SETTLED_CHIPS, "the settled review's filters, which still count by state");
  await comments.locator(`[data-comment-row="${onSection}"] [data-comment-open]`).click();
  await spinner.waitFor();
  await focusIn(`[data-chain-card="${onSection}"]`, "the chain a settled review's row opened");
  await focusedCardInView("the chain a settled review's row opened, in view");
  same(t3.sent().length, sentBefore, "the messages settling this review sent, its threads having answered");
  await say("a settled review has its Comments page with its filters' counts and no mark or count of a reply that waits, and its rows still open their chains in view");

  at("deleting the review the steps made");
  await goOverview();
  await callout.locator("[data-delete-settled]").click();
  await page.locator("[data-delete-dialog] [data-delete-confirm]").click();
  await page.locator("[data-home]").waitFor({ timeout: 10_000 });
  await page.locator(`[data-review-card="${review}"]`).waitFor({ state: "detached", timeout: 10_000 });
  await say("the review the steps made is deleted");
}
