// The Ask steps of npm run verify:2, in the real window, with the Ask thread played by the built CLI from the thread the
// fake T3 started. The user opens a comment box from a selection and reads Ask beside Request change, asks, and reads
// the chain at work while the thread the fake T3 started answers with a list. They ask again in the chain, read the
// run end with no answer and Retry, and read the thread wait on them in T3. In a wide window a chain sent in a round
// folds to its marker unless one of its Asks is unanswered, a card opened from its marker shuts once an Ask unfolds it,
// and Approve sends the focus to the marker it folds to. They ask about the whole item, and ask in a chain whose request
// waits in the open round. A settled review offers no Ask.
import { cli } from "../lib/harness.mjs";

/** The item the Asks are on. Its summary's sentences are what the user selects. */
export const ASK_ITEM = "retry-with-backoff";
const askWords = "A user sees a slower success instead of an error on a brief network drop.";
const requestWords = "Every GET now goes through withRetry";
const unsentWords = "A 4xx is the exception: it is thrown at once, since asking again can't change it.";
const firstQuestion = "How slow is the slowest success?";
const listAnswer = "- 4.2 s of waits before the last try.\n- Plus the four tries themselves.";
const secondQuestion = "Is the 3.2 s wait ever cut short?";
const thirdQuestion = "Does a cancelled page stop the waits?";
const askedRequest = "Say what the waits add up to.";
const markerQuestion = "Why only GET?";
const wholeQuestion = "Is withRetry used anywhere but GET?";
const unsentRequest = "Name the status codes this covers.";
const unsentQuestion = "Which 4xx codes reach this?";
const MARGIN_WIDTH = 2000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const windowSize = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
const resizeWindow = (app, width) => app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, BrowserWindow.getAllWindows()[0].getSize()[1]), width);

/** Runs the steps. They leave every Ask answered, so the settle tells no Ask thread anything. */
export async function askSteps({ app, page, t3, seed, env, shot, say, at, same, openItem, expectLog }) {
  const itemPage = page.locator(`[data-item-page="${ASK_ITEM}"]`);
  const box = page.locator("[data-chain-box]");
  const card = (n) => itemPage.locator(`[data-chain-card="${n}"]`);
  const marker = (n) => itemPage.locator(`[data-chain-marker="${n}"]`);
  const notices = page.locator('[data-slot="toast"]');
  const hint = page.locator('[data-slot="tooltip-content"]');
  const askHead = (n) => `[review] review ${seed.review} · chain ${n} · ask`;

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
  /** Each marker on the item: its chain and the chain's state. */
  const markers = () => itemPage.locator("[data-chain-marker]").evaluateAll((all) => all.map((el) => [Number(el.dataset.chainMarker), el.dataset.chainState]));
  /** A card as the user reads it: its state, the line of its Asks, whether a clock runs, Retry, Open in T3's address, and its entries. */
  const readCard = (n) =>
    card(n).evaluate((el) => ({
      state: el.querySelector("[data-chain-state]")?.textContent ?? null,
      line: el.querySelector("[data-chain-ask-line]")?.textContent ?? null,
      clock: /^ · \d+:\d\d$/.test(el.querySelector("[data-chain-ask-clock]")?.textContent ?? ""),
      retry: el.querySelector("[data-chain-ask-retry]")?.textContent ?? null,
      t3: el.querySelector("[data-chain-ask-open]")?.getAttribute("href") ?? null,
      entries: [...el.querySelectorAll("[data-chain-entry]")].map((li) => [li.querySelector("[data-chain-who]").textContent, li.querySelector("[data-chain-text]").textContent]),
    }));
  const openCard = async (n) => {
    if ((await card(n).count()) === 0) await marker(n).click();
    await card(n).waitFor();
  };
  const closeCard = async (n) => {
    await card(n).locator("[data-chain-close]").click();
    await card(n).waitFor({ state: "detached" });
  };
  const closeNotices = async () => {
    for (const close of await notices.locator("[data-toast-close]").all()) await close.click().catch(() => undefined);
    await notices.first().waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  };
  /** Selects `words` in the item's summary and opens the comment box on them with C. */
  const select = async (words) => {
    await page.evaluate((words) => {
      // Words typed last in a box keep the focus there, and C would land in the box.
      document.activeElement?.blur();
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
  };
  /** Confirms the open box's words with `chord`, and answers the chain the confirm started. */
  const confirm = async (text, chord) => {
    const before = (await markers()).map(([n]) => n);
    await page.keyboard.type(text);
    await page.keyboard.press(chord);
    await box.waitFor({ state: "detached", timeout: 10_000 });
    await reads(async () => (await markers()).length, before.length + 1, "the markers once the chain starts");
    return (await markers()).map(([n]) => n).find((n) => !before.includes(n));
  };
  /** Replies as `thread` on chain `n` with the built CLI. */
  const reply = (thread, n, text) => {
    const out = cli({ ...env, T3CODE_THREAD_ID: thread }, ["reply", seed.review, String(n), "--", text]);
    if (out.code !== 0) throw new Error(`review reply exited ${out.code}: ${out.stdout}${out.stderr}`);
  };
  const startedAfter = async (count, what) => {
    await reads(() => Promise.resolve(t3.started().length), count + 1, what, 30_000);
    return t3.started().at(-1);
  };

  at("a comment box offers Ask beside Request change");
  await openItem(ASK_ITEM);
  await select(askWords);
  await page.keyboard.type(firstQuestion);
  same(
    await box.locator("[data-submit-key]").evaluateAll((all) => all.map((key) => [key.querySelector("kbd").textContent, key.querySelector("button").textContent, key.querySelector("button").disabled])),
    [["Alt+Enter", "Ask", false], ["Ctrl+Enter", "Request change", false]],
    "the box's two buttons with their keys",
  );
  same(
    await box.evaluate((el) => {
      const panel = el.getBoundingClientRect();
      return [...el.querySelectorAll("[data-submit-key]")].every((key) => key.getBoundingClientRect().right <= panel.right && key.getBoundingClientRect().left >= panel.left);
    }),
    true,
    "both buttons inside the box",
  );
  // The buttons turn on as the first word is typed, and fade in as they do.
  await box.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))));
  await shot("ask-box");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await say("a comment box shows Ask with Alt+Enter beside Request change with Ctrl+Enter");

  at("asking from the box");
  const startsBefore = t3.started().length;
  const asked = await confirm(firstQuestion, "Alt+Enter");
  const thread = (await startedAfter(startsBefore, "the Ask's thread to start")).thread;
  await openCard(asked);
  await reads(() => readCard(asked), { state: "Working", line: "Your question is being answered", clock: true, retry: null, t3: null, entries: [["You asked", firstQuestion]] }, "the chain while its Ask is answered", 30_000);
  const clockOf = () => card(asked).locator("[data-chain-ask-clock]").textContent();
  const clockBefore = await clockOf();
  await sleep(1100);
  same((await clockOf()) !== clockBefore, true, `the clock moves on from "${clockBefore}"`);
  await shot("ask-working");
  const start = t3.started().at(-1);
  same(
    [start.title, start.worktree, start.message.split("\n").slice(0, 2), start.message.includes(`They ask:\n\n> ${firstQuestion}`)],
    [`COMM - ${firstQuestion}`, null, [askHead(asked), "The user selected this under \"Summary\" in item retry-with-backoff:"], true],
    "the thread the fake T3 was asked to start",
  );
  await say("Alt+Enter asks: the chain reads Working with the question and a line that it is being answered with a clock, and the fake T3 started a COMM thread with no worktree");

  at("the Ask thread answers with a list");
  await closeCard(asked);
  reply(thread, asked, listAnswer);
  const answered = notices.filter({ hasText: "A question has an answer" });
  await answered.waitFor({ timeout: 10_000 });
  await answered.getByRole("button", { name: "Show" }).click();
  await card(asked).waitFor();
  const answer = card(asked).locator('[data-chain-entry="reply"]');
  await reads(() => readCard(asked).then((read) => [read.state, read.line, read.entries.map(([who]) => who)]), ["Waiting", null, ["You asked", "Answer"]], "the chain once its Ask is answered");
  same(await answer.locator("[data-markdown] ul > li").allInnerTexts(), ["4.2 s of waits before the last try.", "Plus the four tries themselves."], "the answer drawn as a list");
  await shot("ask-answer");
  // The agent settles its thread once it has answered, which ends its run.
  t3.finish(thread);
  await say("the answer lands with a notice that a question has an answer, and the chain reads Waiting with the list drawn as a list under Answer");

  at("asking again in the chain");
  const sentBefore = t3.sent(thread).length;
  await card(asked).locator("[data-chain-words]").fill(secondQuestion);
  await card(asked).locator("[data-chain-ask]").click();
  await reads(() => Promise.resolve(t3.sent(thread).length), sentBefore + 1, "the second Ask sent to the thread", 30_000);
  const again = t3.sent(thread).at(-1).message;
  same([again.split("\n")[0], again.includes(`> ${secondQuestion}`), t3.started().length], [askHead(asked), true, startsBefore + 1], "the second Ask, sent to the same thread");
  await reads(() => readCard(asked).then((read) => [read.state, read.line, read.entries.at(-1)]), ["Working", "Your question is being answered", ["You asked", secondQuestion]], "the chain once it is asked again", 30_000);
  await say("Ask in the chain's own box sends the question to the same thread, and starts no other");

  at("a run that ends with no answer");
  t3.finish(thread);
  await reads(() => readCard(asked).then((read) => [read.state, read.line, read.retry]), ["Open", "The thread's run ended with no answer", "Retry"], "the chain once the run ends with no answer", 30_000);
  await shot("ask-stopped");
  const retriedBefore = t3.sent(thread).length;
  await card(asked).locator("[data-chain-ask-retry]").click();
  await reads(() => Promise.resolve(t3.sent(thread).length), retriedBefore + 1, "the Ask sent again", 30_000);
  same(t3.sent(thread).at(-1).message.split("\n")[0], askHead(asked), "the message Retry sent");
  await reads(() => readCard(asked).then((read) => [read.state, read.line, read.retry]), ["Working", "Your question is being answered", null], "the chain once the Ask is sent again", 30_000);
  same(await page.evaluate((n) => document.activeElement?.matches(`[data-chain-card="${n}"] [data-chain-words]`) ?? false, asked), true, "the focus in the chain's box once Retry goes");
  await say("a run that ends with no answer leaves the chain Open with the reason and Retry, and Retry sends the question to the thread again with the caret in the chain's box");

  at("an Ask thread that waits on the user in T3");
  t3.request(thread, 1);
  await reads(() => readCard(asked).then((read) => [read.state, read.line, read.retry, read.t3]), ["Working", "The answer waits on you in T3", null, `https://app.t3.codes/threads/fake/${thread}`], "the chain while the thread waits on the user", 30_000);
  same(await card(asked).locator("[data-chain-ask-open]").innerText(), "Open in T3", "the blocked line's button");
  t3.request(thread, 0);
  reply(thread, asked, "Never. Each wait runs out in full.");
  t3.finish(thread);
  await reads(() => readCard(asked).then((read) => [read.state, read.line]), ["Waiting", null], "the chain once the thread answers");
  await closeCard(asked);
  await closeNotices();
  await say("an Ask thread waiting on the user in T3 says the answer waits on them there, with Open in T3 to the thread");

  at("an Ask in the margin, and a chain sent in a round");
  await select(requestWords);
  const requested = await confirm("Say why GET alone retries.", "Control+Enter");
  await openCard(asked);
  await card(asked).locator("[data-chain-words]").fill(thirdQuestion);
  await card(asked).locator("[data-chain-ask]").click();
  await reads(() => readCard(asked).then((read) => [read.state, read.line]), ["Working", "Your question is being answered"], "the chain asked a third time", 30_000);
  await card(asked).locator("[data-chain-words]").fill(askedRequest);
  await card(asked).locator("[data-chain-words]").press("Control+Enter");
  await reads(() => readCard(asked).then((read) => [read.state, read.line, read.entries.at(-1)]), ["Open", "Your question is being answered", ["You asked for a change", askedRequest]], "the chain with a request after its unanswered Ask");
  await closeCard(asked);
  const roundsBefore = t3.sent().length;
  const send = page.locator("[data-send-changes]");
  await reads(() => send.isDisabled(), false, "Send changes with the request");
  await send.evaluate((el) => el.click());
  await reads(() => Promise.resolve(t3.sent().slice(roundsBefore).filter((m) => / · round \d+$/.test(m.message.split("\n")[0])).length), 1, "the round sent to the author", 30_000);
  const author = t3.sent().slice(roundsBefore).find((m) => / · round \d+$/.test(m.message.split("\n")[0])).thread;
  const byChain = (rows) => rows.sort(([a], [b]) => a - b);
  await reads(markers, byChain([[asked, "working"], [requested, "working"]]), "both chains sent in the round, at work");
  const [firstWidth] = await windowSize(app);
  await resizeWindow(app, MARGIN_WIDTH);
  const margin = itemPage.locator("[data-chain-margin]");
  await margin.waitFor({ timeout: 10_000 });
  /** Each chain in the margin: its marker's state when it is folded, else the line of its Asks. */
  const inMargin = () => margin.locator("[data-margin-chain]").evaluateAll((all) => all.map((el) => [Number(el.dataset.marginChain), el.querySelector("[data-chain-marker]")?.dataset.chainState ?? el.querySelector("[data-chain-ask-line]")?.textContent ?? "card"]).sort(([a], [b]) => a - b));
  await reads(inMargin, byChain([[asked, "Your question is being answered"], [requested, "working"]]), "the margin with an unanswered Ask in a chain sent in a round, and a chain sent in a round");
  same(
    await card(asked).evaluate((el) => {
      const buttons = [el.querySelector("[data-chain-ask]"), el.querySelector("[data-chain-confirm]")];
      return [el.querySelectorAll("[data-submit-key]").length, new Set(buttons.map((b) => b.getBoundingClientRect().top)).size, buttons.map((b) => b.getAttribute("aria-keyshortcuts"))];
    }),
    [0, 1, ["Alt+Enter", "Control+Enter Meta+Enter"]],
    "the margin card's buttons: no chips, one row, each naming its chord to a screen reader",
  );
  await shot("ask-margin");
  // A button that is off opens no hint, so the box holds words while the hints are read.
  const marginWords = card(asked).locator("[data-chain-words]");
  await marginWords.fill(markerQuestion);
  const hints = [];
  for (const button of ["[data-chain-ask]", "[data-chain-confirm]"]) {
    await card(asked).locator(button).hover();
    await reads(() => hint.count(), 1, `the hint of ${button}`);
    hints.push(await hint.innerText());
    await page.mouse.move(0, 0);
    await hint.waitFor({ state: "detached", timeout: 5000 });
  }
  same(hints.map((text) => text.replace(/\s+/g, " ")), ["Ask Alt+Enter", "Request change Ctrl+Enter"], "the margin card's buttons' hints with their chords");
  await marginWords.fill("");
  await say("in a wide window a chain sent in a round whose Ask is unanswered stays a card, with Ask and Request change on one row, while a chain sent in a round folds to its marker");

  at("a card opened from its marker, then asked in and approved");
  const markerStarts = t3.started().length;
  await margin.locator(`[data-chain-marker="${requested}"]`).click();
  await card(requested).waitFor();
  await card(requested).locator("[data-chain-words]").fill(markerQuestion);
  await card(requested).locator("[data-chain-ask]").click();
  const markerThread = (await startedAfter(markerStarts, "the opened card's Ask thread to start")).thread;
  await reads(inMargin, byChain([[asked, "Your question is being answered"], [requested, "Your question is being answered"]]), "the margin once the opened card is asked in");
  reply(author, requested, "Only GET is safe to send twice.");
  reply(author, asked, "4.2 s in all.");
  reply(thread, asked, "No. A page that goes away leaves the waits to run out.");
  t3.finish(thread);
  reply(markerThread, requested, "A POST sent twice can charge twice.");
  t3.finish(markerThread);
  await reads(() => Promise.all([readCard(asked), readCard(requested)].map((read) => read.then(({ state, line }) => [state, line]))), [["Waiting", null], ["Waiting", null]], "both chains once each has its replies");
  await card(requested).locator("[data-chain-approve]").click();
  await reads(inMargin, byChain([[asked, "card"], [requested, "approved"]]), "the margin once the chain is approved");
  await reads(() => page.evaluate((n) => document.activeElement?.matches(`[data-chain-marker="${n}"]`) ?? false, requested), true, "the focus on the approved chain's marker");
  await resizeWindow(app, firstWidth);
  await margin.waitFor({ state: "detached", timeout: 10_000 });
  await reads(markers, byChain([[asked, "waiting"], [requested, "approved"]]), "both chains back in the markers");
  await closeNotices();
  await say("a card opened from its marker stays a card while its Ask is answered, and Approve folds it to its marker with the focus there");

  at("asking about the whole item");
  const foot = itemPage.locator("[data-comments-new]");
  const footWords = foot.locator("[data-chain-words]");
  await footWords.scrollIntoViewIfNeeded();
  // The server answers the refusal with a 400, which the browser notes in the window's console.
  expectLog({ status: 400, route: /\/v1\/ui\/reviews\/[^/]+\/asks$/, what: "the 400 of the refused Ask" });
  await footWords.fill("x".repeat(4001));
  await foot.locator("[data-chain-ask]").click();
  await foot.locator("[data-chain-reason]").waitFor({ timeout: 10_000 });
  same([await foot.locator("[data-chain-reason]").innerText(), (await footWords.inputValue()).length], ["Couldn't ask your question. words in a chain are 1 to 4,000 characters", 4001], "a refused Ask: its reason, and the words still in the box");
  const wholeStarts = t3.started().length;
  await footWords.fill(wholeQuestion);
  await footWords.press("Alt+Enter");
  await reads(() => footWords.inputValue(), "", "the box once the Ask is taken");
  const whole = itemPage.locator("[data-comments-list] [data-chain-card]").last();
  await reads(() => whole.evaluate((el) => [el.querySelector("[data-chain-state]").textContent, el.querySelector("[data-chain-ask-line]")?.textContent ?? null, [...el.querySelectorAll("[data-chain-who]")].map((who) => who.textContent)]), ["Working", "Your question is being answered", ["You asked"]], "the chain about the whole item", 30_000);
  const wholeStart = await startedAfter(wholeStarts, "the whole item's Ask thread to start");
  same(wholeStart.message.split("\n")[1], "The user asks about item retry-with-backoff as a whole:", "the whole item's Ask as its thread reads it");
  const wholeN = Number(await whole.getAttribute("data-chain-card"));
  reply(wholeStart.thread, wholeN, "No. Only `get` calls it.");
  t3.finish(wholeStart.thread);
  await reads(() => whole.evaluate((el) => [el.querySelector("[data-chain-state]").textContent, [...el.querySelectorAll("[data-chain-who]")].map((who) => who.textContent)]), ["Waiting", ["You asked", "Answer"]], "the chain about the whole item once it is answered");
  await closeNotices();
  await say("the Comments box refuses an Ask that is too long and keeps its words, then asks about the whole item, and the answer lands in its card");

  at("an Ask in a chain whose request waits in the open round");
  await select(unsentWords);
  const unsent = await confirm(unsentRequest, "Control+Enter");
  const unsentStarts = t3.started().length;
  await openCard(unsent);
  await card(unsent).locator("[data-chain-words]").fill(unsentQuestion);
  await card(unsent).locator("[data-chain-ask]").click();
  await reads(() => readCard(unsent).then((read) => [read.state, read.line]), ["Working", "Your question is being answered"], "the chain asked behind its unsent request", 30_000);
  const unsentThread = (await startedAfter(unsentStarts, "the chain's Ask thread to start")).thread;
  reply(unsentThread, unsent, "Every 4xx: 400, 401, 403, 404 and the rest.");
  t3.finish(unsentThread);
  await reads(() => readCard(unsent).then((read) => [read.state, read.line, read.entries.map(([who]) => who)]), ["Waiting", null, ["You asked for a change", "You asked", "Answer"]], "the chain once its Ask is answered");
  same(await page.locator("[data-send-count]").innerText(), "1", "the request still in the open round");
  await closeCard(unsent);
  await closeNotices();
  await say("an Ask in a chain whose request waits in the open round is answered, and the chain reads Waiting with the request still to send");
}

/** On a settled review the item's chains and its foot offer no Ask. */
export async function settledAsks({ page, same, openItem }) {
  const itemPage = page.locator(`[data-item-page="${ASK_ITEM}"]`);
  await openItem(ASK_ITEM);
  const markers = itemPage.locator("[data-chain-marker]");
  await markers.first().waitFor({ timeout: 10_000 });
  await markers.first().click();
  await itemPage.locator("[role=dialog][data-chain-card]").waitFor();
  same(await itemPage.locator("[data-chain-ask], [data-comments-new]").count(), 0, "a settled item: no Ask in its chain and no Comments box");
  await page.keyboard.press("Escape");
}
