// The round steps of npm run verify:2, in the real window. The user empties the open round the comment steps left,
// starts two chains on one item, reads them in the header's dropdown under the item's title, opens one from there, takes
// one out and requests it again, and sends the round. They read it at work in Underway and on both chains, folded to
// markers in a wide window. The author's run ends with no reply, and they read the round stopped, Retry from a chain, and
// the author's replies land, the first a list, with the notice that shows it. A commit trailed with the first chain
// names it on the item it touched, which opens the chain, and the chain lists that item. A settled review's Send
// changes is off.
import { cli, commit, git, write } from "../lib/harness.mjs";
import { CHAIN_ITEM } from "./chains.mjs";

/** The item the round's chains are on. Its summary's first and last sentences are what the user comments on. */
export const ROUND_ITEM = "dashboard-loading-and-failure";
const itemTitle = "The dashboard keeps its card while orders load, and says so when they fail";
const firstWords = "While orders load, the Orders card shows a skeleton in place of the bare word Loading.";
const secondWords = "On main a failure threw and the page went blank.";
const firstAsk = "Hold the skeleton for 300 ms so it never flashes.";
const firstAgain = "Hold the skeleton for 300 ms, and say so in the summary.";
const secondAsk = "Give the blank page something to do next.";
const listReply = "- Held the skeleton for 300 ms in `Dashboard.tsx`.\n- The summary now says so.";
const plainReply = "The failure now says what to do next, and the page keeps its card.";
/** The item the author's change for the first chain touches, and its title as one plain line. */
const TOUCHED_ITEM = "toast-becomes-notice";
const touchedTitle = "Toast is renamed Notice, and nothing about it changes";
const EMPTY = "Nothing is requested yet. Select words on an item, press Comment, and confirm with Request change. Each request waits here until you send it.";
const MARGIN_WIDTH = 2000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const windowSize = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
const resizeWindow = (app, width) => app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, BrowserWindow.getAllWindows()[0].getSize()[1]), width);

/** Runs the steps. They leave the open round empty and no round underway. */
export async function roundSteps({ app, page, t3, seed, env, shot, say, at, same, openItem, openReview }, { whole }) {
  const itemPage = page.locator(`[data-item-page="${ROUND_ITEM}"]`);
  const send = page.locator("[data-send-changes]");
  const count = page.locator("[data-send-count]");
  const menu = page.locator("[data-rounds-menu]");
  const popup = page.locator("[data-rounds-popup]");
  const box = page.locator("[data-chain-box]");
  const card = (n) => itemPage.locator(`[data-chain-card="${n}"]`);
  const hint = page.locator('[data-slot="tooltip-content"]');

  /** Waits until `read()` gives `want`, and fails with what it gave last. */
  const reads = async (read, want, what, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const got = await read().catch(() => null);
      if (JSON.stringify(got) === JSON.stringify(want)) return;
      if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      await sleep(100);
    }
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
  /** The open round as the dropdown lists it: each heading with the words of its rows. */
  const groups = () => popup.locator("[data-round-group]").evaluateAll((all) => all.map((group) => [group.querySelector("[data-round-group-title]").textContent, [...group.querySelectorAll("[data-round-words]")].map((row) => row.textContent)]));
  /** Each round underway: its number, its status, its line and whether it offers Retry. */
  const underway = () =>
    popup.locator("[data-underway-round]").evaluateAll((all) => all.map((round) => [Number(round.dataset.underwayRound), round.dataset.roundStatus, round.querySelector("[data-underway-line]").textContent, round.querySelector("[data-round-retry]") !== null]));
  /** Each marker on the item: its chain and the chain's state. */
  const markers = () => itemPage.locator("[data-chain-marker]").evaluateAll((all) => all.map((el) => [Number(el.dataset.chainMarker), el.dataset.chainState]));
  /** A card's state and its entries, oldest first, as who wrote each and its words. */
  const cardWords = async (n) => [await card(n).locator("[data-chain-state]").first().innerText(), await card(n).locator("[data-chain-entry]").evaluateAll((all) => all.map((li) => [li.querySelector("[data-chain-who]").textContent, li.querySelector("[data-chain-text]").textContent]))];
  /** The dropdown gives the focus back to its trigger as it closes, which opens that trigger's own hint. This shuts it. */
  const noHint = async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => document.querySelector('[data-slot="tooltip-content"]') === null, null, { timeout: 5000 }).catch(async () => {
      throw new Error(`a hint stays open: ${await hint.allInnerTexts()}`);
    });
  };
  const blockedHint = async () => {
    await noHint();
    await page.locator("[data-send-blocked]").hover();
    await hint.waitFor();
    const text = await hint.innerText();
    await page.mouse.move(0, 0);
    await hint.waitFor({ state: "detached" });
    return text;
  };
  /** Selects `words` in the item's summary and starts a chain on them with C, answering the new chain's number. */
  const comment = async (words, text) => {
    const before = (await markers()).map(([n]) => n);
    await page.evaluate((words) => {
      const walker = document.createTreeWalker(document.querySelector("[data-item-page] [data-item-summary]"), NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = node.data.indexOf(words);
        if (at === -1) continue;
        node.parentElement.scrollIntoView({ block: "center" });
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        return;
      }
      throw new Error(`the summary has no "${words}"`);
    }, words);
    await page.locator("[data-dive-pill]").waitFor({ timeout: 5000 });
    await page.keyboard.press("c");
    await box.waitFor({ timeout: 5000 });
    await page.keyboard.type(text);
    await page.keyboard.press("Control+Enter");
    await box.waitFor({ state: "detached", timeout: 10_000 });
    await reads(async () => (await markers()).length, before.length + 1, "the markers once the chain starts");
    return (await markers()).map(([n]) => n).find((n) => !before.includes(n));
  };

  at("a row opens a chain about the whole item, in view");
  await openReview();
  // The item was on the page last, so it shows the moment the row asks for it.
  await openItem(CHAIN_ITEM);
  await page.locator("[data-review-title]").click();
  await page.locator("[data-overview]").first().waitFor();
  await openMenu();
  await popup.locator(`[data-round-row="${whole}"] [data-round-open]`).click();
  await popup.waitFor({ state: "hidden" });
  const wholeCard = page.locator(`[data-item-page="${CHAIN_ITEM}"] [data-comments-list] [data-chain-card="${whole}"]`);
  await wholeCard.waitFor({ timeout: 10_000 });
  await page.waitForFunction((n) => document.activeElement?.closest(`[data-comments-list] [data-chain-card="${n}"]`) != null, whole, { timeout: 5000 });
  await reads(() => wholeCard.evaluate((el) => {
    const card = el.getBoundingClientRect();
    const view = el.closest("[data-page-scroll]").getBoundingClientRect();
    return card.top >= view.top && card.bottom <= view.bottom;
  }), true, "the card under Comments wholly in view");
  await say("a row for a chain about the whole item opens its card under Comments, in view, with the focus in it");

  at("the open round the comment steps left");
  await openItem(ROUND_ITEM);
  await openMenu();
  for (let left = await popup.locator("[data-round-take-out]").count(); left > 0; left -= 1) {
    await popup.locator("[data-round-take-out]").first().click();
    await reads(() => popup.locator("[data-round-take-out]").count(), left - 1, "the rows left once one is taken out");
  }
  same([await popup.locator("[data-rounds-empty]").innerText(), await popup.locator("[data-underway]").count()], [EMPTY, 0], "the dropdown with nothing in it");
  await closeMenu();
  await reads(async () => [await count.innerText(), await send.isDisabled()], ["0", true], "Send changes with an empty round");
  same(await blockedHint(), "Nothing to send. Comment on the item's words and press Request change", "Send changes' hint with an empty round");
  await say("taking every chain out of the open round empties the dropdown, which says how to make a request, and Send changes is off with a hint that says why");

  at("two chains on one item");
  const first = await comment(firstWords, firstAsk);
  const second = await comment(secondWords, secondAsk);
  await reads(() => count.innerText(), "2", "the count on Send changes");
  await reads(() => send.isDisabled(), false, "Send changes with two requests");
  await openMenu();
  same(await groups(), [[itemTitle, [firstAsk, secondAsk]]], "the dropdown's rows under their item's title");
  await shot("round-dropdown");
  await closeMenu();
  await say("two requests on one item count 2 on Send changes, and the dropdown lists both under the item's title");

  at("a row of the dropdown opens its chain on its item");
  await page.locator("[data-review-title]").click();
  await page.locator("[data-overview]").first().waitFor();
  await openMenu();
  await popup.locator(`[data-round-row="${second}"] [data-round-open]`).click();
  await popup.waitFor({ state: "hidden" });
  const opened = itemPage.locator(`[role="dialog"][data-chain-card="${second}"]`);
  await opened.waitFor({ timeout: 10_000 });
  await page.waitForFunction((n) => document.activeElement?.closest(`[data-chain-card="${n}"]`) != null, second, { timeout: 5000 });
  same(await opened.locator("[data-chain-quote]").innerText(), secondWords, "the chain the row opened");
  await page.keyboard.press("Escape");
  await opened.waitFor({ state: "detached" });
  await openItem(CHAIN_ITEM);
  await openItem(ROUND_ITEM);
  await reads(async () => (await markers()).length, 2, "the markers on the item again");
  await sleep(500);
  same(await itemPage.locator("[data-chain-card]").count(), 0, "a card open on coming back to the item");
  await say("a row of the dropdown opens its item and that chain's card, with the focus in it, and the card stays shut on coming back to the item");

  at("taking a chain out of the round and requesting it again");
  await openMenu();
  await popup.locator(`[data-round-row="${first}"] [data-round-take-out]`).click();
  await reads(groups, [[itemTitle, [secondAsk]]], "the dropdown once the first chain is out");
  await closeMenu();
  await reads(() => count.innerText(), "1", "the count once a chain is out of the round");
  await itemPage.locator(`[data-chain-marker="${first}"]`).click();
  await card(first).waitFor();
  await reads(() => cardWords(first), ["Open", [["You commented", firstAsk]]], "the chain taken out, its words a comment");
  await page.keyboard.type(firstAgain);
  await page.keyboard.press("Control+Enter");
  await reads(() => count.innerText(), "2", "the count once the chain is requested again");
  // The count is in the header and the card draws the chain's own view, so the card can draw its new entry a moment later.
  await reads(() => cardWords(first), ["Open", [["You commented", firstAsk], ["You asked for a change", firstAgain]]], "the chain requested again");
  await page.keyboard.press("Escape");
  await card(first).waitFor({ state: "detached" });
  await say("Take out drops a chain from the round and leaves its words as a comment, and new words in it request it again");

  at("sending the round");
  const roundHead = [`[review] review ${seed.review} · round 1`, "The user asks for changes in 2 comment chains.", "", `Handle with the use-review skill: run \`review context ${seed.review}\`.`];
  const sentBefore = t3.sent().length;
  // Send changes is drawn afresh, off, once the round has gone, so a pointer click that Playwright retries would find it off.
  await noHint();
  await send.evaluate((el) => el.click());
  await reads(() => Promise.resolve(t3.sent().slice(sentBefore).filter((m) => m.message.startsWith(roundHead[0])).length), 1, "the round's messages to T3", 30_000);
  const message = t3.sent().slice(sentBefore).find((m) => m.message.startsWith(roundHead[0]));
  same(message.message.split("\n").slice(0, 4), roundHead, "the message the fake T3 was sent");
  const author = message.thread;
  await reads(() => count.innerText(), "0", "the count once the round is sent");
  await openMenu();
  await reads(underway, [[1, "working", " · The author is at work on it", false]], "Underway once the round is sent", 30_000);
  same(await popup.locator('[data-underway-round="1"] [data-round-words]').allInnerTexts(), [firstAgain, secondAsk], "the chains of the round underway");
  await shot("round-underway");
  await closeMenu();
  await reads(markers, [[first, "working"], [second, "working"]], "the chains once their round is sent");
  await say("Send changes sends the round to the author as one message, Underway reads it at work, and both chains read Working");

  at("working chains in a wide window");
  const [firstWidth] = await windowSize(app);
  await resizeWindow(app, MARGIN_WIDTH);
  const margin = itemPage.locator("[data-chain-margin]");
  await margin.waitFor({ timeout: 10_000 });
  await reads(() => margin.locator("[data-margin-chain]").evaluateAll((all) => all.map((el) => [Number(el.dataset.marginChain), el.querySelector("[data-chain-marker]")?.dataset.chainState ?? "card"])), [[first, "working"], [second, "working"]], "the working chains in the margin");
  await resizeWindow(app, firstWidth);
  await margin.waitFor({ state: "detached", timeout: 10_000 });
  await say("in a window wide enough for the margin, both working chains fold to their markers");

  at("the author's run ends with no reply");
  t3.finish(author);
  await openMenu();
  await reads(underway, [[1, "stopped", " · The author stopped with 2 comments unanswered", true]], "Underway once the author's run ends", 30_000);
  await shot("round-stopped");
  await closeMenu();
  await reads(markers, [[first, "open"], [second, "open"]], "the chains once the round stops");
  await noHint();
  await itemPage.locator(`[data-chain-marker="${second}"]`).click();
  await card(second).waitFor();
  same(
    [await card(second).locator("[data-chain-state]").first().innerText(), await card(second).locator("[data-chain-round-line]").innerText(), await card(second).locator("[data-chain-retry]").innerText()],
    ["Open", "Round 1 stopped before the author replied to this.", "Retry"],
    "a chain whose round stopped",
  );
  await shot("round-stopped-chain");
  await say("once the author's run ends with no reply, Underway reads stopped with Retry, and each chain reads Open with the reason and Retry");

  at("Retry from a card in the margin, and the author's replies");
  await page.keyboard.press("Escape");
  await resizeWindow(app, MARGIN_WIDTH);
  await margin.waitFor({ timeout: 10_000 });
  const marginRetry = margin.locator(`[data-margin-chain="${second}"] [data-chain-retry]`);
  await marginRetry.waitFor({ timeout: 10_000 });
  const resentBefore = t3.sent(author).length;
  await marginRetry.click();
  await reads(() => Promise.resolve(t3.sent(author).length), resentBefore + 1, "the round sent again", 30_000);
  same(t3.sent(author).at(-1).message.split("\n").slice(0, 4), roundHead, "the message Retry sent");
  await reads(markers, [[first, "working"], [second, "working"]], "the chains once the round is sent again", 30_000);
  await reads(() => page.evaluate((n) => document.activeElement?.matches(`[data-chain-marker="${n}"]`) ?? false, second), true, "the focus on the marker the retried chain folds to");
  await resizeWindow(app, firstWidth);
  await margin.waitFor({ state: "detached", timeout: 10_000 });
  const asAuthor = { ...env, T3CODE_THREAD_ID: author };
  const replied = cli(asAuthor, ["reply", seed.review, String(first), "--", listReply]);
  if (replied.code !== 0) throw new Error(`review reply exited ${replied.code}: ${replied.stdout}${replied.stderr}`);
  const notice = page.locator('[data-slot="toast"]').filter({ hasText: "A comment has a reply" });
  await notice.waitFor({ timeout: 10_000 });
  same(await notice.locator("p").nth(1).innerText(), "- Held the skeleton for 300 ms in Dashboard.tsx. - The summary now says so.", "the notice's words");
  await reads(markers, [[first, "waiting"], [second, "working"]], "the chains once the first has a reply");
  same(await card(first).count(), 0, "a card the reply opened by itself");
  await notice.getByRole("button", { name: "Show" }).click();
  await card(first).waitFor();
  const reply = card(first).locator('[data-chain-entry="reply"]');
  same(
    [await card(first).locator("[data-chain-state]").first().innerText(), await reply.locator("[data-chain-who]").innerText(), await reply.locator("[data-markdown] ul > li").allInnerTexts(), await reply.locator("[data-markdown] code").allInnerTexts()],
    ["Waiting", "The author replied", ["Held the skeleton for 300 ms in Dashboard.tsx.", "The summary now says so."], ["Dashboard.tsx"]],
    "the reply drawn as a list",
  );
  await shot("round-reply");
  await page.keyboard.press("Escape");
  await openMenu();
  await reads(underway, [[1, "working", " · The author is at work on it", false]], "Underway while one chain is owed a reply");
  await closeMenu();
  const last = cli(asAuthor, ["reply", seed.review, String(second), "--", plainReply]);
  if (last.code !== 0) throw new Error(`review reply exited ${last.code}: ${last.stdout}${last.stderr}`);
  await reads(markers, [[first, "waiting"], [second, "waiting"]], "the chains once both have replies");
  await openMenu();
  same([await popup.locator("[data-underway]").count(), await popup.locator("[data-rounds-empty]").innerText()], [0, EMPTY], "the dropdown once both chains have replies");
  await closeMenu();
  await noHint();
  await page.locator('[data-slot="toast"] [data-toast-close]').click();
  await say("Retry from a card in the margin sends the round again and leaves the focus on the marker the chain folds to, a reply lands with a notice whose Show opens the chain, Waiting, with its list drawn as a list, and Underway empties once both chains have replies");

  at("an item the author's change for a chain touched");
  const tipBefore = git(seed.repo, "rev-parse", "HEAD");
  write(seed.repo, "src/components/Notice.tsx", "export function Notice({ children }: { children: string }) {\n  return <div className=\"toast\" data-hold-ms={300}>{children}</div>;\n}\n");
  commit(seed.repo, `Hold the skeleton for 300 ms\n\nThe notice holds as long, so the two never flash apart.\n\nReview-Comment: ${seed.review}/${first}`);
  const touchedPage = page.locator(`[data-item-page="${TOUCHED_ITEM}"]`);
  const changedFor = touchedPage.locator(`[data-changed-for="${first}"]`);
  await openItem(TOUCHED_ITEM);
  await changedFor.waitFor({ timeout: 30_000 });
  same(
    [await changedFor.innerText(), await touchedPage.evaluate((el) => [...el.querySelectorAll("[data-banner], [data-changed-for], [data-item-head]")].map((one) => one.dataset.banner ?? (one.hasAttribute("data-item-head") ? "head" : "changed for")))],
    [`Changed for a comment on ${itemTitle}`, ["behind", "changed for", "head"]],
    "the line on the touched item, under its banners and above its title",
  );
  await shot("chain-touched-line");
  await changedFor.locator("[data-changed-for-item]").click();
  await card(first).waitFor({ timeout: 10_000 });
  const also = card(first).locator("[data-chain-also]");
  same(
    [await also.locator("p").innerText(), await also.locator("[data-chain-also-item]").allInnerTexts(), await card(first).evaluate((el) => [...el.querySelectorAll("[data-chain-entry], [data-chain-also]")].map((one) => one.dataset.chainEntry ?? "also").slice(-2))],
    ["Also changed for this comment", [touchedTitle], ["reply", "also"]],
    "the chain open on its item, listing the touched item under the author's reply",
  );
  await card(first).scrollIntoViewIfNeeded();
  await shot("chain-touched-list");
  await also.locator(`[data-chain-also-item="${TOUCHED_ITEM}"]`).click();
  await touchedPage.waitFor({ timeout: 10_000 });
  git(seed.repo, "reset", "-q", "--hard", tipBefore);
  await changedFor.waitFor({ state: "detached", timeout: 30_000 });
  await say("a commit trailed with a chain names the chain's item on the item it touched, under its banners, that line opens the chain on its own item, and the chain lists the touched item, which opens it");

  at("the header at the window's smallest width");
  await resizeWindow(app, 1100);
  await reads(async () => (await windowSize(app))[0], 1100, "the window at its smallest width");
  const header = await page.evaluate(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    const actions = document.querySelector("[data-header-actions]");
    const controls = [...actions.querySelectorAll("button")].filter((b) => b.offsetParent !== null);
    return {
      overlap: box("[data-breadcrumb]").right > box("[data-header-actions]").left,
      past: box("[data-send-changes]").right > box("[data-topbar]").right,
      last: controls.at(-1)?.hasAttribute("data-send-changes") ?? false,
      next: box("[data-next-unreviewed]").width > 0,
      // The item's step shrinks with the others rather than going to nothing.
      item: box("[data-breadcrumb] span[aria-current=page]").width >= 48,
    };
  });
  same(header, { overlap: false, past: false, last: true, next: true, item: true }, "the header at the window's smallest width");
  await shot("round-header-narrow");
  await resizeWindow(app, firstWidth);
  await say("at the window's smallest width the breadcrumb gives way, and Send changes stays the last control in the header");
}

/** On a settled review, Send changes is off and says why. */
export async function settledRounds({ page, same }) {
  const send = page.locator("[data-send-changes]");
  same(await send.isDisabled(), true, "Send changes on a settled review");
  await page.evaluate(() => document.activeElement?.blur());
  await page.locator("[data-send-blocked]").hover();
  const hint = page.locator('[data-slot="tooltip-content"]');
  await hint.waitFor();
  same(await hint.innerText(), "This review is settled, so it takes no changes", "Send changes' hint on a settled review");
  await page.mouse.move(0, 0);
  await hint.waitFor({ state: "detached" });
}
