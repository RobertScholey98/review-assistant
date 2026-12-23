/** Release B. Exercise the built renderer and private app with a disposable
 * repository. Only the provider responses are simulated. */
import { join } from "node:path";
import { T3_CODE_LIGHT_THEME_COLORS } from "../../src/core/appearance/t3/themePalettes.ts";
import { chromium } from "playwright";
import { commit, git, initRepo, removeQuietly, tempDir, write } from "../lib/harness.mjs";
import { privateFixture, diagnostics } from "../lib/privateFixture.mjs";

const temp = tempDir("verify-conversations-");
const repo = initRepo(join(temp, "controls"));
let fixture = await privateFixture(join(temp, "home"));
const browser = await chromium.launch();
const page = await browser.newPage({ colorScheme: "light", reducedMotion: "reduce", viewport: { width: 1480, height: 970 } });
page.setDefaultTimeout(6000);
const { check, wait, find, click, shot, report, errors } = diagnostics(page, process.argv[2], "requests");
let id;
const view = () => fixture.ui.view(id);
const until = async (predicate, step) => {
  for (let i = 0; i < 50; i++) {
    if (await predicate()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw Error(step);
};
const tick = async () => {
  const service = fixture.server.service;
  for (let i = 0; i < 3; i++) {
    await service.idle();
    await service.pollRounds();
    await service.pollAsks();
  }
  await service.idle();
};
const open = async () => {
  await page.goto(fixture.server.url);
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-activity-open]");
};
const close = async () => {
  await page.keyboard.press("Escape");
  await find("[data-review-status]").waitFor({ state: "hidden" });
};
const inbox = async () => {
  await click("[data-activity-open]");
  await wait("[data-topic-inbox]");
};
const row = (n) => '[data-topic-row="' + n + '"]';
const show = async (n) => {
  const back = find("[data-topic]").getByText("Topics", { exact: true });
  if (!(await find(row(n)).isVisible()) && (await back.isVisible())) await back.click();
  await click(row(n));
  await wait('[data-topic="' + n + '"] [data-topic-message]');
};
const layout = async (label) => {
  const dimensions = await find("[data-topic-inbox]").evaluate((el) => [el.clientWidth, el.scrollWidth, el.getBoundingClientRect().height]);
  check(label + " keeps Activity within its window", dimensions[1] <= dimensions[0] + 1 && dimensions[2] > 100, dimensions);
};
const radius = "Round the corners";
const background = "darken the background";
const words = radius + " and " + background + ".";
const later = "Keep the focus ring and show tooltips on disabled inputs only.";
const draft = "Would this also apply to menus?";
const field = "[data-topic] [data-chain-words]";
const foot = "[data-comments-new]";
const feedback = async (text, button) => {
  await find(foot + " [data-chain-words]").fill(text);
  await click(foot + ' [data-comment-access="change"]');
  await wait(foot + " [data-add-pending]");
  if (button === "data-send-now") {
    // Simulate transport loss after SQLite accepted the operation. The
    // explicit second click must recover the receipt under its original ID.
    let saved;
    await page.route(
      "**/conversation",
      async (route) => {
        const response = await route.fetch();
        saved = await response.json();
        await route.abort("connectionreset");
      },
      { times: 1 },
    );
    await click(foot + " [data-send-now]");
    await wait(foot + " [data-chain-reason]");
    check(
      "A lost Send response leaves the submitted draft in place",
      saved?.ok && (await find(foot + " [data-chain-words]").inputValue()) === text,
    );
    const seenAgain = page.waitForResponse((r) => r.url().endsWith("/conversation"));
    await click(foot + " [data-send-now]");
    const replay = await (await seenAgain).json();
    check(
      "An explicit retry recovers the exact operation and message once",
      replay.ok &&
        replay.data.receipt.operation === saved.data.receipt.operation &&
        replay.data.chain === saved.data.chain &&
        (await view()).itemChains.length === 2,
    );
    return replay.data;
  }
  const response = page.waitForResponse((r) => r.url().endsWith("/conversation"));
  await click(foot + " [" + button + "]");
  const result = await (await response).json();
  if (!result.ok) throw Error(JSON.stringify(result.error));
  return result.data;
};
const css = "controls.css";
const style = (r, c) => ".control {\n  border-radius: " + r + "px;\n  background: " + c + ";\n}\n";
const save = (r, c) => write(repo, css, style(r, c));
const item = (title, summary, before, after) => ({
  chapter: 1,
  title,
  summary,
  files: [css],
  excerpts: [{ file: css, caption: title, before, after }],
});
const part = (key) => '[data-topic] [data-part="' + key + '"]';
const parts = async () => (await view()).itemChains.find((c) => c.n === 2)?.parts;
async function checkSharedToken() {
  await page.goto("about:blank");
  const project = initRepo(join(temp, "buttons"));
  const token = "tokens.css",
    button = "buttons.css";
  const old = ":root { --input-border: silver; }";
  const next = ":root { --input-border: grey; }";
  const consumer = "button { border-color: var(--input-border); }";
  write(project, token, old + "\n");
  commit(project, "Shared border");
  git(project, "checkout", "-qb", "feature");
  write(project, token, next + "\n");
  write(project, button, consumer + "\n");
  commit(project, "Add buttons and adjust the border");
  const target = await fixture.create(project, "Shared token");
  id = target.id;
  const describe = (title, file, before, after) => ({
    chapter: 1,
    title,
    summary: title + ".",
    files: [file],
    excerpts: [{ file, before, after, caption: title }],
  });
  await fixture.publish(target, [{ n: 1, title: "Controls", blurb: "Control borders." }], {
    token: describe("Darken input borders", token, old, next),
    buttons: describe("Use a shared button border", button, null, consumer),
  });
  const decision = await fixture.ui.item(id, "buttons");
  await fixture.ui.act(id, { kind: "approve", item: "buttons", expected: decision.decisionToken });
  fixture = await fixture.restart();
  await open();
  await wait("[data-chapter-label]");
  if ((await find("[data-chapter-label]").getAttribute("aria-expanded")) !== "true") await click("[data-chapter-label]");
  await click('[data-item-row="token"]');
  await click('[data-excerpt-location="1"]');
  await click("[data-impact]");
  await wait("[data-impact-decisions]");
  const impact = find("[data-impact-decisions]");
  await impact.locator("[data-impact-limits] summary").click();
  const text = await impact.innerText();
  check(
    "Shared CSS impact identifies the approved button consumer and the cascade limitation",
    text.includes("--input-border") && text.includes("Use a shared button border") && /cascade/.test(text),
    text,
  );
  await shot("impact", "Possible effects on button borders still need a reviewer’s decision");
}
const script = async () => {
  save(0, "white");
  commit(repo, "Existing controls");
  git(repo, "checkout", "-qb", "feature");
  save(2, "ivory");
  commit(repo, "Refresh form controls");
  const target = await fixture.create(repo, "Form controls");
  id = target.id;
  const chapter = [{ n: 1, title: "Form controls", blurb: "Shape and contrast." }];
  const items = {
    forms: item("Form fields", "The input styles now share a rule.", style(0, "white").trimEnd(), style(2, "ivory").trimEnd()),
    corners: {
      ...item("Field corners", "The corner radius is two pixels.", "  border-radius: 0px;", "  border-radius: 2px;"),
      open: ["Should the radius apply to menus?"],
    },
    fill: item("Field fill", "The background is ivory.", "  background: white;", "  background: ivory;"),
  };
  await fixture.publish(target, chapter, items);
  await open();
  await page.getByText("Start reviewing", { exact: true }).click();
  await wait("[data-item-summary]");
  const pending = await feedback(later, "data-add-pending");
  check("Add to pending stores one message without a provider call", pending.chain === 1 && fixture.bridge.started.length === 1);
  const sent = await feedback(words, "data-send-now");
  check("Send now returns a new operation with its own entry", sent.chain === 2 && sent.receipt.entries[0].chain === 2, sent.receipt);
  await tick();
  const planner = fixture.bridge.started.at(-1);
  check(
    "The read-only planner receives exactly the selected words",
    planner.title === "Plan change requests" &&
      planner.agent.access === "read-only" &&
      planner.message.includes(words) &&
      !planner.message.includes(later),
  );
  const intervening = "Keep the focus outline accessible.";
  const savedDuringPlanning = await feedback(intervening, "data-add-pending");
  check(
    "A pending edit during planning leaves the selected Send and planner alone",
    savedDuringPlanning.chain === 3 && fixture.bridge.started.at(-1).thread === planner.thread,
  );
  fixture.bridge.finish(
    planner.thread,
    false,
    JSON.stringify({
      groups: [["2.1"]],
      conflicts: [],
      parts: {
        2.1: [
          { label: "Field corners", quote: radius },
          { label: "Field fill", quote: background },
        ],
      },
    }),
  );
  await tick();
  const writer = fixture.bridge.started.at(-1);
  check(
    "One writer receives the two scoped parts and the original message",
    writer.message.includes("2.1.2") &&
      writer.message.includes("2.1.3") &&
      !writer.message.includes(later) &&
      !writer.message.includes(intervening) &&
      writer.message.includes(words),
  );
  await inbox();
  await show(2);
  await wait(part("2.1.2"));
  await find(field).fill(draft);
  await show(1);
  check("The unsent reply stays in its own topic", (await find(field).inputValue()) === "");
  await show(2);
  check("The original topic restores its draft", (await find(field).inputValue()) === draft);
  await layout("Light appearance");
  await shot("work", "One message with two parts in progress and one independent pending request");
  await close();
  save(8, "ivory");
  const sha = commit(repo, "Round the corners of form controls");
  const result = await fixture.server.service.reply(
    id,
    {
      thread: writer.thread,
      assignment: 1,
      chain: 2,
      text: "The radius is now eight pixels. How dark should the field be?",
      report: JSON.stringify({
        attempt: 1,
        parts: [
          { key: "2.1.2", outcome: "changed", reason: "The field now uses an eight-pixel radius.", commits: [sha], items: ["corners"] },
          { key: "2.1.3", outcome: "question", reason: "Which shade should I use?", commits: [], items: ["fill"] },
        ],
      }),
    },
    fixture.bridge.grant(writer.thread),
  );
  if (!result.ok) throw Error(JSON.stringify(result.error));
  fixture.bridge.finish(writer.thread);
  await tick();
  await inbox();
  await show(2);
  await wait(part("2.1.2") + " [data-part-resolve]");
  await wait(part("2.1.3") + " [data-part-result=question]");
  check("One writer reply appears once for both results", (await page.locator("[data-topic-message]").count()) === 2);
  await click(part("2.1.2") + " [data-part-resolve]");
  await wait(part("2.1.2") + " [data-part-confirm]");
  await shot("decision", "Resolve only the corners while the background question stays open");
  await click(part("2.1.2") + " [data-part-confirm]");
  await until(async () => (await parts()).find((p) => p.key === "2.1.2")?.state === "resolved", "Resolution did not persist");
  check(
    "Neither approval nor the other decision is implied",
    (await parts()).find((p) => p.key === "2.1.3").state === "open" && (await view()).items.every((i) => i.approval.state !== "approved"),
  );
  await page.emulateMedia({ colorScheme: "dark" });
  await wait(part("2.1.3"));
  await until(async () => !(await find(part("2.1.2")).isVisible()), "Resolved request should fold into history");
  await find('[data-entry-chain="2"]').first().waitFor({ state: "hidden" });
  check("The original item keeps the continuation and the draft stays in the topic", (await find(field).inputValue()) === draft);
  await layout("Dark appearance");
  await shot("partial", "The question stays open and the completed part moves to history");
  const started = fixture.bridge.started.length,
    sentTurns = fixture.bridge.sent.length;
  await find("[data-topic]")
    .getByText(/^Decision history/)
    .click();
  const previous = find(part("2.1.2"));
  await previous.getByText("Reopen", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await wait(part("2.1.2") + " [data-part-resolve]");
  check(
    "Reopen restores only the selected part and keeps the question and draft",
    (await parts()).filter((p) => p.state === "open").length === 2 && (await find(field).inputValue()) === draft,
  );
  // Replay the stale control as a separate action from another view after
  // the first decision landed. An identical transport retry has its own test.
  let stale;
  await page.route(
    "**/actions",
    async (route) => {
      const first = await route.fetch();
      const old = route.request().postDataJSON();
      const again = await route.fetch({ postData: { ...old, operation: crypto.randomUUID() } });
      stale = await again.json();
      await route.fulfill({ response: first });
    },
    { times: 1 },
  );
  await previous.getByText("Undo reopen", { exact: true }).click();
  await until(async () => (await parts()).find((p) => p.key === "2.1.2")?.state === "resolved", "Undo did not restore the decision");
  await until(() => stale, "The second action did not return");
  check("A second Undo from the old view is refused", !stale.ok && stale.error.code === "invalid_action");
  check("Changing a decision starts no new run", started === fixture.bridge.started.length && sentTurns === fixture.bridge.sent.length);
  await find("[data-topic]").getByText("Rename", { exact: true }).click();
  await page.getByLabel("Subject", { exact: true }).fill("Field contrast");
  await find("[data-topic]").getByText("Save", { exact: true }).click();
  await find(row(2)).getByText("Field contrast", { exact: true }).waitFor();
  const search = page.getByLabel("Search conversations");
  await search.fill("corners and darken");
  await find(row(1)).waitFor({ state: "hidden" });
  check("Search finds the original words under a new subject", await find(row(2)).isVisible());
  await search.clear();
  await wait(row(1));
  await page.setViewportSize({ width: 680, height: 880 });
  await layout("Narrow view");
  await show(1);
  await show(2);
  await shot("narrow", "Small windows retain the topic and a route back to the list");
  await page.evaluate(() => {
    document.documentElement.style.zoom = "1.5";
  });
  await layout("150% zoom");
  await page.evaluate(() => {
    document.documentElement.style.zoom = "";
  });
  await page.setViewportSize({ width: 1480, height: 970 });
  await close();
  await click('[data-item-row="fill"]');
  const link = '[data-linked-part="2.1.3"]';
  await click(link + " summary");
  await find(link).getByText("Writer details", { exact: true }).click();
  await wait('[data-assignment-detail="1"]');
  check("Writer details opens the assignment for this linked part", await find('[data-assignment-detail="1"]').isVisible());
  await close();
  if (!(await find(link).getByText("Open original").isVisible())) await click(link + " summary");
  await click(link + " [data-part-follow]");
  await page.getByLabel("Follow-up request").fill("A little lighter.");
  await find(link).getByText("Add to pending", { exact: true }).click();
  await until(async () => (await parts()).some((p) => p.seq === 3 && p.targets[0]?.item === "fill"), "Missing scoped follow-up");
  check(
    "A follow-up points at the current item and leaves the earlier decision intact",
    (await parts()).find((p) => p.key === "2.1.2").state === "resolved",
  );
  await wait('[data-linked-part="2.3.1"]');
  if (!(await find(link).getByText("Open original").isVisible())) await click(link + " summary");
  await find(link).getByText("Open original").click();
  await wait('[data-topic="2"] [data-topic-message="3"]');
  check("A link from another item returns to the real transcript", (await find('[data-topic-message="3"]').innerText()).includes("2.1.3"));
  await click("[data-all-comments]");
  await page.getByText("Conversations", { exact: true }).first().waitFor();
  await click("[data-copy-all]");
  const preview = await page.getByLabel("Copy preview").inputValue();
  check(
    "Copy all previews only saved words in the selected conversations",
    preview.includes(words) && preview.includes(later) && !preview.includes(draft),
  );
  const count = fixture.bridge.started.length;
  await page.goto("about:blank");
  // Change only this disposable server's startup policy.
  const switches = ["REVIEW_PAUSE_REQUESTS", "REVIEW_DISABLE_HEADINGS", "REVIEW_CLASSIC_ACTIVITY"];
  for (const name of switches) process.env[name] = "1";
  fixture = await fixture.restart();
  await tick();
  await open();
  await click("[data-activity-open]");
  await wait('[data-request-chain="2"] [data-part="2.1.3"]');
  check(
    "The fallback reads the same partial decision while dispatch and headings are off",
    !(await find('[data-request-list] [data-part="2.1.2"]').isVisible()) && (await view()).requestsPaused,
  );
  await page.goto("about:blank");
  for (const name of switches) delete process.env[name];
  fixture = await fixture.restart();
  await tick();
  await open();
  await inbox();
  await show(2);
  await wait(part("2.1.3"));
  check(
    "Reopening retains the split, outstanding question, pending reply and subject",
    (await find(row(2)).getByText("Field contrast").isVisible()) && (await parts()).filter((p) => p.state === "open").length === 2,
  );
  check("A restart starts no additional writer or reader", fixture.bridge.started.length === count);
  const before = (await view()).itemChains.length;
  await find("[data-topic-inbox]")
    .getByText(/^Questions/)
    .click();
  const question = '[data-writer-question="corners"]';
  await wait(question);
  check("An unanswered writer question has no placeholder topic", (await view()).itemChains.length === before);
  await find(question).press("Enter");
  await wait("[data-question-reply]:focus");
  await page.keyboard.press("Enter");
  const questionBox = '[data-comments-new]:has([data-comments-replying="writer"])';
  await wait(questionBox + " [data-chain-words]");
  await until(
    () => find(questionBox + " [data-chain-words]").evaluate((el) => el === document.activeElement),
    "Question did not receive keyboard focus",
  );
  await find(questionBox + " [data-chain-words]").fill("Keep menu corners square.");
  await click(questionBox + ' [data-comment-access="change"]');
  await click(questionBox + " [data-add-pending]");
  await until(async () => (await view()).itemChains.length > before, "The question stayed unanswered");
  const chains = (await view()).itemChains;
  const answers = chains.filter((c) => c.anchor.kind === "section" && c.anchor.quote === "Should the radius apply to menus?");
  check(
    "The first response belongs to one question and starts no provider",
    answers.length === 1 && answers[0].entries.length === 1 && chains.length === before + 1 && fixture.bridge.started.length === count,
  );
  await find(questionBox).waitFor({ state: "hidden" });
  await find('[data-item-row="corners"]').focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await wait('[data-comment-row="' + answers[0].n + '"]');
  check("Back returns to the answered question without a second prompt", !(await find(question).isVisible()));
  await shot("questions", "Questions keeps the writer prompt linked to its conversation");
  const customTheme = {
    id: "fixture",
    label: "Paper",
    appearance: "light",
    colors: { ...T3_CODE_LIGHT_THEME_COLORS, canvas: "#f6f2de", chrome: "#efe8ce" },
  };
  const prefs = fixture.server.service.setPrefs({ settings: { theme: "light", palette: "custom", customTheme } });
  check("A custom theme is selected only in the disposable home", prefs.ok);
  await page.goto("about:blank");
  fixture = await fixture.restart();
  await open();
  await inbox();
  await show(2);
  await layout("Custom appearance");
  await shot("custom", "The same discussion with a custom palette");
  // Remove the destination while its question is open. A later item using
  // the same ID has to be selected explicitly. The old evidence is readable.
  const service = fixture.server.service;
  const pull = await service.pull(id, []);
  if (!pull.ok) throw Error(pull.error.message);
  const removed = await service.remove(id, { thread: null, items: ["fill"], basis: pull.data.basis }, { thread: null });
  if (!removed.ok) throw Error(removed.error.message);
  await fixture.publish({ id, thread: null }, chapter, {
    ...items,
    forms: item("Form fields", "The input styles share a rule.", style(0, "white").trimEnd(), style(8, "ivory").trimEnd()),
    corners: {
      ...items.corners,
      summary: "The corner radius is eight pixels.",
      excerpts: [{ ...items.corners.excerpts[0], after: "  border-radius: 8px;" }],
    },
    fill: { ...items.fill, title: "Menu background", summary: "A new explanation for the replacement item." },
  });
  await page.goto("about:blank");
  fixture = await fixture.restart();
  await open();
  await inbox();
  await show(2);
  const unplaced = find(part("2.1.3"));
  await unplaced.getByText("No item linked").waitFor();
  await unplaced.getByText("fill · Revision 1").click();
  await unplaced.getByText("The background is ivory.", { exact: true }).waitFor();
  check(
    "Reusing an item ID keeps the old revision readable and the open request unplaced",
    !(await parts()).find((p) => p.key === "2.1.3").targets.length && (await parts()).find((p) => p.key === "2.1.2").state === "resolved",
  );
  await unplaced.getByText("Link items", { exact: true }).click();
  await unplaced.getByLabel("Menu background").check();
  await unplaced.getByLabel("Form fields").check();
  await unplaced.getByText("Save links", { exact: true }).click();
  await until(async () => (await parts()).find((p) => p.key === "2.1.3").targets.length === 2, "Links did not persist");
  await unplaced.getByText("Resolve", { exact: true }).click();
  await wait(part("2.1.3") + " [data-part-confirm]");
  check(
    "The confirmation shows the two chosen targets together",
    (await unplaced.innerText()).includes("Menu background") && (await unplaced.innerText()).includes("Form fields"),
  );
  await show(1);
  const draftPart = find(part("1.1.1"));
  await draftPart.getByText("Split", { exact: true }).click();
  await draftPart.getByLabel("Request phrases").fill("Keep the focus ring\nshow tooltips on disabled inputs only.");
  await draftPart.getByText("Split without sending", { exact: true }).click();
  await wait(part("1.1.3"));
  await find(part("1.1.3")).getByText("Merge", { exact: true }).click();
  await find(part("1.1.3")).getByText("Group all 2 parts of this message").click();
  await wait(part("1.1.4"));
  check(
    "Correcting a split keeps the pending words once without dispatch",
    (await page.locator("[data-topic-message]").count()) === 1 &&
      (await find("[data-topic]").innerText()).includes(later) &&
      fixture.bridge.started.length === count,
  );
  const checks = await fixture.server.service.verify(id);
  check(
    "Finish points to the open question and separate pending feedback",
    checks.ok && [1, 2, 3].every((chain) => checks.data.readiness.blockers.some((b) => b.chain === chain)),
  );
  await checkSharedToken();
  check("No renderer exceptions", !errors.length, errors);
};
try {
  await script();
} catch (error) {
  console.error(error, errors);
  await shot("failure", "Failure location");
  process.exitCode = 1;
} finally {
  report();
  await browser.close();
  await fixture.server.close();
  removeQuietly(temp);
}
