// The Discuss in T3 steps of npm run verify:2, in the real window, against the fake T3. The user reads Discuss in T3 at
// the left of a comment box, off until they type, and starts a chain with it, which reads Open with a line that a
// discussion started in T3 and Open in T3, and its button then reads New discussion. They discuss the chain so far from
// its own box while T3 holds the start, read the button off, read it fail with T3's reason, and Retry it. A press on an
// approved chain's empty, focused box starts one thread and keeps the approval, and words clear it. The Comments box
// discusses the whole item. In the selection box, a chain's card and a card in the margin, the three buttons share one
// row. A settled review keeps the line and Open in T3, with no Discuss in T3 and no Retry, and sends the threads nothing.
import { MARGIN_WIDTH, reads, resizeWindow, selectInSummary, windowSize } from "../lib/harness.mjs";

/** The item the disposable threads are on. No other step comments on it. */
export const DISCUSS_ITEM = "errors-say-what-failed";
const selected = "now maps a status to a sentence a user can act on";
const firstWords = "Should 403 get its own sentence?";
const chainWords = "And 429, which a busy server sends.";
const wholeWords = "Is describe() the right name for this?";
const STARTED = "Discussion started in T3";
const AGAIN_HINT = "Starts another T3 thread. The earlier one stays in T3.";
/** The width of a box of words over the page, and of a card in the margin. */
const BOX_WIDTH = 456;
const MARGIN_CARD = 320;
const LINK = (thread) => `https://app.t3.codes/threads/fake/${thread}`;

/** Runs the steps, and gives the settled steps the chain and every disposable thread the fake T3 started. */
export async function discussSteps({ app, page, t3, seed, shot, say, at, same, openItem }) {
  const itemPage = page.locator(`[data-item-page="${DISCUSS_ITEM}"]`);
  const box = page.locator("[data-chain-box]");
  const card = (n) => itemPage.locator(`[data-chain-card="${n}"]`);
  const marker = (n) => itemPage.locator(`[data-chain-marker="${n}"]`);
  const head = (n) => `[review] review ${seed.review} · chain ${n} · discuss`;
  const hint = page.locator('[data-slot="tooltip-content"]');
  const told = async () => ((await itemPage.locator("[data-chain-live]").textContent()) ?? "").replaceAll(" ", "").trim();
  const width = (locator) => locator.evaluate((el) => el.getBoundingClientRect().width);

  /** A card as the user reads it: its state, its disposable thread's line, whether it spins, Open in T3's address, Retry, and its entries. */
  const readCard = (n) =>
    card(n).evaluate((el) => {
      const row = el.querySelector("[data-chain-discuss-status]");
      return {
        state: el.querySelector("[data-chain-state]")?.textContent ?? null,
        line: row?.querySelector("[data-chain-discuss-line]")?.textContent ?? null,
        spins: row?.querySelector('[data-slot="spinner"]') !== null && row !== null,
        t3: row?.querySelector("[data-chain-discuss-open]")?.getAttribute("href") ?? null,
        retry: row?.querySelector("[data-chain-discuss-retry]")?.textContent ?? null,
        entries: [...el.querySelectorAll("[data-chain-entry]")].map((li) => [li.querySelector("[data-chain-who]").textContent, li.querySelector("[data-chain-text]").textContent]),
      };
    });
  const openCard = async (n) => {
    if ((await card(n).count()) === 0) await marker(n).click();
    await card(n).waitFor();
  };
  const startedAfter = async (count, what) => {
    await reads(() => Promise.resolve(t3.started().length), count + 1, what, 30_000);
    return t3.started().at(-1);
  };
  /** The buttons in a box's row, left to right: each one's words, whether it is off, and whether all share one row inside the box's padding. */
  const buttonsOf = (within, panel) =>
    within.evaluate((el, panel) => {
      // The box less its border and padding, which no button may reach into. A row that fits exactly may end a fraction
      // of a pixel past the edge as layout rounds it, so half a pixel is allowed.
      const frame = panel === null ? el : el.closest(panel);
      const edge = frame.getBoundingClientRect();
      const css = getComputedStyle(frame);
      const inset = (side) => parseFloat(css[`border${side}Width`]) + parseFloat(css[`padding${side}`]) - 0.5;
      const outer = { left: edge.left + inset("Left"), right: edge.right - inset("Right") };
      const buttons = ["[data-chain-discuss]", "[data-chain-ask]", "[data-chain-confirm]"].map((s) => el.querySelector(s));
      const rects = buttons.map((b) => b.getBoundingClientRect());
      return {
        buttons: buttons.map((b) => [b.textContent, b.disabled]),
        inOrder: rects[0].right <= rects[1].left && rects[1].right <= rects[2].left,
        oneRow: new Set(rects.map((r) => Math.round(r.top))).size === 1,
        // Each button's room to either edge, when one reaches past it, so a failure says by how much.
        inside: rects.every((r) => r.left >= outer.left && r.right <= outer.right) || rects.map((r) => [Math.round(r.left - outer.left), Math.round(outer.right - r.right)]),
      };
    }, panel);
  /** Waits out every transition in `within`, such as a button's fade from off to on, so a shot shows what it settled to. */
  const settled = (within) => within.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))));

  at("Discuss in T3 in a comment box");
  await openItem(DISCUSS_ITEM);
  await page.evaluate(() => document.activeElement?.blur());
  await selectInSummary(page, selected);
  await page.keyboard.press("c");
  await box.waitFor({ timeout: 5000 });
  same(
    [await buttonsOf(box, null), await width(box), await box.locator("[data-chain-discuss]").getAttribute("aria-keyshortcuts")],
    [{ buttons: [["Discuss in T3", true], ["Ask", true], ["Request change", true]], inOrder: true, oneRow: true, inside: true }, BOX_WIDTH, null],
    "an empty box: Discuss in T3 in words at the left of Ask and Request change, with no chord, all three off on one row of the 456 px box",
  );
  await page.keyboard.type(firstWords);
  await reads(() => box.locator("[data-chain-discuss]").isDisabled(), false, "Discuss in T3 once the box has words");
  await settled(box);
  await shot("discuss-box");
  await say("a comment box shows Discuss in T3 in words at the left of its footer, with no chord and off until the box has words, and its three buttons and both chips share one row");

  at("starting a chain with Discuss in T3");
  const startsBefore = t3.started().length;
  const markersBefore = await itemPage.locator("[data-chain-marker]").count();
  await box.locator("[data-chain-discuss]").click();
  await box.waitFor({ state: "detached", timeout: 10_000 });
  await reads(() => itemPage.locator("[data-chain-marker]").count(), markersBefore + 1, "the chain's marker");
  const chain = Number(await itemPage.locator("[data-chain-marker]").last().getAttribute("data-chain-marker"));
  const first = await startedAfter(startsBefore, "the disposable thread to start");
  same(
    [first.title, first.worktree, first.message.split("\n").slice(0, 4), first.message.includes(`The user commented:\n\n> ${firstWords}`)],
    [`DISP - ${firstWords}`, null, [head(chain), "The user wants to talk this chain through with you before they decide what to ask for.", "", `The chain is about item ${DISCUSS_ITEM}, "A failure says why: signed out, gone, or the server's problem".`], true],
    "the thread the fake T3 was asked to start",
  );
  same(await told(), "Comment added. Its marker sits by What it does. A thread is starting in T3 to discuss it.", "what the live region says");
  await openCard(chain);
  await reads(
    () => readCard(chain),
    { state: "Open", line: STARTED, spins: false, t3: LINK(first.thread), retry: null, entries: [["You commented", firstWords]] },
    "the chain once its thread has started",
    30_000,
  );
  same(await card(chain).locator("[data-chain-discuss-open]").getAttribute("aria-label"), `Open in T3, thread discussing the comment on "${selected}"`, "Open in T3's name");
  same(
    [await buttonsOf(card(chain), null), await width(card(chain))],
    [{ buttons: [["New discussion", false], ["Ask", true], ["Request change", true]], inOrder: true, oneRow: true, inside: true }, BOX_WIDTH],
    "the chain's card: New discussion on with its box empty, and the three buttons on one row of the 456 px card",
  );
  await card(chain).locator("[data-chain-discuss]").hover();
  await reads(() => hint.count(), 1, "New discussion's hint");
  same(await hint.innerText(), AGAIN_HINT, "New discussion's hint");
  await page.mouse.move(0, 0);
  await hint.waitFor({ state: "detached", timeout: 5000 });
  await settled(card(chain));
  await shot("discuss-open");
  await say("Discuss in T3 starts the chain with the words as a comment and a DISP thread with no worktree, the chain reads Open with Discussion started in T3 and Open in T3, and its button reads New discussion, whose hint says the earlier thread stays in T3");

  at("discussing the chain so far while T3 holds the start, then a start that fails, and Retry");
  t3.setHold(["start"]);
  try {
    await card(chain).locator("[data-chain-discuss]").click();
    await reads(() => readCard(chain).then((read) => [read.state, read.line, read.spins, read.t3, read.retry]), ["Open", "Starting a thread in T3", true, null, null], "the chain while T3 holds the start");
    await reads(told, "A thread is starting in T3 to discuss the comment so far.", "what the live region says of a press on an empty box");
    await card(chain).locator("[data-chain-words]").fill(chainWords);
    same(
      await card(chain).evaluate((el) => [el.querySelector("[data-chain-discuss]").textContent, el.querySelector("[data-chain-discuss]").disabled, el.querySelector("[data-chain-ask]").disabled]),
      ["Discuss in T3", true, false],
      "Discuss in T3 off while the chain's thread starts, words or not, as Ask takes them",
    );
    await card(chain).locator("[data-chain-words]").fill("");
    t3.setFail(["start"]);
  } finally {
    t3.setHold([]);
  }
  try {
    await reads(() => readCard(chain).then((read) => [read.line?.startsWith("The thread couldn't start: "), read.spins, read.t3, read.retry]), [true, false, null, "Retry"], "the chain once the start fails", 30_000);
  } finally {
    t3.setFail(false);
  }
  same(await card(chain).locator("[data-chain-discuss]").evaluate((el) => [el.textContent, el.disabled]), ["Discuss in T3", false], "the button once the start failed");
  const retryBefore = t3.started().length;
  await card(chain).locator("[data-chain-discuss-retry]").click();
  const retried = await startedAfter(retryBefore, "Retry's thread to start");
  await reads(() => readCard(chain).then((read) => [read.line, read.t3, read.retry]), [STARTED, LINK(retried.thread), null], "the chain once Retry's thread has started", 30_000);
  same([retried.title, retried.message.split("\n")[0]], [`DISP - ${firstWords}`, head(chain)], "the thread Retry started, on the chain so far");
  same(await page.evaluate((n) => document.activeElement?.matches(`[data-chain-card="${n}"] [data-chain-words]`) ?? false, chain), true, "the focus in the chain's box once Retry goes");
  await reads(() => card(chain).locator("[data-chain-discuss]").textContent(), "New discussion", "the button once Retry's thread has started");
  await say("a press on a chain's empty box spins while T3 holds the start with Discuss in T3 off, a start that fails says T3's reason with Retry and turns the button back on, and Retry starts a thread on the chain so far with the caret in the chain's box");

  at("an approved chain discussed from its empty, focused box, then with words");
  await card(chain).locator("[data-chain-approve]").click();
  await reads(() => readCard(chain).then((read) => read.state), "Approved", "the chain once approved");
  await openCard(chain);
  const entries = (await readCard(chain)).entries.length;
  const words = card(chain).locator("[data-chain-words]");
  await words.focus();
  // A focused box stands taller than an empty one at rest, so a press that took its focus would move the button.
  await reads(() => words.evaluate((el) => el.getBoundingClientRect().height > 40), true, "the empty box grown with the focus");
  const quietBefore = t3.started().length;
  await card(chain).locator("[data-chain-discuss]").click();
  const quiet = await startedAfter(quietBefore, "the thread on the approved chain to start");
  await reads(() => readCard(chain).then((read) => [read.state, read.t3, read.entries.length]), ["Approved", LINK(quiet.thread), entries], "the approved chain once its new thread has started", 30_000);
  same(
    [t3.started().length - quietBefore, await page.evaluate((n) => document.activeElement?.matches(`[data-chain-card="${n}"] [data-chain-words]`) ?? false, chain)],
    [1, true],
    "one thread started from the focused box, which keeps the focus",
  );
  const wordsBefore = t3.started().length;
  await words.fill(chainWords);
  await card(chain).locator("[data-chain-discuss]").click();
  const worded = await startedAfter(wordsBefore, "the thread with the chain's new words to start");
  await reads(
    () => readCard(chain).then((read) => [read.state, read.t3, read.entries.length, read.entries.at(-1)]),
    ["Open", LINK(worded.thread), entries + 1, ["You commented", chainWords]],
    "the chain once words were discussed in it",
    30_000,
  );
  same([await words.inputValue(), worded.message.includes(`> ${firstWords}\n\nThe user commented:\n\n> ${chainWords}`)], ["", true], "the box emptied, and the new thread given both comments");
  await reads(told, "Your words were added to the comment, and a thread is starting in T3 to discuss it.", "what the live region says of words discussed in a chain");
  await say("a press on an approved chain's empty, focused box starts one thread, adds no entry and leaves it approved, and words go in as a comment that reopens it, each press starting a thread the line then shows");

  at("Discuss in T3 in the Comments box");
  const foot = itemPage.locator("[data-comments-new]");
  const footWords = foot.locator("[data-chain-words]");
  await footWords.scrollIntoViewIfNeeded();
  same(await foot.locator("[data-chain-discuss]").isDisabled(), true, "Discuss in T3 in an empty Comments box");
  const wholeBefore = t3.started().length;
  await footWords.fill(wholeWords);
  await foot.locator("[data-chain-discuss]").click();
  await reads(() => footWords.inputValue(), "", "the Comments box once the thread is asked for");
  const whole = await startedAfter(wholeBefore, "the whole item's disposable thread to start");
  same(whole.message.split("\n")[3], `The chain is about item ${DISCUSS_ITEM}, "A failure says why: signed out, gone, or the server's problem" as a whole.`, "the whole item's thread as it reads its chain");
  const wholeCard = itemPage.locator("[data-comments-list] [data-chain-card]").last();
  await reads(
    () => wholeCard.evaluate((el) => [el.querySelector("[data-chain-state]").textContent, el.querySelector("[data-chain-discuss-line]")?.textContent ?? null, el.querySelector("[data-chain-discuss-open]")?.getAttribute("href") ?? null]),
    ["Open", STARTED, LINK(whole.thread)],
    "the chain about the whole item",
    30_000,
  );
  await say("the Comments box's Discuss in T3 starts a chain about the whole item, with its line and Open in T3");

  at("a card in the margin with Discuss in T3");
  const [firstWidth] = await windowSize(app);
  await resizeWindow(app, MARGIN_WIDTH);
  const margin = itemPage.locator("[data-chain-margin]");
  await margin.waitFor({ timeout: 10_000 });
  const inMargin = margin.locator(`[data-margin-chain="${chain}"][data-chain-card]`);
  await inMargin.waitFor({ timeout: 10_000 });
  await inMargin.locator("[data-chain-words]").fill(chainWords);
  await reads(() => inMargin.locator("[data-chain-confirm]").isDisabled(), false, "the margin card's buttons with words in its box");
  same(
    [await buttonsOf(inMargin, "[data-chain-card]"), await width(inMargin)],
    [{ buttons: [["New discussion", false], ["Ask", false], ["Request change", false]], inOrder: true, oneRow: true, inside: true }, MARGIN_CARD],
    "the margin card's three buttons on one row inside the 320 px card",
  );
  // A button on fades from the half opacity it had off, so the shot waits until Ask and Request change have the full one.
  await settled(inMargin);
  await reads(() => inMargin.evaluate((el) => ["[data-chain-ask]", "[data-chain-confirm]"].map((s) => getComputedStyle(el.querySelector(s)).opacity)), ["1", "1"], "Ask and Request change drawn on");
  await inMargin.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot("discuss-margin");
  await inMargin.locator("[data-chain-words]").fill("");
  await resizeWindow(app, firstWidth);
  await margin.waitFor({ state: "detached", timeout: 10_000 });
  await say("a card in the 320 px margin keeps New discussion, Ask and Request change on one row");

  return { chain, threads: [first, retried, quiet, worded, whole].map((start) => start.thread), link: LINK(worded.thread) };
}

/** On a settled review the chain keeps its line and Open in T3, with no Discuss in T3 and no Retry, and no thread was sent anything. */
export async function settledDiscuss({ page, t3, same, openItem }, discussed) {
  const itemPage = page.locator(`[data-item-page="${DISCUSS_ITEM}"]`);
  await openItem(DISCUSS_ITEM);
  await itemPage.locator(`[data-chain-marker="${discussed.chain}"]`).click();
  const card = itemPage.locator(`[role=dialog][data-chain-card="${discussed.chain}"]`);
  await card.waitFor();
  same(
    await card.evaluate((el) => [
      el.querySelector("[data-chain-discuss-line]")?.textContent ?? null,
      el.querySelector("[data-chain-discuss-open]")?.getAttribute("href") ?? null,
      el.querySelectorAll("[data-chain-discuss], [data-chain-discuss-retry]").length,
    ]),
    [STARTED, discussed.link, 0],
    "a settled chain's line and Open in T3, with no Discuss in T3 and no Retry",
  );
  same(discussed.threads.map((thread) => t3.sent(thread).length), discussed.threads.map(() => 0), "the disposable threads were sent nothing");
  await page.keyboard.press("Escape");
}
