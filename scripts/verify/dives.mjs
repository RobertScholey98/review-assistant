// The dive steps of npm run verify:2, in the real window against the fake T3. The user selects words and sees the button,
// starts a dive, watches it wait, answers by a choice and in their own words, sees it land in its section, dives on a dive,
// asks a stale one again, removes one and puts it back, and keeps a dive in a row whose own words have gone. The
// agent's side is played with the built CLI, from the thread the fake started.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, cliJson, commit, readJson, removeQuietly, tempDir, write } from "../lib/harness.mjs";

/** The item the dives are on: approved, with a closed thread at its foot, so no thread of its own is open. */
export const DIVE_ITEM = "colour-tokens";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The lines a dive may show between the user's answer and the agent's next move. The stopped line is not one of them. */
const AFTER_AN_ANSWER = ["Sending your words to T3", "Sent. Asking T3 where this is.", "Asking T3 where this is", "The agent is working"];

/**
 * Runs the steps and leaves one dive in progress, so the settle that follows can show it dropped. Answers the dives it
 * left: the ones in progress with their threads, and the landed ones a settled page still shows.
 */
export async function diveSteps({ page, t3, seed, env, shot, say: tell, at, same, openItem, openReview }) {
  const itemPage = page.locator(`[data-item-page="${DIVE_ITEM}"]`);
  const section = (id) => itemPage.locator(`[data-section="${id}"]`);
  const pill = page.locator("[data-dive-pill]");
  const chat = page.locator("[data-dive-chat]");
  const row = (n) => itemPage.locator(`[data-dive-row="${n}"]`);
  const fold = (n) => itemPage.locator(`[data-dive="${n}"]`);
  /** A fold's own header, and not the header of a dive nested in it. */
  const head = (n) => fold(n).locator(":scope > [data-dive-head]");
  const sidebarRow = page.locator(`[data-item-row="${DIVE_ITEM}"]`);
  const toast = page.locator('[data-slot="toast"]');
  const inItem = (selector) => `[data-item-page="${DIVE_ITEM}"] ${selector}`;

  // The item's status is noted at every step, so the last one can say a dive never put the item in a thread.
  const statuses = new Set();
  const say = async (text) => {
    statuses.add(await sidebarRow.getAttribute("data-status"));
    tell(text);
  };

  /** Waits until `read()` gives `want`, and fails with what it gave last. */
  const reads = async (read, want, what, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const got = await read().catch(() => null);
      if (JSON.stringify(got) === JSON.stringify(want)) return;
      if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      await sleep(100);
    }
  };
  const lineOf = (scope) => () => scope.locator("[data-dive-line]").innerText();
  /** What a screen reader was last told. */
  const told = async () => ((await itemPage.locator("[data-dive-live]").textContent()) ?? "").replaceAll("\u00a0", "").trim();
  const focusIs = (selector, what) =>
    page.waitForFunction((sel) => document.activeElement !== null && document.activeElement === document.querySelector(sel), selector, { timeout: 5000 }).catch(() => {
      throw new Error(`${what} doesn't have the focus`);
    });
  /**
   * Resolves once everything under an element has finished moving, so it is measured and pictured where it rests. A
   * spinner turns for as long as it shows, so it isn't waited for.
   */
  const settledIn = (locator) =>
    locator.evaluate((el) => {
      const ends = (a) => a.effect?.getComputedTiming().endTime !== Infinity;
      return Promise.all(
        el
          .getAnimations({ subtree: true })
          .filter(ends)
          .map((a) => a.finished.catch(() => undefined)),
      );
    });

  /**
   * Selects from the first words under `from` to the last under `to`, or to `take` characters into them, as a script
   * can: with the selection's own API. Answers the words the browser says are selected.
   */
  const select = (from, to = from, take = null) =>
    page.evaluate(
      ([a, b, upTo]) => {
        const texts = (el) => {
          const found = [];
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) if (node.data.trim() !== "" && node.parentElement.closest(".sr-only") === null) found.push(node);
          return found;
        };
        const [first, last] = [document.querySelector(a), document.querySelector(b)];
        if (first === null || last === null) throw new Error(`nothing matches ${first === null ? a : b}`);
        const [start, end] = [texts(first)[0], texts(last).at(-1)];
        first.scrollIntoView({ block: "center" });
        getSelection().setBaseAndExtent(start, 0, end, upTo === null ? end.data.length : Math.min(upTo, end.data.length));
        return getSelection().toString();
      },
      [inItem(from), inItem(to), take],
    );
  const unselect = () => page.evaluate(() => getSelection().removeAllRanges());
  const noPill = async (what) => {
    // The button follows a selection by a tenth of a second, so its absence is read after that.
    await sleep(450);
    if ((await pill.count()) !== 0) throw new Error(`${what} gets the Dive deeper button`);
    await unselect();
  };
  const pillFor = async () => {
    await pill.waitFor({ timeout: 5000 });
    return [await pill.getAttribute("data-pill-section"), await pill.getAttribute("data-pill-parent")];
  };

  // ---- the agent's side, from the thread the fake started ----
  const agent = (thread) => ({ ...env, T3CODE_THREAD_ID: thread });
  const ask = (thread, question, options = []) => {
    const out = cli(agent(thread), ["ask", seed.review, question, ...options.flatMap((option) => ["--option", option])]);
    if (out.code !== 0) throw new Error(`review ask failed: ${out.stdout}${out.stderr}`);
  };
  const land = (thread, words) => {
    const dir = tempDir("review-verify-dive-");
    try {
      const file = join(dir, "dive.json");
      writeFileSync(file, JSON.stringify(words, null, 2));
      const out = cli(agent(thread), ["dive", seed.review, "--from", file]);
      if (out.code !== 0) throw new Error(`review dive failed: ${out.stdout}${out.stderr}`);
    } finally {
      removeQuietly(dir);
    }
  };
  /** The thread the fake started after `before` threads, once it has. */
  const startedAfter = async (before, what) => {
    const deadline = Date.now() + 20_000;
    while (t3.started().length <= before && Date.now() < deadline) await sleep(100);
    const all = t3.started();
    if (all.length !== before + 1) throw new Error(`${what}: T3 started ${all.length - before} threads, not 1`);
    return all.at(-1);
  };
  /** What a thread was sent after its first message, once there are `count` of them. */
  const sentTo = async (thread, count) => {
    const deadline = Date.now() + 20_000;
    while (t3.sent(thread).length < count && Date.now() < deadline) await sleep(100);
    return t3.sent(thread).map((m) => m.message);
  };
  const firstLine = (message) => (message ?? "").split("\n")[0];

  at("the item the dives are on");
  await openReview();
  await openItem(DIVE_ITEM);
  same(await sidebarRow.getAttribute("data-status"), "approved", "the item's status before any dive");
  const firstCost = "Anything that still reads --indigo or --grey-700 gets nothing; no alias catches it.";
  // The item's agent added a Costs section that names the first costs, so they sit after Needs you with no row to open.
  // It is the section risk, as the row of the other costs is, and comes first on the page.
  await itemPage.locator('[data-added="Costs"] li').first().waitFor();
  const question = "In dark, the chart bars use the lighter indigo that was meant for text. Should charts have a token of their own?";

  // ---- 1. a real drag over a sentence under What it costs ----
  at("the button beside a selection made with a drag");
  const cost = section("risk").locator("li").first();
  await cost.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const line = await cost.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const box = range.getClientRects()[0];
    return { left: box.left, right: box.right, y: box.top + box.height / 2 };
  });
  await page.mouse.move(line.left + 1, line.y);
  await page.mouse.down();
  await page.mouse.move((line.left + line.right) / 2, line.y, { steps: 6 });
  await page.mouse.move(line.right - 1, line.y, { steps: 6 });
  await sleep(300);
  if ((await pill.count()) !== 0) throw new Error("the button shows while the pointer is still down");
  await page.mouse.up();
  await pill.waitFor({ timeout: 5000 });
  await settledIn(pill);
  const placed = await page.evaluate(() => {
    const words = getSelection().getRangeAt(0).getBoundingClientRect();
    const button = document.querySelector("[data-dive-pill]");
    const box = button.getBoundingClientRect();
    return {
      text: button.innerText.replace(/\s+/g, " ").trim(),
      off: Math.abs(box.left + box.width / 2 - (words.left + words.width / 2)),
      gap: box.top - words.bottom,
      selected: getSelection().toString().length,
      tabIndex: button.querySelector("button").tabIndex,
      shortcut: button.querySelector("button").getAttribute("aria-keyshortcuts"),
      focusOnIt: button.contains(document.activeElement),
    };
  });
  same([placed.text, placed.tabIndex, placed.shortcut, placed.focusOnIt], ["Dive deeper D Comment C", -1, "D", false], "the buttons' words, and that Dive deeper takes no focus");
  if (placed.selected === 0) throw new Error("the drag selected nothing");
  if (placed.off > 2 || placed.gap < 4 || placed.gap > 8) throw new Error(`the button sits ${placed.off} px off the selection's centre and ${placed.gap} px under it`);
  same(await pillFor(), ["risk", null], "where a dive from the drag would land");
  await shot("d01-pill");
  await page.keyboard.press("Escape");
  await pill.waitFor({ state: "detached", timeout: 5000 });
  await unselect();
  await say("a drag over a sentence under What it costs puts Dive deeper and Comment under the selection, centred on it, and Escape takes them away");

  // ---- 2. selections made through the selection API ----
  at("which selections get the button");
  await select('[data-section="risk"] li', '[data-section="risk"] li', 20);
  same(await pillFor(), ["risk", null], "a selection inside one section");
  await unselect();
  await select('[data-section="threads"] h2');
  await noPill("a selection in Threads");
  const across = await select('[data-section="needs"] [data-question="0"] p', '[data-section="risk"] li', 12);
  if (!across.includes("Anything tha")) throw new Error(`the selection across two sections holds ${JSON.stringify(across)}`);
  same(await pillFor(), ["needs", null], "a selection across two sections");
  await say("a selection inside a section gets the button, one in Threads gets none, and one across two sections belongs to the first");

  at("a dive started across two sections, with words sent before T3 answered");
  const beforeFirst = t3.started().length;
  let spare;
  t3.setHold(["start"]);
  try {
    await pill.locator("[data-pill-dive]").click();
    await chat.waitFor({ timeout: 5000 });
    same(await chat.locator("[data-chat-quote]").textContent(), question, "the chat's quote for a selection across two sections");
    await focusIs("[data-chat-box]", "the chat's text box");
    await page.keyboard.type("Start with the chart bars.");
    await page.keyboard.press("Control+Enter");
    const waiting = section("needs").locator("[data-dive-row]");
    await waiting.waitFor({ timeout: 10_000 });
    spare = Number(await waiting.getAttribute("data-dive-row"));
    await reads(() => chat.locator('[data-chat-turn="words"]').innerText(), "You: Start with the chart bars. · waiting for the thread", "the words sent before the thread started");
    same(await chat.locator("[data-chat-box]").inputValue(), "", "the box after its words were sent");
  } finally {
    t3.setHold([]);
  }
  const spareThread = (await startedAfter(beforeFirst, "the dive across two sections")).thread;
  same((await sentTo(spareThread, 1)).map(firstLine), [`[review] review ${seed.review} · dive ${spare} · words`], "what T3 was sent once the thread started");
  await reads(told, "Sent. The dive waits at the foot of Needs you.", "what a screen reader hears once T3 has the words");
  if ((await chat.count()) !== 1) throw new Error("the chat closed after words sent with no question open");
  await chat.locator("[data-chat-discard]").click();
  await row(spare).waitFor({ state: "detached", timeout: 10_000 });
  await chat.waitFor({ state: "detached" });
  await reads(async () => firstLine((await sentTo(spareThread, 2))[1]), `[review] review ${seed.review} · dive ${spare} · dropped`, "what Discard sent the dive's thread");
  await say("words sent before T3 answers the start wait for the thread and reach it first, and Discard drops the dive and tells its thread");

  at("a dive started from a test inside a file's row");
  const testFile = itemPage.locator('[data-file="test/button.test.ts"]');
  if ((await testFile.getAttribute("data-file-row")) !== "open") await testFile.locator("[data-file-toggle]").click();
  await testFile.locator('[data-test="0"]').waitFor({ timeout: 5000 });
  await select('[data-file="test/button.test.ts"] [data-test="0"]');
  same(await pillFor(), ["tests", null], "a selection in a test inside a file's row");
  const beforeTest = t3.started().length;
  await pill.locator("[data-pill-dive]").click();
  await chat.waitFor({ timeout: 5000 });
  // A row can be shut, so the dives of the tests it holds sit at the foot of the files.
  const testDive = itemPage.locator('[data-section-holds] > [data-section="tests"] [data-dive-row]');
  await testDive.waitFor({ timeout: 10_000 });
  const fromTest = Number(await testDive.getAttribute("data-dive-row"));
  const testStart = await startedAfter(beforeTest, "the dive from a test");
  if (!testStart.message.includes('under "Tests"')) throw new Error(`the dive from a test starts with ${JSON.stringify(testStart.message.slice(0, 200))}`);
  await chat.locator("[data-chat-discard]").click();
  await row(fromTest).waitFor({ state: "detached", timeout: 10_000 });
  await chat.waitFor({ state: "detached" });
  await testFile.locator("[data-file-toggle]").click();
  await reads(() => testFile.getAttribute("data-file-row"), "shut", "the test's row shut again");
  await say("words of a test inside a file's open row start a dive under Tests, whose row waits at the foot of the files");

  // ---- 3. the chat, from the click to T3's answer ----
  at("the chat before T3 has answered the start");
  const picked = await select('[data-section="risk"] li');
  same(picked, firstCost, "the words selected under What it costs");
  await pill.waitFor({ timeout: 5000 });
  const beforeMain = t3.started().length;
  let n;
  t3.setHold(["start"]);
  try {
    await pill.locator("[data-pill-dive]").click();
    await chat.waitFor({ timeout: 5000 });
    await focusIs("[data-chat-box]", "the chat's text box");
    await reads(lineOf(chat), "Starting a thread in T3", "the chat's line while T3 is held");
    const dialog = await chat.evaluate((el) => [el.getAttribute("role"), el.getAttribute("aria-modal"), document.getElementById(el.getAttribute("aria-labelledby"))?.textContent, document.getElementById(el.getAttribute("aria-describedby"))?.textContent]);
    same(dialog, ["dialog", "false", "Dive deeper", firstCost], "the chat as a screen reader meets it");
    same(await page.evaluate(() => [CSS.highlights.has("dive"), getSelection().isCollapsed]), [true, true], "the selection, painted in the page and no longer selected");
    const waiting = section("risk").locator("[data-dive-row]");
    await waiting.waitFor({ timeout: 10_000 });
    n = Number(await waiting.getAttribute("data-dive-row"));
    await reads(lineOf(row(n)), "Starting a thread in T3", "the row's line while T3 is held");
    await settledIn(chat);
    await shot("d03-chat-starting");
  } finally {
    t3.setHold([]);
  }
  const thread = (await startedAfter(beforeMain, "the dive under What it costs")).thread;
  await reads(lineOf(chat), "T3 is preparing the run", "the chat's line once the thread has started");
  same(await chat.locator("[data-dive-step]").allInnerTexts(), ["Thread started in T3"], "the steps that are done while T3 prepares");
  await shot("d03-chat-preparing");
  await select(`[data-dive-row="${n}"] p`);
  await noPill("a selection that starts in a dive's row");
  await say("the chat opens at the click with the caret in its box, says a thread is starting before T3 answers, and then that T3 is preparing the run");

  // ---- 4. the agent is working ----
  at("the chat while the agent works");
  t3.run(thread);
  await reads(lineOf(chat), "The agent is working", "the chat's line once the run is running");
  same(await chat.locator("[data-dive-step]").allInnerTexts(), ["Thread started in T3", "T3 prepared the run"], "the steps that are done once the agent works");
  same(await chat.locator("[data-dive-hint]").innerText(), "A first question usually takes 12 to 25 seconds.", "the hint under the working line");
  if (!/^\d:\d\d$/.test(await chat.locator("[data-dive-clock]").innerText())) throw new Error("the working line has no clock");
  await shot("d04-chat-working");
  await say("once T3 says the run is running the chat says the agent is working, with a clock and how long a first question usually takes");

  // ---- 5. the agent asks ----
  at("the agent's question in the chat");
  const options = ["The names that are gone", "What still reads them", "Why no alias was kept"];
  ask(thread, "Which part do you want, the old names or what reads them?", options);
  await reads(() => chat.locator("[data-chat-option]").allInnerTexts(), options, "the question's choices as buttons");
  same(await chat.locator("[data-chat-question] p").first().innerText(), "Which part do you want, the old names or what reads them?", "the question in the chat");
  same(await chat.getByRole("group", { name: "Answers" }).locator("button").count(), 3, "the choices as a group named Answers");
  await focusIs("[data-chat-box]", "the chat's text box, after the question came");
  await sidebarRow.locator('[data-dive-mark="asking"]').waitFor({ timeout: 5000 });
  same(await sidebarRow.locator("[data-dive-mark]").innerText(), "A dive has a question", "the sidebar mark's words");
  const answerButton = row(n).locator("[data-dive-chat-open]");
  same([await answerButton.innerText(), await answerButton.getAttribute("aria-expanded"), await answerButton.getAttribute("aria-haspopup")], ["Answer", "true", "dialog"], "the row's main button while its chat is open");
  await reads(told, `The agent asks: Which part do you want, the old names or what reads them? Options: ${options.join(", ")}.`, "what a screen reader hears when the question comes");
  await settledIn(chat);
  await shot("d05-chat-question");
  await say("the agent's question shows in the chat with its three choices as buttons, the caret stays in the box, and the item's sidebar row is marked");

  // ---- 6. answering by a choice ----
  at("answering by a choice");
  await chat.locator("[data-chat-option]").nth(1).click();
  await chat.waitFor({ state: "detached", timeout: 5000 });
  await focusIs(inItem(`[data-dive-row="${n}"] button`), "the row's first button, after the answer");
  const seen = new Set();
  for (const until = Date.now() + 7500; Date.now() < until; await sleep(200)) seen.add(await lineOf(row(n))());
  const unexpected = [...seen].filter((text) => !AFTER_AN_ANSWER.includes(text));
  if (unexpected.length > 0) throw new Error(`after the answer the row read ${JSON.stringify(unexpected)}`);
  await reads(lineOf(row(n)), "The agent is working", "the row's line two polls after the answer");
  same(await sentTo(thread, 1), [`[review] review ${seed.review} · dive ${n} · answer 1\nWhat still reads them\n\nHandle with the use-review skill: ask again with \`review ask\`, or land the dive with \`review dive\`.`], "what T3 was sent for the choice");
  same(await sidebarRow.locator("[data-dive-mark]").count(), 0, "the sidebar mark once the question is answered");
  same(await told(), "Sent. The dive waits at the foot of What it costs.", "what a screen reader hears once T3 has the answer");
  await shot("d06-row-working");
  await say("a clicked choice is sent as the answer, the chat shrinks into the row at the foot of What it costs, and through two polls the row reads working and never stopped");

  // ---- 7. after a reload ----
  at("the row and its chat after a reload");
  await page.reload();
  await openReview();
  await openItem(DIVE_ITEM);
  await row(n).waitFor({ timeout: 10_000 });
  const openChat = row(n).locator("[data-dive-chat-open]");
  same([await openChat.innerText(), await openChat.getAttribute("aria-expanded")], ["Open chat", "false"], "the row's main button after a reload");
  await openChat.click();
  await chat.waitFor({ timeout: 5000 });
  same(
    [await chat.locator("[data-chat-log] li").allInnerTexts(), await chat.locator("[data-chat-option]").count()],
    [["Which part do you want, the old names or what reads them?", "You: What still reads them"], 0],
    "the chat's log of an answered question",
  );
  await settledIn(chat);
  await shot("d07-chat-log");
  await page.keyboard.press("Escape");
  await chat.waitFor({ state: "detached", timeout: 5000 });
  await focusIs(inItem(`[data-dive-row="${n}"] button`), "the row's first button, after Escape");
  ask(thread, "Do you want the files named, or only how many?", ["Name the files", "Only how many"]);
  await reads(lineOf(row(n)), "Waiting on you: Do you want the files named, or only how many?", "the row's line when the agent asks again");
  await row(n).locator("[data-dive-chat-open]").click();
  await chat.waitFor({ timeout: 5000 });
  same(
    [await chat.locator("[data-chat-question] p").first().innerText(), await chat.locator("[data-chat-option]").allInnerTexts()],
    ["Do you want the files named, or only how many?", ["Name the files", "Only how many"]],
    "the chat that Answer opens",
  );
  // Down from a choice moves to the next one, as in any list the user scans with the keyboard.
  await chat.locator("[data-chat-option]").first().focus();
  await page.keyboard.press("ArrowDown");
  await focusIs("[data-dive-chat] [data-chat-option]:nth-of-type(2)", "the second choice, after Down");
  await chat.locator("[data-chat-box]").fill("Name them, and say which is biggest.");
  await page.keyboard.press("Control+Enter");
  await chat.waitFor({ state: "detached", timeout: 5000 });
  same(firstLine((await sentTo(thread, 2))[1]), `[review] review ${seed.review} · dive ${n} · answer 2`, "what T3 was sent for the typed answer");
  if (!(await sentTo(thread, 2))[1].includes("\nName them, and say which is biggest.\n")) throw new Error("the typed answer didn't reach the thread");
  await say("after a reload the row is still there, its chat shows the answered question as text, and Answer opens the next question, which takes typed words");

  // ---- 8. a run that ends with nothing ----
  at("a dive whose run ended with no question and no dive");
  // Two runs are queued behind the first, one for each answer. Each takes over as the one before it ends.
  t3.finish(thread);
  t3.finish(thread);
  await sleep(4000);
  await reads(lineOf(row(n)), "The agent is working", "the row's line while a queued run is active");
  t3.finish(thread);
  await reads(lineOf(row(n)), "The agent's run ended with no question and no dive", "the row's line two polls after the last run ended", 30_000);
  same(
    await row(n).locator("button, a").evaluateAll((all) => all.map((el) => el.innerText.trim())),
    ["Open chat", "Retry", "Open in T3", "Discard"],
    "the stopped row's buttons",
  );
  await sidebarRow.locator('[data-dive-mark="trouble"]').waitFor({ timeout: 5000 });
  same(await told(), "The agent's run ended with no question and no dive", "what a screen reader hears when the dive stops");
  await row(n).scrollIntoViewIfNeeded();
  await shot("d08-row-stopped");
  await row(n).locator("[data-dive-retry]").click();
  same(firstLine((await sentTo(thread, 3))[2]), `[review] review ${seed.review} · dive ${n} · retry`, "what Retry sent");
  await reads(lineOf(row(n)), "The agent is working", "the row's line after Retry");
  await say("a run that ends with nothing reads stopped after two polls, with Open chat, Retry, Open in T3 and Discard, and Retry asks the agent to carry on");

  // ---- 9. landing ----
  at("a dive landing in its section");
  const landedWords = {
    topic: "Old variable names",
    answer: "Nothing maps the old names to the new tokens. A rule that still reads `--indigo` gets the browser's default.",
    detail: ["What can still read an old name:", "", "- a stylesheet outside `src/theme`", "- a style a page wrote by hand", "", "```css", "color: var(--indigo);", "```"].join("\n"),
    snippets: [{ file: "src/theme/tokens.ts", caption: "The names a component can use now.", code: "export const accent = 'var(--accent)';\nexport const ink = 'var(--ink)';" }],
  };
  land(thread, landedWords);
  await fold(n).waitFor({ timeout: 10_000 });
  await row(n).waitFor({ state: "detached" });
  same(
    [await section("risk").locator(`[data-dive="${n}"]`).count(), await fold(n).getAttribute("data-fold"), await fold(n).locator("[data-dive-topic]").innerText(), await fold(n).locator("[data-dive-preview]").textContent()],
    [1, "shut", "Deeper dive: Old variable names", "Nothing maps the old names to the new tokens. A rule that still reads --indigo gets the browser's default."],
    "the landed fold, shut, under What it costs",
  );
  // Retry had the focus when its row gave way to the fold.
  await focusIs(inItem(`[data-dive="${n}"] [data-dive-toggle]`), "the landed fold's row");
  same(await told(), "The dive landed: Old variable names.", "what a screen reader hears when the dive lands");
  same(await sidebarRow.locator("[data-dive-mark]").count(), 0, "the sidebar mark once the dive has landed");
  await fold(n).locator("[data-dive-toggle]").click();
  const body = fold(n).locator(`[data-dive-body="${n}"]`);
  await body.waitFor();
  same(
    [
      await fold(n).getAttribute("data-fold"),
      await body.locator("[data-dive-quote]").innerText(),
      await body.locator("[data-dive-answer] code").allInnerTexts(),
      await body.locator("[data-markdown] li").allInnerTexts(),
      await body.locator("[data-markdown] pre").innerText(),
      await body.locator('[data-dive-snippet="src/theme/tokens.ts"] [data-code] pre').innerText(),
    ],
    ["open", firstCost, ["--indigo"], ["a stylesheet outside src/theme", "a style a page wrote by hand"], "color: var(--indigo);", "export const accent = 'var(--accent)';\nexport const ink = 'var(--ink)';"],
    "the open fold: the quote, the answer, the detail as a list and a code block, and the snippet",
  );
  await fold(n).scrollIntoViewIfNeeded();
  await settledIn(fold(n));
  await shot("d09-fold-open");
  await body.locator('[data-diff-open="src/theme/tokens.ts"]').click();
  await page.locator("[data-diff-view]").waitFor({ timeout: 10_000 });
  if (!/accent/.test(await page.locator("[data-diff-view]").innerText())) throw new Error("the snippet's Full diff shows none of its file");
  await page.keyboard.press("Escape");
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  await say("the row becomes a shut fold named by the dive's topic under What it costs, and open it shows the quote, the answer, the detail as a list and a code block, and a snippet whose Full diff opens the viewer");

  // ---- 10. a dive on a dive, with D ----
  at("a dive nested in a dive, started with D");
  await select(`[data-dive-body="${n}"] [data-dive-answer]`);
  same(await pillFor(), ["risk", String(n)], "a selection inside a landed dive");
  const beforeNested = t3.started().length;
  await page.keyboard.press("d");
  await chat.waitFor({ timeout: 5000 });
  await focusIs("[data-chat-box]", "the chat's text box, after D");
  const nestedRow = fold(n).locator("[data-dive-row]");
  await nestedRow.waitFor({ timeout: 10_000 });
  const nested = Number(await nestedRow.getAttribute("data-dive-row"));
  const nestedStart = await startedAfter(beforeNested, "the nested dive");
  if (!nestedStart.message.includes('The user selected this inside the dive "Old variable names", under "What it costs", and wants to dive deeper:')) throw new Error(`the nested dive's first message is ${JSON.stringify(nestedStart.message.slice(0, 200))}`);
  land(nestedStart.thread, { topic: "The browser's default", answer: "A custom property that is not set makes the whole declaration invalid, so the colour falls back to what the element inherits." });
  await fold(nested).waitFor({ timeout: 10_000 });
  // Its chat was open with nothing typed, so it closed by itself, and the focus it held went to the new fold.
  await chat.waitFor({ state: "detached", timeout: 5000 });
  await focusIs(inItem(`[data-dive="${nested}"] [data-dive-toggle]`), "the nested fold's row");
  same(await body.locator(`[data-dive="${nested}"]`).count(), 1, "the nested fold, inside the first fold's body");
  await fold(nested).locator("[data-dive-toggle]").click();
  await select(`[data-dive-body="${nested}"] [data-dive-answer]`);
  same(await pillFor(), ["risk", String(nested)], "a selection inside the nested dive");
  await shot("d10-nested");
  await unselect();
  await pill.waitFor({ state: "detached", timeout: 5000 });
  await page.keyboard.press("d");
  await sleep(300);
  if ((await chat.count()) !== 0) throw new Error("D started a dive with nothing selected");
  await say("D starts a dive from a selection inside a landed dive, the new fold lands inside the first, and D does nothing with no selection");

  // ---- 11. a stale dive ----
  at("a dive written before the code changed");
  const tokens = join(seed.repo, "src", "theme", "tokens.ts");
  write(seed.repo, "src/theme/tokens.ts", `${readFileSync(tokens, "utf8")}export const alert = 'var(--alert)';\n`);
  commit(seed.repo, "Name the alert token");
  await head(n).locator("[data-dive-stale]").waitFor({ timeout: 45_000 });
  same(await head(n).locator("[data-dive-stale]").innerText(), "Written before the code changed", "the stale dive's tag");
  same(await head(n).locator("[data-dive-again]").innerText(), "Ask again", "the stale dive's button");
  await fold(n).scrollIntoViewIfNeeded();
  await shot("d11-stale");
  const beforeAgain = t3.started().length;
  await head(n).locator("[data-dive-again]").click();
  const againStart = await startedAfter(beforeAgain, "Ask again");
  if (!againStart.message.includes(`The user asked this before as dive ${n}, "Old variable names". The code has changed since.`)) throw new Error(`Ask again's first message is ${JSON.stringify(againStart.message.slice(0, 200))}`);
  const againRow = section("risk").locator("[data-dive-row]");
  await againRow.waitFor({ timeout: 10_000 });
  const again = Number(await againRow.getAttribute("data-dive-row"));
  same([await chat.count(), await head(n).locator("[data-dive-again]").count()], [0, 0], "no chat for Ask again, and no second Ask again while the first is in progress");
  land(againStart.thread, { topic: "Old names, asked again", answer: "Still nothing maps the old names. The tokens file now names the alert colour too." });
  await fold(again).waitFor({ timeout: 10_000 });
  same([await fold(n).count(), await head(n).locator("[data-dive-again]").count(), await head(again).locator("[data-dive-stale]").count()], [1, 1, 0], "the old fold beside the new one");
  await say("a commit to one of the item's files marks the dive as written before the code changed, Ask again starts a thread that names the old topic, and the old fold stays when the new one lands");

  // ---- 12. removing a dive, and putting it back ----
  at("removing a dive and putting it back");
  await head(n).locator("[data-dive-remove]").click();
  await fold(n).waitFor({ state: "detached", timeout: 10_000 });
  same(await fold(nested).count(), 0, "the dive nested in the one removed");
  await toast.waitFor({ timeout: 5000 });
  same([await toast.locator("[data-toast-title]").innerText(), await toast.locator("[data-toast-action]").innerText()], ['Removed "Old variable names" and 1 dive nested in it', "Undo"], "the notice after removing");
  await focusIs(inItem(`[data-dive="${again}"] [data-dive-toggle]`), "the next dive's row, after removing");
  same(await told(), "Removed Old variable names. Undo is available.", "what a screen reader hears after removing");
  await shot("d12-removed");
  await toast.locator("[data-toast-action]").click();
  await fold(n).waitFor({ timeout: 10_000 });
  await fold(nested).waitFor({ timeout: 5000 });
  await focusIs(inItem(`[data-dive="${n}"] [data-dive-toggle]`), "the fold put back");
  same(await told(), "Put back Old variable names.", "what a screen reader hears after Undo");
  await head(n).locator("[data-dive-remove]").click();
  await fold(n).waitFor({ state: "detached", timeout: 10_000 });
  // Past the ten seconds Undo has, the removal is for good.
  await sleep(12_000);
  await page.reload();
  await openReview();
  await openItem(DIVE_ITEM);
  await fold(again).waitFor({ timeout: 10_000 });
  same([await fold(n).count(), await fold(nested).count()], [0, 0], "the removed dives after a reload");
  await say("the bin removes a dive and the one nested in it, Undo brings both back, and a removal left alone is still gone after a reload");

  // ---- 13. a row of Also on file that keeps a dive after its own words go ----
  at("a dive in What speaks for it");
  const reasons = section("weigh");
  if ((await reasons.getAttribute("data-fold")) !== "open") await reasons.locator("[data-fold-toggle]").click();
  await reasons.locator("li").first().waitFor();
  await select('[data-section="weigh"] li');
  same(await pillFor(), ["weigh", null], "a selection in What speaks for it");
  const beforeReasons = t3.started().length;
  await pill.locator("[data-pill-dive]").click();
  await chat.waitFor({ timeout: 5000 });
  const inReasons = reasons.locator("[data-dive-row]");
  await inReasons.waitFor({ timeout: 10_000 });
  const fourth = Number(await inReasons.getAttribute("data-dive-row"));
  const reasonsThread = (await startedAfter(beforeReasons, "the dive in What speaks for it")).thread;
  await page.keyboard.press("Escape");
  await chat.waitFor({ state: "detached", timeout: 5000 });
  await reasons.locator("[data-fold-toggle]").click();
  await reads(() => reasons.locator("[data-fold-preview]").textContent(), "2 reasons · 1 dive", "the shut row's preview with a dive in progress");

  at("a question from a dive that is out of sight");
  ask(reasonsThread, "Should the test check the dark values too?");
  await toast.locator("[data-toast-action]").waitFor({ timeout: 10_000 });
  same(
    [await toast.locator("[data-toast-title]").innerText(), await toast.locator("[data-toast-action]").innerText(), await reasons.locator("[data-fold-preview]").textContent(), await reasons.locator('[data-fold-toggle] [data-dive-mark="asking"]').count()],
    ["A dive in What speaks for it has a question", "Show", "2 reasons · 1 dive · 1 waiting on you", 1],
    "the notice, and the shut row, when a dive out of sight asks",
  );
  same(await told(), "A dive in What speaks for it has a question.", "what a screen reader hears when a dive out of sight asks");
  await shot("d13-question-notice");
  await toast.locator("[data-toast-action]").click();
  await chat.waitFor({ timeout: 5000 });
  // The agent's run may still be going as it asks, and then a hint follows the question.
  same([await reasons.getAttribute("data-fold"), await chat.locator("[data-chat-question] p").first().innerText(), await chat.locator("[data-chat-option]").count()], ["open", "Should the test check the dark values too?", 0], "what Show opens");
  await chat.locator("[data-chat-box]").fill("Yes, both themes.");
  await chat.locator("[data-chat-send]").click();
  await chat.waitFor({ state: "detached", timeout: 5000 });
  same(firstLine((await sentTo(reasonsThread, 1))[0]), `[review] review ${seed.review} · dive ${fourth} · answer 1`, "what T3 was sent for the answer typed after Show");

  at("words T3 refused, then a landing that goes before them");
  t3.setFail(["send"]);
  await inReasons.locator("[data-dive-chat-open]").click();
  await chat.waitFor({ timeout: 5000 });
  await chat.locator("[data-chat-box]").fill("Only the light theme, then.");
  await chat.locator("[data-chat-send]").click();
  await reads(async () => (await lineOf(inReasons)()).startsWith("Your words didn't reach T3"), true, "the row once T3 refused the words");
  t3.setFail(false);
  // More words, left in the chat as the user tucks it away.
  if (!(await chat.isVisible())) await inReasons.locator("[data-dive-chat-open]").click();
  await chat.locator("[data-chat-box]").fill("And the dark theme?");
  await page.keyboard.press("Escape");
  await chat.waitFor({ state: "detached", timeout: 5000 });
  land(reasonsThread, { topic: "What the test checks", answer: "It renders a button and reads its label. No test reads a colour in either theme." });
  await fold(fourth).waitFor({ timeout: 10_000 });
  const untaken = toast.filter({ hasText: "A dive landed before your words were sent" });
  await untaken.waitFor({ timeout: 5000 });
  same(await untaken.locator("p").nth(1).innerText(), "Only the light theme, then.\nAnd the dark theme?", "the notice that quotes the words T3 never took and the words left in the tucked chat");
  same(await told(), "The dive landed: What the test checks. Your words were not sent.", "what a screen reader hears when a dive lands before T3 took the words");
  await untaken.locator("[data-toast-close]").click();
  await say("a dive that lands while T3 has refused the user's words, and while its tucked chat holds more, says so and quotes them all");
  await reasons.locator("[data-fold-toggle]").click();
  await reads(() => reasons.locator("[data-fold-preview]").textContent(), "2 reasons · 1 dive", "the shut row's preview with a landed dive");
  await say("a dive that asks while its row is shut raises a notice with Show, which opens the row and the chat, and the shut row counts its dive");

  at("a row with a dive and no words of its own");
  const copy = tempDir("review-verify-copy-");
  try {
    const pulled = cliJson(env, ["pull", seed.review, "--item", DIVE_ITEM, "--out", copy]);
    if (!pulled.result.ok) throw new Error(`review pull: ${JSON.stringify(pulled.result)}`);
    const file = join(copy, "items", DIVE_ITEM, "item.json");
    writeFileSync(file, JSON.stringify({ ...readJson(file), pros: [] }, null, 2));
    const wrote = cliJson(env, ["commit", seed.review, "--from", copy, "--note", "The reasons moved to another item"]);
    if (!wrote.result.ok) throw new Error(`review commit: ${JSON.stringify(wrote.result)}`);
  } finally {
    removeQuietly(copy);
  }
  await reads(() => reasons.locator("[data-fold-preview]").textContent(), "1 dive", "the row's preview once the item gives no reasons");
  await reasons.locator("[data-fold-toggle]").click();
  await fold(fourth).waitFor({ timeout: 5000 });
  const emptyFirst = await reasons.evaluate((el) => {
    const [note, dive] = [el.querySelector("[data-fold-empty]"), el.querySelector("[data-dive]")];
    return note !== null && dive !== null && note.textContent === "Nothing here now." && (note.compareDocumentPosition(dive) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
  if (!emptyFirst) throw new Error("the row doesn't say Nothing here now. above its dive");
  await reasons.scrollIntoViewIfNeeded();
  await settledIn(reasons);
  await shot("d13-fold-with-only-a-dive");
  await say("a row whose own words went still shows for its dive, says 1 dive while shut, and says Nothing here now. above the dive");

  // ---- 14. one dive left in progress, for the settle that follows ----
  at("a dive left in progress");
  await select("[data-item-summary]", "[data-item-summary]", 60);
  same(await pillFor(), ["summary", null], "a selection in the summary");
  const beforeLeft = t3.started().length;
  await pill.locator("[data-pill-dive]").click();
  await chat.waitFor({ timeout: 5000 });
  const leftRow = section("summary").locator("[data-dive-row]");
  await leftRow.waitFor({ timeout: 10_000 });
  const left = Number(await leftRow.getAttribute("data-dive-row"));
  const leftThread = (await startedAfter(beforeLeft, "the dive in the summary")).thread;
  await chat.locator("[data-chat-box]").fill("Mostly the second paragraph.");
  await openItem("retry-with-backoff");
  await chat.waitFor({ state: "detached", timeout: 5000 });
  await openItem(DIVE_ITEM);
  await leftRow.waitFor({ timeout: 10_000 });
  await leftRow.locator("[data-dive-chat-open]").click();
  await chat.waitFor({ timeout: 5000 });
  same(await chat.locator("[data-chat-box]").inputValue(), "Mostly the second paragraph.", "the words in a dive's chat after a move to another item and back");
  await say("a dive from the summary waits in a row under it, and the words left in its chat wait through a move to another item and back");

  // The window's next message to a dive never reaches the server: it fails once the user has left the item.
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = (input, init) => {
      if (typeof init?.body !== "string" || JSON.parse(init.body).kind !== "answer_dive") return real(input, init);
      window.fetch = real;
      return new Promise((_, reject) => {
        window.dropDiveSend = () => reject(new TypeError("Failed to fetch"));
      });
    };
  });
  await chat.locator("[data-chat-send]").click();
  await page.waitForFunction(() => typeof window.dropDiveSend === "function", null, { timeout: 5000 });
  // The user leaves by the keyboard, so nothing tucks the chat away first: the focus leaves the chat, and J opens the next item.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("j");
  await itemPage.waitFor({ state: "detached", timeout: 5000 });
  await page.evaluate(() => window.dropDiveSend());
  const unsentAway = toast.filter({ hasText: "Couldn't send your words to the dive" });
  await unsentAway.waitFor({ timeout: 5000 });
  same(await unsentAway.locator("p").nth(1).innerText(), "Review Assistant's server didn't answer. If it happens again, restart the app.\nMostly the second paragraph.", "the notice of a send that failed after the user left the item");
  await unsentAway.locator("[data-toast-close]").click();
  await openItem(DIVE_ITEM);
  await leftRow.waitFor({ timeout: 10_000 });
  await leftRow.locator("[data-dive-chat-open]").click();
  await chat.waitFor({ timeout: 5000 });
  same(await chat.locator("[data-chat-box]").inputValue(), "Mostly the second paragraph.", "the words of that send in the dive's chat once the user is back");
  // They stay in the chat as the user tucks it away, for the settle that follows.
  await page.keyboard.press("Escape");
  await chat.waitFor({ state: "detached", timeout: 5000 });
  await say("a send that fails after the user left the item by the keyboard raises a notice that quotes its words, and puts them back in the dive's chat");

  // The window's next start never reaches the server either: it fails once the user has sent words from its chat and left.
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = (input, init) => {
      if (init?.method !== "POST" || !String(input).endsWith("/dives")) return real(input, init);
      window.fetch = real;
      return new Promise((_, reject) => {
        window.dropDiveStart = () => reject(new TypeError("Failed to fetch"));
      });
    };
  });
  await select('[data-section="risk"] li');
  await pill.waitFor({ timeout: 5000 });
  await pill.locator("[data-pill-dive]").click();
  await chat.waitFor({ timeout: 5000 });
  await page.waitForFunction(() => typeof window.dropDiveStart === "function", null, { timeout: 5000 });
  await chat.locator("[data-chat-box]").fill("Is the fallback line tested?");
  await chat.locator("[data-chat-send]").click();
  await reads(() => chat.locator("[data-chat-box]").inputValue(), "", "the box once its words were sent before the start answered");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("j");
  await itemPage.waitFor({ state: "detached", timeout: 5000 });
  await page.evaluate(() => window.dropDiveStart());
  const notStarted = toast.filter({ hasText: "Couldn't start the dive" });
  await notStarted.waitFor({ timeout: 5000 });
  same(await notStarted.locator("p").nth(1).innerText(), "Review Assistant's server didn't answer. If it happens again, restart the app.\nIs the fallback line tested?", "the notice of a start that failed after the user left, with the words they sent before it answered");
  await notStarted.locator("[data-toast-close]").click();
  await openItem(DIVE_ITEM);
  await say("a start that fails after the user left the item quotes the words they sent from its chat before it answered");

  // The server takes the next start at once. The window hears its answer, and reads the item again, only once the user has
  // binned the dive it nests in, so no page shows the new dive.
  at("words left in a dive no page showed, nested in a dive the user bins");
  if ((await reasons.getAttribute("data-fold")) !== "open") await reasons.locator("[data-fold-toggle]").click();
  await fold(fourth).waitFor({ timeout: 5000 });
  if ((await itemPage.locator(`[data-dive-body="${fourth}"]`).count()) === 0) await head(fourth).locator("[data-dive-toggle]").click();
  await page.evaluate((item) => {
    const real = window.fetch;
    const reads = [];
    let holding = true;
    window.rowsShown = new Set();
    const rows = new MutationObserver(() => {
      for (const row of document.querySelectorAll("[data-dive-row]")) window.rowsShown.add(row.getAttribute("data-dive-row"));
    });
    rows.observe(document.body, { childList: true, subtree: true });
    window.fetch = (input, init) => {
      const url = String(input);
      if (holding && (init?.method ?? "GET") === "GET" && url.endsWith(`/items/${item}`)) return new Promise((go) => reads.push(go)).then(() => real(input, init));
      if (init?.method === "POST" && url.endsWith("/dives")) return real(input, init).then((answer) => new Promise((resolve) => (window.answerDiveStart = () => resolve(answer))));
      return real(input, init);
    };
    window.readItemAgain = () => {
      holding = false;
      for (const go of reads.splice(0)) go();
    };
    window.stopHolding = () => {
      rows.disconnect();
      window.fetch = real;
    };
  }, DIVE_ITEM);
  const beforeHidden = t3.started().length;
  await select(`[data-dive-body="${fourth}"] [data-dive-answer]`);
  same(await pillFor(), ["weigh", String(fourth)], "a selection inside the dive in What speaks for it");
  await pill.locator("[data-pill-dive]").click();
  await chat.waitFor({ timeout: 5000 });
  const hiddenStart = await startedAfter(beforeHidden, "the dive nested in the dive in What speaks for it");
  const hidden = Number(/· dive (\d+) ·/.exec(firstLine(hiddenStart.message))?.[1]);
  await page.waitForFunction(() => typeof window.answerDiveStart === "function", null, { timeout: 5000 });
  await chat.locator("[data-chat-box]").fill("Does a test read the dark values?");
  await page.keyboard.press("Escape");
  await chat.waitFor({ state: "detached", timeout: 5000 });
  await head(fourth).locator("[data-dive-remove]").click();
  await toast.filter({ hasText: 'Removed "What the test checks"' }).waitFor({ timeout: 10_000 });
  await page.evaluate(() => window.readItemAgain());
  await fold(fourth).waitFor({ state: "detached", timeout: 10_000 });
  await page.evaluate(() => window.answerDiveStart());
  const hiddenWords = toast.filter({ hasText: "A dive ended before your words were sent" });
  await hiddenWords.waitFor({ timeout: 10_000 });
  same(await hiddenWords.locator("p").nth(1).innerText(), "Does a test read the dark values?", "the notice of words left in a dive no page showed, once the user binned the dive it nests in");
  same(await page.evaluate((n) => window.rowsShown.has(String(n)), hidden), false, "whether any page showed the dive nested in the binned one");
  await page.evaluate(() => window.stopHolding());
  await hiddenWords.locator("[data-toast-close]").click();
  // Past the ten seconds Undo has, the nested dive is dropped and its thread told.
  same(firstLine((await sentTo(hiddenStart.thread, 1))[0]), `[review] review ${seed.review} · dive ${hidden} · dropped`, "what the thread of a dive nested in a binned one was sent");
  await say("words left in a dive whose start answered only after the user binned the dive it nests in are quoted in a notice, and its thread is told it was dropped");

  // The commit and the rewrite left the approval behind the code. The user approves the item as it is now, as the steps
  // after these expect it.
  const approveAgain = itemPage.locator("[data-approve-again]");
  if ((await approveAgain.count()) === 1) await approveAgain.click();
  await page.locator('[data-item-place] [data-status="approved"]').waitFor({ timeout: 10_000 });

  // ---- 15. a dive never puts its item in a thread ----
  statuses.add(await sidebarRow.getAttribute("data-status"));
  if (statuses.has("thread") || statuses.has("failed")) throw new Error(`during the dives the item's status read ${JSON.stringify([...statuses])}`);
  tell("through every dive step the item's status never read In a thread");

  return { left: [{ n: left, thread: leftThread, words: "Mostly the second paragraph." }], landed: [again] };
}

/** On a settled review: the item shows its landed dives, and offers none of the dive actions. */
export async function settledDives({ page, same, openItem }, dives) {
  const itemPage = page.locator(`[data-item-page="${DIVE_ITEM}"]`);
  await openItem(DIVE_ITEM);
  for (const n of dives.landed) await itemPage.locator(`[data-dive="${n}"]`).waitFor({ timeout: 10_000 });
  same(
    [
      await itemPage.locator("[data-dive]").count(),
      await itemPage.locator("[data-dive-row]").count(),
      await itemPage.locator("[data-dive-remove], [data-dive-again], [data-dive-stale], [data-dive-retry], [data-dive-discard], [data-dive-chat-open]").count(),
      await itemPage.locator("[data-dive] [data-dive-open]").count(),
    ],
    [dives.landed.length, 0, 0, dives.landed.length],
    "a settled item's dives: the landed folds, no row, no dive action, and Open in T3",
  );
  await itemPage.locator(`[data-dive="${dives.landed[0]}"] [data-dive-toggle]`).click();
  await itemPage.locator(`[data-dive-body="${dives.landed[0]}"]`).waitFor();
  for (const selector of ['[data-section="risk"] li', `[data-dive-body="${dives.landed[0]}"] [data-dive-answer]`]) {
    await page.evaluate((sel) => {
      const el = document.querySelector(`[data-item-page] ${sel}`);
      getSelection().selectAllChildren(el);
    }, selector);
    await sleep(450);
    if ((await page.locator("[data-dive-pill]").count()) !== 0) throw new Error("a settled review offers Dive deeper on a selection");
    await page.keyboard.press("d");
    await sleep(300);
    if ((await page.locator("[data-dive-chat]").count()) !== 0) throw new Error("D started a dive on a settled review");
    await page.evaluate(() => getSelection().removeAllRanges());
  }
  // The picture the caller takes next shows the open fold whole.
  await itemPage.locator(`[data-dive="${dives.landed[0]}"]`).evaluate((el) => el.scrollIntoView({ block: "center" }));
}
