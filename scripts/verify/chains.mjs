// The comment chain steps of npm run verify:2, in the real window. The user selects words and finds Dive deeper and
// Comment, starts a chain with C and reads its marker beside the quote, opens its card, adds words, approves, and adds
// words again. They start a chain about the whole item, one from the viewer's diff and one from Answer, have a start
// refused, and shut the fold a chain was made in. A settled review shows its chains and takes nothing.

/** The item the chains are on: it has Risk, a question under Needs you, a For and against fold and a file in the review's diff. */
export const CHAIN_ITEM = "spinner-busy-state";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const firstCost = "It has no reduced-motion variant yet.";
const question = "Should the spinner stop turning under prefers-reduced-motion, or fade instead?";
const pro = "One mark for busy, and it is announced.";

/** Runs the steps and answers the chains it made, for the settled review to show. It leaves no words in any box. */
export async function chainSteps({ page, shot, say, at, same, openItem, openReview, expectLog }) {
  const itemPage = page.locator(`[data-item-page="${CHAIN_ITEM}"]`);
  const section = (id) => itemPage.locator(`[data-section="${id}"]`);
  const pill = page.locator("[data-dive-pill]");
  const box = page.locator("[data-chain-box]");
  const marker = (n) => itemPage.locator(`[data-chain-marker="${n}"]`);
  const card = (n) => itemPage.locator(`[data-chain-card="${n}"]`);
  const foot = itemPage.locator("[data-comments]");
  const inItem = (selector) => `[data-item-page="${CHAIN_ITEM}"] ${selector}`;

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
  const foldsBefore = { weigh: await foldIs("weigh"), files: await foldIs("files") };
  same(await markers(), [], "the markers before any comment");

  // ---- 1. a selection under Risk offers Dive deeper and Comment, and C starts a chain ----
  at("a selection under Risk");
  same(await select(inItem('[data-section="risk"] li')), firstCost, "the words selected under Risk");
  await pill.waitFor({ timeout: 5000 });
  same(
    await pill.evaluate((el) => [...el.querySelectorAll("button")].map((b) => [b.innerText.replace(/\s+/g, " ").trim(), b.tabIndex, b.getAttribute("aria-keyshortcuts")])),
    [
      ["Dive deeper D", -1, "D"],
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
  const [risk] = await newMarker([], "the marker of the chain under Risk");
  same(await markers(), [[risk, "open", "quote"]], "the marker of the chain under Risk");
  same(await offset(risk, inItem('[data-section="risk"] li')), 0, "how far the marker sits from its quote's first line");
  const edge = await page.evaluate((n) => [document.querySelector(`[data-chain-marker="${n}"]`).getBoundingClientRect().left, document.querySelector("[data-skim]").getBoundingClientRect().right], risk);
  if (edge[0] <= edge[1]) throw new Error(`the marker sits at ${edge[0]} px, inside the content, which ends at ${edge[1]} px`);
  await focusIn(`[data-chain-marker="${risk}"]`, "the new chain's marker");
  same(await page.evaluate(() => CSS.highlights.has("comment")), false, "the painted words once the box has gone");
  await reads(told, "Comment added. Its marker sits by Risk.", "what a screen reader hears once the chain starts");
  await shot("chain-marker");
  await say("a selection under Risk offers Dive deeper and Comment, C opens the box at it, and Request change starts a chain whose marker sits on the content's edge, level with the quote");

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
    await itemPage.evaluate((el) => [...el.querySelectorAll("[data-folds], [data-comments], [data-section='threads']")].map((one) => (one.matches("[data-folds]") ? "folds" : one.matches("[data-comments]") ? "comments" : "threads"))),
    ["folds", "comments", "threads"],
    "where Comments sits",
  );
  await page.locator("body").press("c");
  await focusIn("[data-comments-new]", "the box at the foot, after C with no selection");
  await page.keyboard.type("Every busy state should use this one mark.");
  await page.keyboard.press("Control+Enter");
  const whole = foot.locator("[data-comments-list] [data-chain-card]");
  await whole.first().waitFor({ timeout: 10_000 });
  const wholeN = Number(await whole.first().getAttribute("data-chain-card"));
  same(await cardWords(wholeN), ["Open", [["You asked for a change", "Every busy state should use this one mark."]]], "the chain about the whole item, as its card at the foot");
  same([await foot.locator("[data-comments-new] textarea").inputValue(), (await markers()).length], ["", 1], "the foot's box once the chain starts, and no marker for the whole item");
  const [oneLine, newBox] = await page.evaluate(() => [document.querySelector("[data-comments-list] [data-chain-words]").offsetHeight, document.querySelector("[data-comments-new] [data-chain-words]").offsetHeight]);
  if (oneLine >= newBox) throw new Error(`a card's box for next words is ${oneLine} px tall with no words and no focus, and the box for a new comment ${newBox} px`);
  await foot.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot("chain-comments-foot");
  // The cards under Comments come earlier in the page than a marker's card, so Escape must find the marker's own.
  await marker(risk).click();
  await card(risk).waitFor();
  await focusIn(`[data-chain-card="${risk}"] [data-chain-words]`, "the card's box, with a chain about the whole item on the page");
  await page.keyboard.press("Escape");
  await card(risk).waitFor({ state: "detached" });
  await focusIn(`[data-chain-marker="${risk}"]`, "the marker, once Escape closed its card with a chain about the whole item on the page");
  await say("C with no selection puts the caret in Comments at the foot, after the folds and before Threads, a chain about the whole item shows there as its card with a box one line tall, and Escape in a marker's card still returns the focus to the marker");

  // ---- 4. a chain from the viewer's diff ----
  at("a comment on a selection in the viewer's diff");
  await setFold("files", "open");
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
  same([diffAt, await offset(fromDiff, inItem('[data-section="files"]'), true)], ["section", 0], "the marker of a chain from the diff, at the top of Files");
  await focusIn("[data-viewer-body]", "the diff, once the box in it has gone");
  await marker(fromDiff).click();
  await card(fromDiff).waitFor();
  same([await card(fromDiff).locator("[data-from-diff] p").innerText(), await card(fromDiff).locator("[data-chain-quote]").innerText()], ["Selected in the diff of src/components/Spinner.tsx, line 2 as the tip has it.", diffWords], "the card of a chain from the diff");
  await shot("chain-from-diff");
  await card(fromDiff).locator("[data-chain-close]").click();
  await page.locator("[data-viewer-close]").click();
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  await say("a selection in the viewer's diff offers Comment, its box opens in the viewer with the file and line, and its chain's marker sits at the top of Files");

  // ---- 5. Answer, a tucked draft, a refused start ----
  at("Answer on a question of Needs you");
  const answer = section("needs").locator("[data-answer]");
  await answer.click();
  await box.waitFor({ timeout: 5000 });
  same([await box.getAttribute("data-chain-box"), await box.locator("[data-chain-quote]").innerText()], ["section", question], "the box Answer opens, quoting the question");
  same(await page.locator("[data-composer-field]").inputValue(), "", "the composer after Answer");
  await page.keyboard.type("Stop turning");
  await page.keyboard.press("Escape");
  await box.waitFor({ state: "detached" });
  await answer.click();
  await box.waitFor();
  same(await box.locator("[data-chain-words]").inputValue(), "Stop turning", "the words a tucked box kept");
  const tooLong = "x".repeat(4001);
  await box.locator("[data-chain-words]").fill(tooLong);
  // The server answers the refusal with a 400, which the browser notes in the window's console.
  expectLog({ status: 400, route: /\/v1\/ui\/reviews\/[^/]+\/chains$/, what: "the 400 of the refused start" });
  await box.locator("[data-chain-confirm]").click();
  await box.locator("[data-chain-reason]").waitFor({ timeout: 10_000 });
  same([await box.locator("[data-chain-reason]").innerText(), (await box.locator("[data-chain-words]").inputValue()).length], ["Couldn't add your comment. words in a chain are 1 to 4,000 characters", 4001], "a refused start: its reason, and the words still in the box");
  const beforeAnswer = await markers();
  await box.locator("[data-chain-words]").fill("Stop turning. A fade still moves.");
  await box.locator("[data-chain-confirm]").click();
  await box.waitFor({ state: "detached", timeout: 10_000 });
  const [answered, , answerAt] = await newMarker(beforeAnswer, "the marker of the answer");
  // Needs you and Risk share a row, so the question's marker wants the top the Risk marker has, and stacks under it.
  same(
    [answerAt, await offset(answered, inItem('[data-section="needs"] [data-question="0"] p')), await offset(answered, `[data-chain-marker="${risk}"]`, true)],
    ["quote", 28, 28],
    "the answer's marker: by its question, stacked one marker and a gap under the Risk marker level with it",
  );
  await say("Answer opens the box quoting its question and leaves the composer alone, a tucked box keeps its words, a refused start shows why with the words still in the box, and two markers that want one place stack");

  // ---- 6. a chain in a fold, and the fold shut ----
  at("a chain in a fold, with the fold shut");
  await setFold("weigh", "open");
  same(await select(inItem('[data-section="weigh"] li')), pro, "the words selected under For and against");
  await pill.waitFor({ timeout: 5000 });
  await page.keyboard.press("c");
  await box.waitFor();
  await page.keyboard.type("Say where else it is announced.");
  const beforeFold = await markers();
  await page.keyboard.press("Control+Enter");
  await box.waitFor({ state: "detached", timeout: 10_000 });
  const [inFold, , foldAt] = await newMarker(beforeFold, "the marker of the chain in the fold");
  same([foldAt, await offset(inFold, inItem('[data-section="weigh"] li'))], ["quote", 0], "the marker in an open fold, level with its quote");
  await setFold("weigh", "shut");
  await reads(async () => (await markers()).find(([n]) => n === inFold)?.[2], "section", "where the marker sits once its fold is shut");
  same(await offset(inFold, inItem('[data-section="weigh"]'), true), 0, "the marker of a shut fold, by the fold's row");
  await setFold("weigh", "open");
  await reads(async () => (await markers()).find(([n]) => n === inFold)?.[2], "quote", "where the marker sits once the fold is open again");
  await say("a chain in a fold sits level with its quote while the fold is open, and by the fold's row while it is shut");

  // The folds are open on every item, so they go back as the steps found them.
  await setFold("weigh", foldsBefore.weigh);
  await setFold("files", foldsBefore.files);
  same(await page.evaluate(() => [...document.querySelectorAll("[data-chain-words]")].map((el) => el.value).filter((text) => text !== "")), [], "the words left in any box");
  return { marked: [risk, fromDiff, answered, inFold].sort((a, b) => a - b), whole: [wholeN] };
}

/** On a settled review: the item shows its chains, and offers no box, no Approve and no Comment. */
export async function settledChains({ page, shot, same, openItem }, chains) {
  const itemPage = page.locator(`[data-item-page="${CHAIN_ITEM}"]`);
  await openItem(CHAIN_ITEM);
  const markers = itemPage.locator("[data-chain-marker]");
  await markers.first().waitFor({ timeout: 10_000 });
  same(
    [
      await markers.evaluateAll((all) => all.map((el) => Number(el.dataset.chainMarker))),
      await itemPage.locator("[data-comments-list] [data-chain-card]").evaluateAll((all) => all.map((el) => Number(el.dataset.chainCard))),
      await itemPage.locator("[data-comments-new], [data-chain-words], [data-chain-approve], [data-answer]").count(),
    ],
    [chains.marked, chains.whole, 0],
    "a settled item's chains: each marker, the card at the foot, and no box, Approve or Answer",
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
}
