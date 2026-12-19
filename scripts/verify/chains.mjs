// The comment chain steps of npm run verify:2, in the real window. The user selects words and finds Learn and
// Comment, starts a chain with C and reads its marker beside the quote, opens its card, adds words, approves, and adds
// words again. They start a chain about the whole item, one from the viewer's diff and two from the box under a question, have a start
// refused, and shut the row of Also on file a chain was made in. In a window wide enough for the margin they read chains as cards
// beside their quotes, stacked, folded to a marker once approved, and back to markers while the viewer narrows the
// column. In a window where the margin fits only beside content moved left, they read the content and the verdict bar
// move for an item's first chain and stay put after, and centred again on an item with no chain. A settled review
// shows its chains and takes nothing.

import { MARGIN_WIDTH, reads, resizeWindow, sleep, windowSize } from "../lib/harness.mjs";

/** The item the chains are on: it has costs and reasons in Also on file, a question under Needs you and a file in the review's diff. */
export const CHAIN_ITEM = "spinner-busy-state";
/** Windows this wide, with the sidebar open, fit the margin only once the content moves left of centre. */
const SHIFT_WIDTH = 1560;
const RESIZED_WIDTH = 1500;

const firstCost = "It has no reduced-motion variant yet.";
const question = "Should the spinner stop turning under prefers-reduced-motion, or fade instead?";
const pro = "One mark for busy, and it is announced.";

/** Runs the steps and answers the chains it made, for the settled review to show. It leaves no words in any box. */
export async function chainSteps({ app, page, shot, say, at, same, openItem, openReview, expectLog }) {
  const itemPage = page.locator(`[data-item-page="${CHAIN_ITEM}"]`);
  const section = (id) => itemPage.locator(`[data-section="${id}"]`);
  const pill = page.locator("[data-dive-pill]");
  const box = page.locator("[data-chain-box]");
  const marker = (n) => itemPage.locator(`[data-chain-marker="${n}"]`);
  const card = (n) => itemPage.locator(`[data-chain-card="${n}"]`);
  const foot = itemPage.locator("[data-comments]");
  const inItem = (selector) => `[data-item-page="${CHAIN_ITEM}"] ${selector}`;

  const focusIn = (selector, what) =>
    page.waitForFunction((sel) => document.activeElement?.closest(sel) != null, selector, { timeout: 5000 }).catch(() => {
      throw new Error(`${what} doesn't have the focus`);
    });
  /** Each marker on the page: its chain, the chain's state, and whether it sits by its quote or at its section's top. */
  const markers = () => itemPage.locator("[data-chain-marker]").evaluateAll((all) => all.map((el) => [Number(el.dataset.chainMarker), el.dataset.chainState, el.dataset.markerAt]));
  /** A card's state and its entries, oldest first, as who wrote each and its words. */
  const cardWords = async (n) => [await card(n).locator("[data-chain-state]").innerText(), await card(n).locator("[data-chain-entry]").evaluateAll((all) => all.map((li) => [li.querySelector("[data-chain-who]").textContent, li.querySelector("[data-chain-text]").textContent]))];
  /** How far a marker's top sits from the top of `selector`'s first line, or of the element itself with `whole`. */
  const offset = (n, selector, whole = false) =>
    page.evaluate(
      ([n, sel, whole]) => {
        const el = document.querySelector(sel);
        const range = document.createRange();
        range.selectNodeContents(el);
        const top = whole ? el.getBoundingClientRect().top : range.getClientRects()[0].top;
        return Math.round(document.querySelector(`[data-chain-marker="${n}"]`).getBoundingClientRect().top - top);
      },
      [n, selector, whole],
    );
  const select = (selector) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el === null) throw new Error(`nothing matches ${sel}`);
      el.scrollIntoView({ block: "center" });
      getSelection().selectAllChildren(el);
      return getSelection().toString();
    }, selector);
  const unselect = () => page.evaluate(() => getSelection().removeAllRanges());
  const told = async () => ((await itemPage.locator("[data-chain-live]").textContent()) ?? "").replaceAll(" ", "").trim();
  const foldIs = (id) => section(id).getAttribute("data-fold");
  const setFold = async (id, want) => {
    if ((await foldIs(id)) !== want) await section(id).locator("[data-fold-toggle]").click();
    await reads(() => foldIs(id), want, `the ${id} fold`);
  };
  /** The chain the window started last, once its marker shows. */
  const newMarker = async (before, what) => {
    await reads(async () => (await markers()).length, before.length + 1, what);
    const known = new Set(before.map(([n]) => n));
    return (await markers()).find(([n]) => !known.has(n));
  };

  at("the item the chains are on");
  await openReview();
  await openItem(CHAIN_ITEM);
  const foldsBefore = { risk: await foldIs("risk"), weigh: await foldIs("weigh") };
  same(await markers(), [], "the markers before any comment");

  // ---- 1. a selection under What it costs offers Learn and Comment, and C starts a chain ----
  at("a selection under What it costs");
  await setFold("risk", "open");
  same(await select(inItem('[data-section="risk"] li')), firstCost, "the words selected under What it costs");
  await pill.waitFor({ timeout: 5000 });
  same(
    await pill.evaluate((el) => [...el.querySelectorAll("button")].map((b) => [b.innerText.replace(/\s+/g, " ").trim(), b.tabIndex, b.getAttribute("aria-keyshortcuts")])),
    [
      ["Learn D", -1, "D"],
      ["Comment C", -1, "C"],
    ],
    "the two buttons a selection gets",
  );
  await page.keyboard.press("c");
  await box.waitFor({ timeout: 5000 });
  await focusIn("[data-chain-box]", "the comment box");
  same(
    await box.evaluate((el) => [el.getAttribute("role"), el.getAttribute("aria-modal"), document.getElementById(el.getAttribute("aria-labelledby"))?.textContent, document.getElementById(el.getAttribute("aria-describedby"))?.textContent]),
    ["dialog", "false", "Comment", firstCost],
    "the comment box as a screen reader meets it",
  );
  same(await page.evaluate(() => [CSS.highlights.has("comment"), getSelection().isCollapsed]), [true, true], "the selection, painted while the box is open");
  same([await box.locator("[data-chain-confirm]").innerText(), await box.locator("[data-chain-confirm]").isDisabled()], ["Request change", true], "the box's one confirm button, off while the box is empty");
  await page.keyboard.type("Add a reduced-motion variant before this lands.");
  await shot("chain-box");
  await page.keyboard.press("Control+Enter");
  await box.waitFor({ state: "detached", timeout: 10_000 });
  const [risk] = await newMarker([], "the marker of the chain under What it costs");
  same(await markers(), [[risk, "open", "quote"]], "the marker of the chain under What it costs");
  same(await offset(risk, inItem('[data-section="risk"] li')), 0, "how far the marker sits from its quote's first line");
  const edge = await page.evaluate((n) => [document.querySelector(`[data-chain-marker="${n}"]`).getBoundingClientRect().left, document.querySelector("[data-item-blocks]").getBoundingClientRect().right], risk);
  if (edge[0] <= edge[1]) throw new Error(`the marker sits at ${edge[0]} px, inside the content, which ends at ${edge[1]} px`);
  await focusIn(`[data-chain-marker="${risk}"]`, "the new chain's marker");
  same(await page.evaluate(() => CSS.highlights.has("comment")), false, "the painted words once the box has gone");
  await reads(told, "Comment added. Its marker sits by What it costs.", "what a screen reader hears once the chain starts");
  await shot("chain-marker");
  await say("a selection under What it costs offers Learn and Comment, C opens the box at it, and Request change starts a chain whose marker sits on the content's edge, level with the quote");

  // ---- 2. the card, its words, Approve, and words that clear the approval ----
  at("the chain's card");
  await marker(risk).click();
  await card(risk).waitFor();
  await focusIn(`[data-chain-card="${risk}"] [data-chain-words]`, "the card's box");
  same(await card(risk).locator("[data-chain-quote]").innerText(), firstCost, "the words the card quotes");
  same(await cardWords(risk), ["Open", [["You asked for a change", "Add a reduced-motion variant before this lands."]]], "the card as the chain starts");
  same(await marker(risk).getAttribute("aria-expanded"), "true", "the marker of the open card");
  const under = await page.evaluate(
    ([n, sel]) => {
      const words = document.createRange();
      words.selectNodeContents(document.querySelector(sel));
      return Math.round(document.querySelector(`[role="dialog"][data-chain-card="${n}"]`).getBoundingClientRect().top - words.getBoundingClientRect().bottom);
    },
    [risk, inItem('[data-section="risk"] li')],
  );
  same(under, 6, "how far under its quote the card opens, so the quoted words stay in sight");
  await shot("chain-card");
  await page.keyboard.type("And say which one in the summary.");
  await page.keyboard.press("Control+Enter");
  await reads(async () => (await cardWords(risk))[1].length, 2, "the entries once the user's next words are in");
  same(
    await cardWords(risk),
    [
      "Open",
      [
        ["You asked for a change", "Add a reduced-motion variant before this lands."],
        ["You asked for a change", "And say which one in the summary."],
      ],
    ],
    "the card after more words",
  );
  same(await card(risk).locator("[data-chain-words]").inputValue(), "", "the card's box once its words are in");
  await card(risk).locator("[data-chain-approve]").click();
  await reads(async () => (await cardWords(risk))[0], "Approved", "the card's state after Approve");
  same([await card(risk).locator("[data-chain-approve]").count(), await marker(risk).getAttribute("data-chain-state")], [0, "approved"], "Approve gone from an approved chain, and its marker");
  await shot("chain-approved");
  await card(risk).locator("[data-chain-words]").fill("One more: say how it fades.");
  await card(risk).locator("[data-chain-confirm]").click();
  await reads(async () => (await cardWords(risk))[0], "Open", "the card's state after words in an approved chain");
  same([(await cardWords(risk))[1].length, await card(risk).locator("[data-chain-approve]").count(), await marker(risk).getAttribute("data-chain-state")], [3, 1, "open"], "an approval the user's next words cleared");
  await page.keyboard.press("Escape");
  await card(risk).waitFor({ state: "detached" });
  await focusIn(`[data-chain-marker="${risk}"]`, "the marker, once Escape closed its card");
  if ((await page.locator("[data-viewer]").count()) !== 0) throw new Error("Escape in the card closed the viewer");
  await say("the marker opens the card with its state, its quote and the user's words, more words join it, Approve resolves it, and words after Approve clear the approval");

  // ---- 3. Comments at the foot, from C with no selection ----
  at("a comment on the whole item");
  await unselect();
  same(
    await itemPage.evaluate((el) => [...el.querySelectorAll("[data-on-file], [data-comments], [data-section='threads']")].map((one) => (one.matches("[data-on-file]") ? "on file" : one.matches("[data-comments]") ? "comments" : "threads"))),
    ["on file", "comments", "threads"],
    "where Comments sits",
  );
  await page.locator("body").press("c");
  await focusIn("[data-comments-new]", "the box at the foot, after C with no selection");
  await page.keyboard.type("Every busy state should use this one mark.");
  await page.keyboard.press("Control+Enter");
  const whole = foot.locator("[data-comments-list] [data-chain-card]");
  await whole.first().waitFor({ timeout: 10_000 });
  const wholeN = Number(await whole.first().getAttribute("data-chain-card"));
  const wholeWords = [
    await whole.first().locator("[data-chain-state]").innerText(),
    await foot.locator(`[data-comments-list] [data-entry-chain="${wholeN}"] [data-chain-entry]`).evaluateAll((all) => all.map((li) => [li.querySelector("[data-chain-who]").textContent, li.querySelector("[data-chain-text]").textContent])),
  ];
  same(wholeWords, ["Open", [["You asked for a change", "Every busy state should use this one mark."]]], "the chain about the whole item, its entry in the conversation and its state under it");
  same([await foot.locator("[data-comments-new] textarea").inputValue(), (await markers()).length], ["", 1], "the foot's box once the chain starts, and no marker for the whole item");
  same(
    [await foot.locator("[data-comments-list] [data-chain-words]").count(), await whole.first().locator("[data-chain-reply]").count(), await foot.locator("[data-comments-new] [data-chain-words]").count(), await foot.locator("[data-comments-new]").getAttribute("data-comments-to")],
    [0, 1, 1, null],
    "one box under Comments, pointed at a new comment, and Reply under the chain in place of a box of its own",
  );
  await foot.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot("chain-comments-foot");
  // The cards under Comments come earlier in the page than a marker's card, so Escape must find the marker's own.
  await marker(risk).click();
  await card(risk).waitFor();
  await focusIn(`[data-chain-card="${risk}"] [data-chain-words]`, "the card's box, with a chain about the whole item on the page");
  await page.keyboard.press("Escape");
  await card(risk).waitFor({ state: "detached" });
  await focusIn(`[data-chain-marker="${risk}"]`, "the marker, once Escape closed its card with a chain about the whole item on the page");
  await say("C with no selection puts the caret in Comments at the foot, after Also on file and before Threads, a chain about the whole item shows there in the conversation with Reply and no box of its own, and Escape in a marker's card still returns the focus to the marker");

  // ---- 4. a chain from the viewer's diff ----
  at("a comment on a selection in the viewer's diff");
  await section("files").locator('[data-diff-open="src/components/Spinner.tsx"]').click();
  const line = page.locator('[data-viewer="diff"] [data-diff-line][data-new="2"]');
  await line.waitFor({ timeout: 10_000 });
  const diffWords = (await select('[data-viewer="diff"] [data-diff-line][data-new="2"]')).trim();
  const viewerPill = page.locator("[data-viewer] [data-dive-pill]");
  await viewerPill.waitFor({ timeout: 5000 });
  await viewerPill.locator("[data-pill-comment]").click();
  const diffBox = page.locator("[data-viewer] [data-chain-box]");
  await diffBox.waitFor({ timeout: 5000 });
  same([await diffBox.getAttribute("data-chain-box"), await diffBox.locator("[data-from-diff] p").innerText(), await diffBox.locator("[data-chain-quote]").innerText()], ["diff", "Selected in the diff of src/components/Spinner.tsx, line 2 as the tip has it.", diffWords], "the box in the viewer, with the file and line");
  await page.keyboard.type("Keep the label in one place.");
  const beforeDiff = await markers();
  await page.keyboard.press("Control+Enter");
  await diffBox.waitFor({ state: "detached", timeout: 10_000 });
  const [fromDiff, , diffAt] = await newMarker(beforeDiff, "the marker of the chain from the diff");
  same([diffAt, await offset(fromDiff, inItem('[data-section="files"]'), true)], ["section", 0], "the marker of a chain from the diff, at the top of The files");
  await focusIn("[data-viewer-body]", "the diff, once the box in it has gone");
  await marker(fromDiff).click();
  await card(fromDiff).waitFor();
  same([await card(fromDiff).locator("[data-from-diff] p").innerText(), await card(fromDiff).locator("[data-chain-quote]").innerText()], ["Selected in the diff of src/components/Spinner.tsx, line 2 as the tip has it.", diffWords], "the card of a chain from the diff");
  await shot("chain-from-diff");
  await card(fromDiff).locator("[data-chain-close]").click();
  await page.locator("[data-viewer-close]").click();
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  await say("a selection in the viewer's diff offers Comment, its box opens in the viewer with the file and line, and its chain's marker sits at the top of The files");

  // ---- 5. the box under a question, Q, a kept draft, a refused start ----
  at("the box under a question of Needs you");
  const asked = section("needs").locator('[data-question="0"]');
  const answerBox = asked.locator("[data-chain-words]");
  const answerButtons = asked.locator("[data-box-buttons]");
  const chip = page.locator("[data-item-bar] [data-needs-chip]");
  same(
    [await answerBox.count(), await answerButtons.isVisible(), await asked.locator("[data-question-status]").count(), await chip.innerText(), await chip.getAttribute("aria-keyshortcuts")],
    [1, false, 0, "Needs you · 1", "Q"],
    "the box under the question, quiet until it has the focus, no status before a reply, and the item bar's count",
  );
  await unselect();
  await page.locator("body").press("q");
  await focusIn(inItem('[data-question="0"] [data-chain-words]'), "the box under the question, after Q");
  same(
    [await answerButtons.isVisible(), await asked.locator("[data-chain-confirm]").innerText(), await page.locator("[data-item-bar] [data-item-back]").count()],
    [true, "Request change", 1],
    "the box's buttons once it has the focus, and Back in the item bar",
  );
  await page.keyboard.type("Stop turning");
  await page.keyboard.press("Escape");
  await focusIn(inItem('[data-section="needs"] [data-section-heading]'), "Needs you's heading, once Escape left the box");
  same([await answerBox.inputValue(), await answerButtons.isVisible()], ["Stop turning", true], "the words Escape kept in the box, which keeps its buttons");
  const tooLong = "x".repeat(4001);
  await answerBox.fill(tooLong);
  // The server answers the refusal with a 400, which the browser notes in the window's console.
  expectLog({ status: 400, route: /\/v1\/ui\/reviews\/[^/]+\/chains$/, what: "the 400 of the refused start" });
  await asked.locator("[data-chain-confirm]").click();
  await asked.locator("[data-chain-reason]").waitFor({ timeout: 10_000 });
  same([await asked.locator("[data-chain-reason]").innerText(), (await answerBox.inputValue()).length], ["Couldn't add your comment. words in a chain are 1 to 4,000 characters", 4001], "a refused start: its reason, and the words still in the box");
  const beforeAnswer = await markers();
  await answerBox.fill("Stop turning. A fade still moves.");
  await asked.locator("[data-chain-confirm]").click();
  const [answered, , answerAt] = await newMarker(beforeAnswer, "the marker of the answer");
  await reads(() => answerBox.inputValue(), "", "the box under the question once its words are in");
  same([answerAt, await offset(answered, inItem('[data-section="needs"] [data-question="0"] p'))], ["quote", 0], "the answer's marker, level with its question");
  await reads(
    async () => [await asked.locator("[data-question-line]").innerText(), await asked.locator("[data-question-show]").innerText(), await chip.locator("[data-needs-replied]").innerText(), await chip.getAttribute("aria-label")],
    ["Request queued. It goes with Send changes", `Show comment ${answered}`, "replied", "Needs you, 1 question, you replied to 1. Go to it"],
    "the line under an answered question, and the item bar's count, which a reply never lowers",
  );
  await asked.locator("[data-question-show]").click();
  await card(answered).waitFor({ timeout: 5000 });
  same((await cardWords(answered))[1], [["You asked for a change", "Stop turning. A fade still moves."]], "the comment Show comment opens");
  await card(answered).locator("[data-chain-close]").click();
  await card(answered).waitFor({ state: "detached" });
  // A second comment on the same sentence wants the same place, so its marker stacks under the first.
  const beforeSecond = await markers();
  await answerBox.click();
  await page.keyboard.type("Or slow it right down.");
  await page.keyboard.press("Control+Enter");
  const [again, , againAt] = await newMarker(beforeSecond, "the marker of the second answer");
  same(
    [againAt, await offset(again, inItem('[data-section="needs"] [data-question="0"] p')), await offset(again, `[data-chain-marker="${answered}"]`, true)],
    ["quote", 28, 28],
    "the second answer's marker: by the same question, stacked one marker and a gap under the first",
  );
  await reads(() => asked.locator("[data-question-show]").innerText(), `Show comment ${again}`, "the line under the question, naming the latest comment");
  await say("Q puts the caret in the box under the question, Escape leaves it with its words kept, a refused start shows why with the words still in the box, an answer reads queued under its question with Show comment and the count stays, and two markers on one sentence stack");

  // ---- 6. a chain in a row of Also on file, and the row shut ----
  at("a chain in a row of Also on file, with the row shut");
  // The caret stays in the box under the question after its words go, as it stays in Comments' box. A mouse that
  // selects words takes the focus from it, which the script's selection does not, so the box lets it go first.
  await answerBox.blur();
  await setFold("weigh", "open");
  same(await select(inItem('[data-section="weigh"] li')), pro, "the words selected under What speaks for it");
  await pill.waitFor({ timeout: 5000 });
  await page.keyboard.press("c");
  await box.waitFor();
  await page.keyboard.type("Say where else it is announced.");
  const beforeFold = await markers();
  await page.keyboard.press("Control+Enter");
  await box.waitFor({ state: "detached", timeout: 10_000 });
  const [inFold, , foldAt] = await newMarker(beforeFold, "the marker of the chain in the row");
  same([foldAt, await offset(inFold, inItem('[data-section="weigh"] li'))], ["quote", 0], "the marker in an open row, level with its quote");
  await setFold("weigh", "shut");
  await reads(async () => (await markers()).find(([n]) => n === inFold)?.[2], "section", "where the marker sits once its row is shut");
  same(await offset(inFold, inItem('[data-section="weigh"]'), true), 0, "the marker of a shut row, by the row's heading");
  await setFold("weigh", "open");
  await reads(async () => (await markers()).find(([n]) => n === inFold)?.[2], "quote", "where the marker sits once the row is open again");
  await say("a chain in a row of Also on file sits level with its quote while the row is open, and by the row while it is shut");

  // A row is open on every item, so the rows go back as the steps found them.
  await setFold("risk", foldsBefore.risk);
  await setFold("weigh", foldsBefore.weigh);

  await marginSteps({ app, page, shot, say, at, same, openItem, reads, focusIn });
  same(await page.evaluate(() => [...document.querySelectorAll("[data-chain-words]")].map((el) => el.value).filter((text) => text !== "")), [], "the words left in any box");
  return { marked: [risk, fromDiff, answered, again, inFold].sort((a, b) => a - b), whole: [wholeN] };
}

/** The item the margin steps comment on, which has no chain before them. Its summary runs over three lines. */
const MARGIN_ITEM = "card-own-header";
const lineOne = "A card's title now sits in a header the card draws itself";
const lineTwo = "the card has a 1px border";
/** The item the content moves left for, which has no chain before the steps, and one that never has a chain. */
const SHIFT_ITEM = "button-two-sizes";
const BARE_ITEM = "toast-becomes-notice";
const shiftWords = "Every button now has 6px corners and one of two heights";
const boxWords = "A busy button shows a spinner before its label and can't be pressed again.";
/** How far left of centre the rule moves the 720 px page for a 320 px card and its 16 px gap, in a column this wide. */
const shiftFor = (column) => Math.max(0, Math.ceil(320 + 16 - (column - 720) / 2));

/**
 * A window wide enough for the margin: each chain is its card beside its quote, cards stack, an approved chain folds to
 * a marker, the card with the focus paints its quote, and the viewer narrows the column back to markers. The content
 * keeps its place and width throughout. A narrower window fits the margin only beside content moved left: the content
 * and the verdict bar move once an item has a chain, and stay put while its chains fold and open. The window goes
 * back to its size after.
 */
async function marginSteps({ app, page, shot, say, at, same, openItem, reads, focusIn }) {
  const itemPage = page.locator("[data-item-page]");
  const box = page.locator("[data-chain-box]");
  const margin = itemPage.locator("[data-chain-margin]");
  const marginCard = (n) => margin.locator(`[data-chain-card="${n}"]`);
  const layout = () => itemPage.locator("[data-chain-layer]").getAttribute("data-chain-layer");
  /** The item head's left edge and width, which no chain may move. */
  const content = () => itemPage.locator("[data-item-head]").evaluate((el) => [Math.round(el.getBoundingClientRect().left), Math.round(el.getBoundingClientRect().width)]);
  /** Finds `words` in the summary and selects them, or answers the top of their first line and the box round them. */
  const inSummary = (words, select = false) =>
    page.evaluate(
      ([words, select]) => {
        const walker = document.createTreeWalker(document.querySelector("[data-item-page] [data-item-summary]"), NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const at = node.data.indexOf(words);
          if (at === -1) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + words.length);
          if (select) {
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            return null;
          }
          const box = range.getBoundingClientRect();
          return { line: range.getClientRects()[0].top, bottom: box.bottom, centre: box.left + box.width / 2 };
        }
        throw new Error(`the summary has no "${words}"`);
      },
      [words, select],
    );
  /** The box of the first element `selector` matches, in window pixels, and the box of what it is placed in. */
  const boxOf = (selector) =>
    page.locator(selector).first().evaluate((el) => {
      const [box, frame] = [el.getBoundingClientRect(), el.offsetParent.getBoundingClientRect()];
      return { top: box.top, bottom: box.bottom, left: box.left, width: box.width, frameLeft: frame.left, frameWidth: frame.width };
    });
  /** Selects `words` inside the summary and starts a chain on them with C. */
  const comment = async (words, text) => {
    // Reopening an item can restore a scroll position below its summary.
    await itemPage.locator("[data-item-summary]").scrollIntoViewIfNeeded();
    await inSummary(words, true);
    await page.locator("[data-dive-pill]").waitFor({ timeout: 5000 });
    await page.keyboard.press("c");
    await box.waitFor({ timeout: 5000 });
    await page.keyboard.type(text);
    const before = await margin.locator("[data-margin-chain]").count().catch(() => 0);
    await page.keyboard.press("Control+Enter");
    await box.waitFor({ state: "detached", timeout: 10_000 });
    await reads(() => margin.locator("[data-margin-chain]").count(), before + 1, "the chains in the margin once one more starts");
    return Number(await page.evaluate(() => document.activeElement?.closest("[data-chain-card]")?.getAttribute("data-chain-card")));
  };
  /** How far the top of a chain in the margin sits from the top of the summary line its quote starts on. */
  const level = async (n, words) => Math.round((await boxOf(`[data-chain-margin] [data-margin-chain="${n}"]`)).top - (await inSummary(words)).line);
  /** The words the chain paint covers, which a card with the focus puts on its quote. */
  const painted = () => page.evaluate(() => (CSS.highlights.has("chain") ? [...CSS.highlights.get("chain")].map((range) => range.toString()) : []));
  /** The top and foot of a chain in the margin, in window pixels. */
  const edgesOf = (n) =>
    margin.locator(`[data-margin-chain="${n}"]`).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
    });

  at("chains in the margin of a wide window");
  const [firstWidth] = await windowSize(app);
  await openItem(MARGIN_ITEM);
  same(await layout(), "markers", `the layout at ${firstWidth} px`);
  await resizeWindow(app, MARGIN_WIDTH);
  await reads(layout, "margin", `the layout at ${MARGIN_WIDTH} px`);
  same(await itemPage.locator("[data-chain-card], [data-chain-marker]").count(), 0, "the chains on the margin's item before any comment");
  const bare = await content();

  const first = await comment(lineOne, "Say what an untitled card draws.");
  await focusIn(`[data-chain-margin] [data-chain-card="${first}"]`, "the new chain's card in the margin");
  same([await level(first, lineOne), await painted()], [0, [lineOne]], "a new card in the margin: level with its quote's line, and its quote painted while it has the focus");
  same(await content(), bare, "the content's left edge and width once a chain exists");
  const edges = await page.evaluate(() => [document.querySelector("[data-item-page] [data-chain-layer]").getBoundingClientRect().right, document.querySelector("[data-chain-margin] [data-chain-card]").getBoundingClientRect().left]);
  same(Math.round(edges[1] - edges[0]), 16, "the gap between the page's edge and a card in the margin");
  await shot("chain-margin");
  await page.evaluate(() => document.activeElement?.blur());
  same(await painted(), [], "the paint once the focus leaves the card");
  const boxes = await page.evaluate((n) => {
    const [mine, fresh] = [document.querySelector(`[data-chain-margin] [data-chain-card="${n}"] [data-chain-words]`), document.querySelector("[data-comments-new] [data-chain-words]")];
    const style = getComputedStyle(mine);
    const inner = mine.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
    return [Math.round(inner / Number.parseFloat(style.lineHeight)), mine.offsetHeight < fresh.offsetHeight];
  }, first);
  same(boxes, [1, true], "a card's box for next words, one line tall with no words and no focus, and shorter than the box for a new comment");
  await say("a window wide enough shows a chain as its card in the margin, level with its quote's line, its box one line tall until it has the focus or words, and the card with the focus paints its quote");

  at("two chains on neighbouring lines");
  const second = await comment(lineTwo, "Say what the border replaces.");
  await reads(async () => (await edgesOf(second)).top - (await edgesOf(first)).bottom, 8, "the gap from the first card's foot to the second's top");
  const wanted = await level(second, lineTwo);
  if (wanted <= 0) throw new Error(`the second card sits ${wanted} px from its quote's line, so it never had to move under the first`);
  await shot("chain-margin-stacked");
  await say("a card whose quote is on the next line starts under the card above it, a gap apart");

  at("an approved chain in the margin");
  await marginCard(first).locator("[data-chain-approve]").click();
  const folded = margin.locator(`[data-chain-marker="${first}"]`);
  await folded.waitFor({ timeout: 10_000 });
  await focusIn(`[data-chain-marker="${first}"]`, "the marker an approved card folded to");
  same([await marginCard(first).count(), await folded.getAttribute("data-chain-state"), await level(first, lineOne)], [0, "approved", 0], "the approved chain, folded to a marker level with its quote");
  await reads(async () => (await edgesOf(second)).top - (await edgesOf(first)).bottom, 8, "the second card once the first folded to a marker");
  await folded.click();
  await marginCard(first).waitFor();
  await focusIn(`[data-chain-margin] [data-chain-card="${first}"]`, "the approved chain's card, opened from its marker");
  same([await marginCard(first).locator("[data-chain-state]").innerText(), await marginCard(first).locator("[data-chain-approve]").count(), await painted()], ["Approved", 0, [lineOne]], "the approved chain's card in the margin");
  same(await content(), bare, "the content's left edge and width with a card open");
  await page.keyboard.press("Escape");
  await focusIn(`[data-chain-marker="${first}"]`, "the marker, once Escape folded the card");
  same([await marginCard(first).count(), await painted()], [0, []], "the card folded again, and its paint gone");
  await say("Approve folds a card in the margin to a marker level with its quote, the marker opens it there, and Escape folds it again");

  at("the viewer narrowing the column under an open card");
  await folded.click();
  await marginCard(first).waitFor();
  await focusIn(`[data-chain-margin] [data-chain-card="${first}"]`, "the approved chain's card, opened again from its marker");
  // A click from the script presses nothing on the page, so the focus stays in the card while the viewer narrows the column.
  await itemPage.locator("[data-open-diffs]").evaluate((button) => button.click());
  await page.locator("[data-viewer]").waitFor();
  await reads(layout, "markers", "the layout with the viewer open");
  same(await page.locator("[role='dialog'][data-chain-card]").count(), 0, "the cards over the content once the column narrowed under a card open in the margin");
  await focusIn(`[data-chain-marker="${first}"]`, "the chain's marker, once the column narrowed under its open card");
  same([await margin.count(), await itemPage.locator("[data-chain-marker]").evaluateAll((all) => all.map((el) => Number(el.dataset.chainMarker)).sort((a, b) => a - b))], [0, [first, second].sort((a, b) => a - b)], "the chains as markers with the viewer open");
  await shot("chain-margin-narrow");
  await page.locator("[data-viewer-close]").click();
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  await reads(layout, "margin", "the layout once the viewer shuts");
  await reads(async () => [await marginCard(second).count(), await margin.locator(`[data-chain-marker="${first}"]`).count(), await content()], [1, 1, bare], "the margin again once the viewer shuts, with the content where it was");
  await say("opening the viewer narrows the column so the chains fold to markers and a card open in the margin closes with the focus on its marker, and shutting the viewer brings the margin back");

  /** The column the page sits in: its width and its edges in window pixels, and the window's inner width. */
  const columnOf = () =>
    page.locator("[data-page-scroll]").evaluate((pane) => {
      const style = getComputedStyle(pane);
      const frame = pane.getBoundingClientRect();
      const column = pane.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      const centre = frame.left + frame.width / 2;
      return { column: Math.round(column), left: centre - column / 2, right: centre + column / 2, window: window.innerWidth };
    });
  /**
   * How far left of the column's centre the page sits, its width, how far the verdict bar's column sits from the
   * page's left edge, and the transitions moving the page now.
   */
  const place = () =>
    page.locator("[data-page-scroll]").evaluate((pane) => {
      const content = pane.firstElementChild;
      const [frame, box] = [pane.getBoundingClientRect(), content.getBoundingClientRect()];
      return {
        moved: Math.round(frame.left + frame.width / 2 - box.width / 2 - box.left),
        width: Math.round(box.width),
        bar: Math.round(document.querySelector("[data-verdict-bar] > div").getBoundingClientRect().left - box.left),
        gliding: content.getAnimations().length,
      };
    });
  /** The transitions the page and the verdict bar's column started since the last call, by the property each moves. */
  const glides = () =>
    page.evaluate(() => {
      const started = window.glides ?? [];
      if (window.glides === undefined) document.addEventListener("transitionrun", (e) => e.target.matches("[data-page-scroll] > div, [data-verdict-bar] > div") && window.glides.push(e.propertyName), true);
      window.glides = [];
      return started;
    });
  /** How far a box over the content sits under the words `words` of the summary, and how far its centre is off theirs. */
  const under = async (selector, words) => {
    const [them, box] = [await inSummary(words), await boxOf(selector)];
    return [Math.round(box.top - them.bottom), Math.round(box.left + box.width / 2 - them.centre)];
  };

  at("the content moving left for the margin");
  await resizeWindow(app, SHIFT_WIDTH);
  await openItem(SHIFT_ITEM);
  await reads(layout, "margin", `the layout at ${SHIFT_WIDTH} px`);
  const { column, window: inner } = await columnOf();
  const shift = shiftFor(column);
  if (shift <= 0) throw new Error(`a ${SHIFT_WIDTH} px window gives a ${column} px column, where the content needn't move for the margin`);
  same(await place(), { moved: 0, width: 720, bar: 0, gliding: 0 }, `the content on an item with no chain, centred in a ${column} px column`);
  await glides();
  const moving = await comment(shiftWords, "Say which buttons keep 36px.");
  await focusIn(`[data-chain-margin] [data-chain-card="${moving}"]`, "the first chain's card in the margin");
  await reads(place, { moved: shift, width: 720, bar: 0, gliding: 0 }, "the content and the verdict bar once the item has a chain");
  same(await glides(), ["translate", "translate"], "the content and the verdict bar glide to the place the first chain asks for");
  const [layer, marginBox, bounds] = [await boxOf("[data-item-page] [data-chain-layer]"), await boxOf("[data-chain-margin] [data-chain-card]"), await columnOf()];
  same([Math.round(marginBox.left - layer.left - layer.width), marginBox.left >= bounds.left && marginBox.left + marginBox.width <= bounds.right], [16, true], "the card 16 px off the moved content's edge, wholly inside the column");
  same(await level(moving, shiftWords), 0, "the card level with its quote's line in the moved content");
  await shot("chain-margin-shifted");
  await say(`in a ${SHIFT_WIDTH} px window (${inner} px inside) the margin fits beside content moved ${shift} px left of centre in its ${column} px column, the verdict bar moves with it, and the content keeps its width`);

  at("the moved content while its chains fold and open");
  await marginCard(moving).locator("[data-chain-approve]").click();
  const foldedMoving = margin.locator(`[data-chain-marker="${moving}"]`);
  await foldedMoving.waitFor({ timeout: 10_000 });
  await focusIn(`[data-chain-marker="${moving}"]`, "the marker the approved card folded to");
  same(await place(), { moved: shift, width: 720, bar: 0, gliding: 0 }, "the content once its only chain folded to a marker");
  await foldedMoving.click();
  await marginCard(moving).waitFor();
  await focusIn(`[data-chain-margin] [data-chain-card="${moving}"]`, "the approved chain's card, opened from its marker");
  same(await place(), { moved: shift, width: 720, bar: 0, gliding: 0 }, "the content with the card open from its marker");
  await page.keyboard.press("Escape");
  await focusIn(`[data-chain-marker="${moving}"]`, "the marker, once Escape folded the card");
  same(await place(), { moved: shift, width: 720, bar: 0, gliding: 0 }, "the content once the card folded again");
  await say("approving the chain, opening it from its marker and folding it again leave the moved content where it is");

  at("a box and a card over the moved content");
  await inSummary(boxWords, true);
  await page.locator("[data-dive-pill]").waitFor({ timeout: 5000 });
  await page.keyboard.press("c");
  await box.waitFor({ timeout: 5000 });
  same(await under("[data-chain-box]", boxWords), [6, 0], "the comment box under its selection in the moved content, centred on it");
  await page.keyboard.press("Escape");
  await box.waitFor({ state: "detached" });
  await itemPage.locator("[data-open-diffs]").evaluate((button) => button.click());
  await page.locator("[data-viewer]").waitFor();
  await reads(layout, "markers", "the layout with the viewer open");
  await reads(async () => (await place()).moved, 0, "the content centred again once the viewer narrowed the column");
  await itemPage.locator(`[data-chain-strip] [data-chain-marker="${moving}"]`).click();
  const over = `[role="dialog"][data-chain-card="${moving}"]`;
  await page.locator(over).waitFor();
  // A quote at the start of a line has its centre nearer the edge than half a card, so the card stops at the layer's left edge.
  const [quote, overBox] = [await inSummary(shiftWords), await boxOf(over)];
  const centred = Math.max(0, Math.min(quote.centre - overBox.frameLeft - overBox.width / 2, overBox.frameWidth - overBox.width));
  same(
    [Math.round(overBox.top - quote.bottom), Math.round(overBox.left - overBox.frameLeft - centred)],
    [6, 0],
    "the card a marker opens in the narrow column, under its quote and centred on it as far as the layer's edges allow",
  );
  await page.keyboard.press("Escape");
  await page.locator(over).waitFor({ state: "detached" });
  await page.locator("[data-viewer-close]").click();
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  await reads(layout, "margin", "the layout once the viewer shuts");
  await reads(place, { moved: shift, width: 720, bar: 0, gliding: 0 }, "the content moved left again once the viewer shuts");
  await say("the comment box opens under its selection in the moved content, and a card a marker opens in the narrowed column sits under its quote");

  at("a resize while the content is moved");
  await glides();
  await resizeWindow(app, RESIZED_WIDTH);
  await reads(async () => (await columnOf()).column < column, true, `the column once the window is ${RESIZED_WIDTH} px`);
  const resized = shiftFor((await columnOf()).column);
  await reads(place, { moved: resized, width: 720, bar: 0, gliding: 0 }, `the content and the verdict bar at ${RESIZED_WIDTH} px`);
  await resizeWindow(app, SHIFT_WIDTH);
  await reads(place, { moved: shift, width: 720, bar: 0, gliding: 0 }, `the content and the verdict bar back at ${SHIFT_WIDTH} px`);
  same(await glides(), [], "the transitions a resize started on the content and the verdict bar");
  await say(`a resize moves the content and the verdict bar to ${resized} px and back to ${shift} px at once, with no glide`);

  at("an item with no chain in the same window");
  await openItem(BARE_ITEM);
  await reads(layout, "margin", `the layout on an item with no chain at ${SHIFT_WIDTH} px`);
  await reads(place, { moved: 0, width: 720, bar: 0, gliding: 0 }, "the content and the verdict bar centred on an item with no chain");
  await shot("chain-margin-unshifted");
  await say("an item with no chain keeps its content centred in the same window");

  await resizeWindow(app, firstWidth);
  await reads(layout, "markers", `the layout back at ${firstWidth} px`);
}

/** On a settled review: the item shows its chains, and offers no box, no Approve and no Comment. */
export async function settledChains({ app, page, shot, same, openItem }, chains) {
  const itemPage = page.locator(`[data-item-page="${CHAIN_ITEM}"]`);
  await openItem(CHAIN_ITEM);
  const markers = itemPage.locator("[data-chain-marker]");
  await markers.first().waitFor({ timeout: 10_000 });
  same(
    [
      await markers.evaluateAll((all) => all.map((el) => Number(el.dataset.chainMarker))),
      await itemPage.locator("[data-comments-list] [data-chain-card]").evaluateAll((all) => all.map((el) => Number(el.dataset.chainCard))),
      await itemPage.locator("[data-comments-new], [data-chain-words], [data-chain-approve], [data-chain-reply]").count(),
    ],
    [chains.marked, chains.whole, 0],
    "a settled item's chains: each marker, the chain at the foot, and no box, Approve or Reply, under a question or anywhere",
  );
  const n = chains.marked[0];
  await itemPage.locator(`[data-chain-marker="${n}"]`).click();
  const card = itemPage.locator(`[data-chain-card="${n}"]`);
  await card.waitFor();
  same([await card.locator("[data-chain-entry]").count(), await card.locator("[data-chain-words], [data-chain-approve]").count()], [3, 0], "a settled chain's card: its words, and no box or Approve");
  await shot("chain-settled");
  await page.keyboard.press("Escape");
  await page.evaluate(() => getSelection().selectAllChildren(document.querySelector("[data-item-page] [data-section='risk'] li")));
  await sleep(450);
  await page.keyboard.press("c");
  await sleep(300);
  same([await page.locator("[data-dive-pill]").count(), await page.locator("[data-chain-box]").count()], [0, 0], "a settled review's selection: no Comment, and C opens no box");
  await page.evaluate(() => getSelection().removeAllRanges());

  const [firstWidth] = await windowSize(app);
  await resizeWindow(app, MARGIN_WIDTH);
  const margin = itemPage.locator("[data-chain-margin]");
  await margin.waitFor({ timeout: 10_000 });
  same(
    [await margin.locator("[data-chain-card]").evaluateAll((all) => all.map((el) => Number(el.dataset.chainCard)).sort((a, b) => a - b)), await margin.locator("[data-chain-words], [data-chain-approve]").count()],
    [chains.marked, 0],
    "a settled item's chains as cards in the margin, with no box or Approve",
  );
  await resizeWindow(app, firstWidth);
  await margin.waitFor({ state: "detached", timeout: 10_000 });
}
