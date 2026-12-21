// After npm run build: node scripts/verify/migration.mjs [output-directory]
// Uses Playwright Chromium, Git and POSIX sh for the two offline provider executables.
import { capturePrivate } from "../lib/privateCapture.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { build } from "esbuild";
import { chromium } from "playwright";
import { commit, reads, removeQuietly, root, tempDir, uiClient, write } from "../lib/harness.mjs";
import { answer, author, groupedAuthor, purpose, revised, slug } from "./migration-fixture/author.mjs";
import { AZURE, BRANCH, FORM, GAP, GITHUB, LAYOUT, MISSED, OFFLINE, TEST, UNCERTAIN, dirty, prepare, providers } from "./migration-fixture/repo.mjs";

const output = process.argv[2];
if (output) mkdirSync(output, { recursive: true });
const temp = tempDir("review-migration-");
const home = join(temp, "review");
const report = {
  generation: "Scripted generation via an in-process AgentRuntime and the real review commit service. No live model.",
  providers: "Synthetic provider data from temporary gh and az executables. No live accounts or remote requests.",
  status: "running", checks: [], files: [], rendererErrors: 0, externalRequests: 0,
};
let stage = "Start the isolated fixture";
let browser, page, server, bridge, fixture, startServer;
const save = () => {
  if (output) writeFileSync(join(output, "migration.json"), JSON.stringify(report, null, 2) + "\n");
};
function check(name, observed, expected = true) {
  // Only record explicit counts, labels and booleans. Never dump requests, tokens, paths or error stacks.
  const passed = isDeepStrictEqual(observed, expected);
  report.checks.push({ name, observed, expected, passed });
  if (!passed) {
    stage = name;
    assert.fail(name);
  }
  console.log("OK", name);
}
function data(result) {
  if (!result.ok) {
    report.serviceError = result.error.code;
    report.issues = result.error.issues?.slice(0, 3).map(({ code, pointer }) => ({ code, pointer }));
    throw Error(result.error.code);
  }
  return result.data;
}

const find = (selector) => page.locator(selector);
const click = (selector) => find(selector).click();
const wait = (selector) => find(selector).waitFor();
const contains = (selector, text) => find(selector).filter({ hasText: text }).waitFor();
async function shot(name, label) {
  if (!output) return;
  const file = "migration-" + name + ".png";
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const masked = await capturePrivate(page, { path: join(output, file) }, { extra: ["https?://[^\\s]+"] });
  report.files.push({ file, masked, label, ...page.viewportSize(), theme: "light", reduced: true });
  save();
}

async function setup() {
  stage = "Check for the built renderer (run npm run build first)";
  assert.ok(existsSync(join(root, "dist/renderer/index.html")), "Run npm run build first");
  stage = "Bundle the server and synthetic bridge";
  // Bundle the server's library entry so we can supply a bridge without spawning any runtime.
  const outfile = join(temp, "server.mjs");
  await build({
    stdin: { contents: 'export { startServer } from "./src/server/index"; export { FakeRuntime } from "./test/fakeRuntime";', resolveDir: root },
    bundle: true, platform: "node", format: "esm", outfile,
    define: { "import.meta.url": JSON.stringify(import.meta.url) },
  });
  const bin = join(temp, "bin");
  mkdirSync(bin);
  const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  symlinkSync(git, join(bin, "git"));
  symlinkSync(process.execPath, join(bin, "node"));
  // Neither the host tool runner nor Git gets the caller's CLI configuration, credentials or repos.
  const developer = process.env.DEVELOPER_DIR;
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    ...(developer && { DEVELOPER_DIR: developer }),
    HOME: temp, PATH: bin, TMPDIR: temp, LANG: "en_US.UTF-8", REVIEW_HOME: home, REVIEW_RUNTIME: "private",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "file",
  });
  stage = "Create a temporary Git repository, linked checkout and synthetic providers";
  fixture = prepare(temp);
  providers(bin, fixture);
  const lib = await import(pathToFileURL(outfile).href);
  startServer = lib.startServer;
  bridge = new lib.FakeRuntime();
  bridge.linkAnswers = false;
  bridge.defaultAgent = () => ({ provider: "codex", model: "scripted-writer", effort: "low" });
  stage = "Launch Playwright Chromium";
  browser = await chromium.launch();
}

async function open() {
  server = await startServer({ home, bridge, trackerMs: 0, log: () => {} });
  page = await browser.newPage({ viewport: { width: 1540, height: 960 }, colorScheme: "light", reducedMotion: "reduce" });
  page.setDefaultTimeout(20_000);
  page.on("pageerror", () => { report.rendererErrors++; });
  const origin = new URL(server.url).origin;
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.externalRequests++;
    return route.abort();
  });
  await page.goto(server.url);
  return uiClient({ origin, uiToken: server.uiToken });
}

async function inspect(action, url, comparison = fixture) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/v1/ui/plans") && r.request().postDataJSON().url === url),
    action(),
  ]);
  const plan = data(await response.json());
  await wait('[data-inspection="ready"]');
  check("Preview uses the exact local base, merge base and tip", plan.base.sha === comparison.base && plan.mergeBase === comparison.base && plan.tip.sha === comparison.tip);
  return plan;
}

// Begin from a fresh New review dialog. No platform tokens are used: the process
// can run only Git and the synthetic gh/az fixtures created in setup().
async function startPR(provider, url, sequence) {
  stage = "Start " + provider + " from its comparison preview";
  await find("[data-new-review]").first().click();
  if((await find('[data-plan-source="pr"]').getAttribute("aria-pressed"))!=="true") await click('[data-plan-source="pr"]');
  await find("[data-repo-path]").fill(fixture.repo);
  const plan = await inspect(() => find("[data-plan-url]").fill(url), url);
  await contains("[data-plan-pr]", provider);
  await wait('[data-plan-ownership="peer"][aria-pressed=true]');
  const title = provider + " linked checkout";
  await find("[data-review-title-field]").fill(title);
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/v1/ui/plans/create")),
    click("[data-new-review-start]"),
  ]);
  const id = data(await response.json()).review;
  const sent = response.request().postDataJSON();
  check(provider + " starts its previewed comparison in peer mode",
    sent.input.url === url && sent.token === plan.token && sent.ownership === "peer");
  await reads(async () => bridge.started.length, sequence, stage);
  const { message, cwd, agent, thread, worktree } = bridge.started.at(-1);
  const review = data(await server.service.view(id));
  check(provider + " created the correct review and comparison",
    review.git.kind === "ok" && review.git.baseSha === fixture.base && review.git.tipSha === fixture.tip
    && review.git.mergeBase === plan.mergeBase && review.review.title === title && review.ownership === "peer");
  check(provider + " writer uses the selected checkout, approval mode and pull request", cwd === fixture.repo
    && worktree === null && agent.model === "scripted-writer" && agent.access === "ask"
    && message.includes(plan.source.url) && message.includes(fixture.base) && message.includes(fixture.tip)
    && message.includes("uncommitted work") && !dirty.test(message));
  check(provider + " writer is independent", new Set(bridge.started.map(s => s.thread)).size, sequence);
  const files = author(id, fixture, plan.chapters, message, false);
  const result = data(await server.service.commit(id, { thread, files, note: null, basis: data(await server.service.pull(id, [])).basis }, bridge.grant(thread)));
  bridge.finish(thread);
  await server.service.pollAsks();
  await server.service.idle();
  check(provider + " writer submitted the 304-file review", result.created.length, 304);
  await contains("[data-guide-purpose]", purpose);
  await contains('[data-section="progress"]', "0 of 304 files approved");
  check(provider + " shows the published guide and independent decisions", await find("[data-chapter-card]").count(), plan.chapters.length);
  await shot(provider === "GitHub" ? "github-start" : "azure-start", "Synthetic " + provider + " pull request after its independent writer submitted the migration review");
  await click("[data-title-home]");
}

async function previewPR(provider, url, state, checks) {
  stage = "Preview synthetic " + provider + " data";
  const plan = await inspect(() => find("[data-plan-url]").fill(url), url);
  await contains("[data-plan-pr]", provider);
  await contains("[data-plan-pr]", state);
  await page.getByText("PR checks and linked work", { exact: true }).click();
  await contains("[data-plan-preview] details[open]", checks);
  await contains("[data-plan-preview] details[open]", "Linked work ·");
  await contains("[data-pr-verdicts]", provider === "GitHub" ? "earlier revision" : "revision unknown");
  await find("[data-pr-verdicts]").scrollIntoViewIfNeeded();
  check(provider + " preview shows the synthetic state, linked work and check availability",
    { state: plan.source.state, linkedWork: plan.source.linkedWork.length, checks: plan.source.checks?.length ?? null },
    { state, linkedWork: 1, checks: provider === "GitHub" ? 1 : null });
  await shot(provider === "GitHub" ? "github" : "azure", "Synthetic " + provider + " preview with local revisions");
  await click("[data-plan-claims] summary");
  await contains("[data-plan-claims]", "PR author");
  await contains("[data-claim-location]", OFFLINE + "#2");
  await contains("[data-plan-claims]", "Allow offline edits.");
  check(provider + " identifies the earlier migration commit among PR claims",
    (await find('[data-claim-commit="' + fixture.migration + '"]').innerText()).includes(fixture.migration.slice(0, 12)));
  const claim = plan.claims.find(c => c.at?.path === OFFLINE);
  check(provider + " keeps precise context for comments and earlier reviews", {
    author: claim?.byAuthor, thread: claim?.thread, line: claim?.at?.line, current: plan.source.verdicts?.[0].current,
  }, { author: true, thread: "open", line: 2, current: provider === "GitHub" ? false : null });
  await find("[data-claim-location]").scrollIntoViewIfNeeded();
  await shot(provider === "GitHub" ? "github-context" : "azure-context", provider + " · source, status and original line of the author's explanation");
}

async function planDialog(skip) {
  stage = "Inspect the linked worktree in the private New review dialog";
  await find("[data-new-review]").first().click();
  const plan = await inspect(() => find("[data-repo-path]").fill(fixture.repo));
  await click("[data-plan-repeats] > summary");
  await click("[data-repeat-example] > summary");
  const repeated = await find("[data-repeat-example] ul").locator("li").allTextContents();
  check("The repeated edit list includes each matching screen and excludes the three exceptions",
    [repeated.length, new Set(repeated).size, [MISSED, OFFLINE, UNCERTAIN].filter(f => repeated.includes(f))], [297, 297, []]);
  await shot("repeats", "Matching edits in the plan, with each individual file available");
  await click("[data-plan-repeats] > summary");
  check("The selected linked checkout holds the migration branch", plan.project.path === fixture.repo && plan.project.root !== fixture.repo
    && plan.tipCheckout.path === fixture.repo && plan.checkout.holdsTip && await find("[data-tip]").innerText() === BRANCH && await find("[data-base]").innerText() === "main");
  await contains("[data-checkout]", "Selected worktree");
  await contains("[data-plan-excluded]", "1 staged · 1 unstaged · 1 untracked");
  await contains("[data-plan-excluded]", FORM);
  const work = plan.checkout.uncommitted;
  check("The preview counts excluded staged, unstaged and untracked files", [work.staged, work.unstaged, work.untracked], [1, 1, 1]);
  check("The preview flags the shared file without disclosing disk-only content or untracked names",
    isDeepStrictEqual(work.overlapping, [FORM]) && !dirty.test(JSON.stringify(plan)));
  check("All 304 changed files appear in the preview", await find("[data-plan-files] li").count(), 304);
  check("The shared form has 298 callers", plan.shared.find((s) => s.path === FORM)?.consumers.length, 298);
  check("The first chapter groups shared files and their test", plan.chapters[0].files.join() === [TEST, FORM, LAYOUT].join());
  if (skip) {
    await shot("comparison", "Linked worktree, branch comparison and excluded dirty work");
    await click("[data-plan-writer]");
    await wait("[data-model-search]");
    check("Planning, source provider and model choices in creation", await find("[data-plan-edit]").isEnabled()
      && await find('[data-plan-source="pr"]').isVisible() && await find("[data-plan-model]").getAttribute("data-plan-model") === "scripted-writer"
      && await find('[data-plan-effort="low"]').isVisible()
      && await find('[data-plan-provider="codex"]').getAttribute("aria-pressed") === "true"
      && await find('[data-plan-provider="claudeAgent"]').isEnabled());
    await shot("model", "Both providers, model, effort and access in the private planning dialog");
    await page.keyboard.press("Escape");
    await find("[data-model-picker]").waitFor({ state: "hidden" });
    stage = "Change the comparison through the branch picker";
    await click("[data-base]");
    await page.getByRole("option", { name: BRANCH, exact: true }).click();
    await contains("[data-new-review-dialog]", "Choose two different revisions");
    check("An invalid branch pair clears the preview and disables Start",
      !await find("[data-plan-preview]").count() && await find("[data-new-review-start]").isDisabled());
    await click("[data-base]");
    await inspect(() => page.getByRole("option", { name: "main", exact: true }).click());
    await click('[data-plan-source="pr"]');
    await previewPR("GitHub", GITHUB + "/pull/12", "open", "Synthetic unit check · passed");
    await previewPR("Azure DevOps", AZURE + "/pullrequest/34", "draft", "Checks unavailable");
    await inspect(() => click('[data-plan-source="local"]'));
    check("Previews alone start no writer", bridge.started.length, 0);
  }
  stage = "Edit the optional chapter outline";
  await find("[data-review-title-field]").fill(skip ? "Fleet settings without a plan" : "Fleet settings · scripted migration");
  await click("[data-plan-edit]");
  await contains("[data-plan-question]", MISSED);
  check("The planner asks about Reports and leaves the explained Workshop deviation alone",
    plan.questions.some((q) => q.paths.includes(MISSED)) && !plan.questions.some((q) => q.paths.includes(OFFLINE)));
  await find("[data-plan-answer]").fill(skip ? "Discard this draft" : answer);
  await page.getByLabel("Chapter 1 title").fill(skip ? "Discard this draft" : revised);
  if (!skip) {
    await shot("plan", "Revised chapter title and an answer about the missed screen");
    await click("[data-plan-next]");
    await contains("[data-plan-question]", GAP);
    await click("[data-plan-next]");
    await find("[data-plan-question]").waitFor({ state: "hidden" });
  }
  return plan;
}

async function generate(skip) {
  const plan = await planDialog(skip);
  const mode = skip ? "skip" : "revise";
  stage = "Start a writer from the " + mode + " choice";
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/v1/ui/plans/create")),
    click(skip ? "[data-plan-skip]" : "[data-new-review-start]"),
  ]);
  const id = data(await response.json()).review;
  const { choice } = response.request().postDataJSON();
  check("Dialog submits the " + mode + " choice", choice.kind === mode);
  stage = "Wait for one private writer to receive the plan";
  await reads(async () => bridge.started.length, skip ? 1 : 2, stage);
  const { message, cwd, thread, agent } = bridge.started.at(-1);
  check("The writer receives the linked checkout and both committed revisions", cwd === fixture.repo && agent.model === "scripted-writer"
    && message.includes(fixture.base) && message.includes(fixture.tip) && message.includes("uncommitted work") && !dirty.test(message));
  if (skip) check("Skip discards draft answers and titles", message.includes("skipped planning") && !message.includes("Discard this draft"));
  else check("Revision delivers the new title and answer while leaving billing open", message.includes("1. " + revised) && message.includes("Answer: " + answer)
    && message.slice(message.indexOf("Left open by the evidence"), message.indexOf("Other people's words")).includes(GAP));
  stage = "Commit scripted evidence for the " + mode + " review";
  const files = author(id, fixture, skip ? plan.chapters : choice.chapters, message, !skip);
  const result = data(await server.service.commit(id, { thread, files, note: null, basis: data(await server.service.pull(id, [])).basis }, bridge.grant(thread)));
  bridge.finish(thread);
  // The fixture disables timed polling. Observe the exact run end before reusing the checkout.
  await server.service.pollAsks();
  await server.service.idle();
  check("Scripted " + mode + " generation commits one item per included file", result.created.length, skip ? 304 : 303);
  check("The service accepts the evidence without validation warnings", result.warnings.length, 0);
  const context = data(await server.service.context(id, { thread, item: null }));
  check(skip ? "The skipped plan still covers every file" : "The revised fixture deliberately leaves only billing uncovered",
    isDeepStrictEqual(context.uncovered, skip ? [] : [GAP]));
  stage = "Wait for the committed guide in the renderer";
  await contains("[data-guide-purpose]", purpose);
  return id;
}

try {
  save();
  await setup();
  const ui = await open();
  await generate(true);
  await click("[data-title-home]");
  const id = await generate(false);
  await readReview(ui, id);
  await click("[data-title-home]");
  await startPR("GitHub", GITHUB + "/pull/12", 3);
  await startPR("Azure DevOps", AZURE + "/pullrequest/34", 4);
  check("The original refs, staged, unstaged and untracked work survive", fixture.unchanged());
  check("Two local and two pull request writers started", bridge.started.length, 4);
  await finishMigration();
  check("The clean comparison never disturbed the other checkout", fixture.unchanged());
  check("Renderer errors and external requests", [report.rendererErrors, report.externalRequests], [0, 0]);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  // Retain the failing test location and UI hook without echoing a Playwright URL or a service payload.
  const location = error.stack?.match(/(?:migration|author|repo)\.mjs:\d+:\d+/)?.[0];
  const hook = error.message?.match(/\bdata-[a-z-]+\b/)?.[0];
  report.failure = { stage, kind: error.name, location, hook };
  console.error("Migration failed", report.failure);
  if (report.serviceError) console.error(report.serviceError, report.issues ?? []);
  if (report.checks.at(-1)?.passed === false) console.error(report.checks.at(-1));
  process.exitCode = 1;
  if (page && !page.isClosed()) await shot("failure", stage).catch(() => {});
} finally {
  save();
  await browser?.close();
  await server?.close();
  removeQuietly(temp);
}

async function readReview(ui, id) {
  stage = "Match scripted evidence to the live Git comparison";
  const review = await ui.view(id);
  check("All authored items refer to the current revisions", review.items.filter((item) => item.freshness === "current").length, 303);
  check("The service maps each edit in 303 files and leaves only billing unmapped", review.files.length === 304
    && review.files.every((f) => f.path === GAP ? f.coverage?.unmapped && !f.items.length : f.items.length === 1 && f.coverage?.unmapped === false && !f.coverage.gaps.length));
  await contains('[data-chapter-card="1"]', revised);
  await contains('[data-section="progress"]', "0 of 303 approved");
  await shot("overview", "Scripted guide, shared context and the revised chapter order");

  stage = "Follow a specific caution and use the overview index at migration scale";
  check("Each caution links to its own explanation", (await find("[data-attention-item]").evaluateAll(
    buttons => buttons.map(b => b.dataset.attentionItem))).sort(), [OFFLINE, MISSED, UNCERTAIN].map(slug).sort());
  await click('[data-attention-item="' + slug(MISSED) + '"]');
  await item(MISSED);
  await contains("[data-why-source=reviewer]", "reviewer says");
  await shot("answer", "The missed screen cites the answer supplied during planning.");
  await page.keyboard.press("Alt+ArrowLeft");
  await click("[data-review-index] > button");
  await wait('[data-reference-search="index-item"]');
  check("Every item is in the overview index", await find("[data-index-item]").count(), 303);
  await find('[data-reference-search="index-item"]').fill("TelematicsScreen00");
  check("Search by file narrows 303 items to the relevant screen", await find("[data-index-item]").count(), 1);
  await find("[data-review-index]").getByText("Files", { exact: true }).click();
  check("All 304 files are available, including the one without an item", await find("[data-index-file]").count(), 304);
  await find('[data-reference-search="index-file"]').fill(GAP);
  check("Overview file search can locate a coverage gap directly", await find("[data-index-file]").count(), 1);
  await shot("find", "The billing file is searchable even without an item.");
  await click("[data-review-index] > button");

  stage = "Find the unmapped change in the evidence gaps filter";
  const paneAppearance = name => find(`[data-pane-toggle="${name}"][aria-pressed="true"]`).evaluate(button => {
    const style = getComputedStyle(button);
    return {
      color: style.color,
      opacity: style.opacity,
      borderless: style.borderColor === "rgba(0, 0, 0, 0)" && style.boxShadow === "none",
    };
  });
  const reviewOnly = await paneAppearance("review");
  check("An active pane toggle has no border or shadow", reviewOnly.borderless);
  await click("[data-show-uncovered]");
  await click(`[data-tree-file="${GAP}"]`);
  await contains("[data-file-items]", "No item covers this file");
  await contains("[data-full-file]", "No linked item");
  check("Review and Diff keep the single-pane active appearance when open together",
    await Promise.all([paneAppearance("review"), paneAppearance("diff")]), [reviewOnly, reviewOnly]);
  check("The evidence gaps filter isolates the tax change", await find("[data-tree-file]").count(), 1);
  await shot("gap", "The evidence filter and code viewer show the uncovered billing change");
  await click("[data-viewer-close]");
  await click('[data-sidebar-tab="items"]');

  stage = "Read the shared chapter and make independent decisions";
  await click(`[data-guide-start="${slug(TEST)}"]`);
  await item(TEST);
  await wait('[data-current=true][data-progress-state=read]');
  check("The item navigator and pane toggles share a single compact footer below the panes",
    await find("[data-panel-footer]").evaluate(footer => {
      const box = footer.getBoundingClientRect();
      const panes = document.querySelector("[data-zones]");
      const controls = footer.querySelectorAll("[data-pane-toggle], [data-item-navigator], [data-item-navigator] button");
      return box.height <= 28 && box.top >= panes.getBoundingClientRect().bottom && innerHeight - box.bottom <= 8 &&
        !panes.querySelector("[data-review-page] > [data-pane-heading]") &&
        controls.length === 6 && Array.from(controls).every(control => {
          const rect = control.getBoundingClientRect();
          return rect.width > 0 && rect.top >= box.top && rect.bottom <= box.bottom;
        });
    }));
  const navigator = find("[data-panel-footer] [data-item-navigator]");
  const previousItem = navigator.getByRole("button", { name: "Go to previous item" });
  const nextItem = navigator.getByRole("button", { name: "Go to next item" });
  check("The navigator starts at the first item", [await navigator.innerText(), await previousItem.isDisabled()], ["Item 1 of 303", true]);
  await nextItem.click();
  await item(FORM);
  check("The navigator follows the reading order", await navigator.innerText(), "Item 2 of 303");
  await previousItem.click();
  await item(TEST);
  check("The item action bar is centred below the document and inset from the review edges",
    await find('[data-verdict-column] [data-slot="action-bar"]').evaluate(el => {
      const pane = el.closest("[data-review-page]").getBoundingClientRect();
      const scroll = el.closest("[data-review-page]").querySelector("[data-page-scroll]").getBoundingClientRect();
      const bar = el.getBoundingClientRect();
      return bar.top > scroll.bottom && bar.bottom < pane.bottom && bar.width < pane.width &&
        Math.abs(bar.left - pane.left - (pane.right - bar.right)) <= 1 &&
        ["[data-previous]", "[data-item-note]", "[data-approve]", "[data-next]"].every(selector => {
          const box = el.querySelector(selector).getBoundingClientRect();
          return box.width > 0 && box.left >= bar.left && box.right <= bar.right && box.top >= bar.top && box.bottom <= bar.bottom;
        });
    }));
  check("Approve and Next use matching standard buttons with the item scope alongside",
    await find("[data-verdict-controls]").evaluate(el => {
      const approve = el.querySelector("[data-approve]");
      const next = el.querySelector("[data-next]");
      const scope = el.querySelector("[data-approval-scope]");
      const a = approve.getBoundingClientRect();
      const b = next.getBoundingClientRect();
      const approveStyle = getComputedStyle(approve);
      const nextStyle = getComputedStyle(next);
      return a.height === 28 && b.height === a.height && b.width === a.width && a.top === b.top &&
        approveStyle.fontWeight === nextStyle.fontWeight &&
        approveStyle.borderWidth === nextStyle.borderWidth && approveStyle.borderColor === nextStyle.borderColor &&
        nextStyle.borderColor !== nextStyle.backgroundColor &&
        scope.clientWidth > 0 && !approve.contains(scope) && approve.getAttribute("aria-describedby") === scope.id;
    }));
  if (await find("[data-suite-evidence]").isVisible()) throw new Error("Test coverage should begin collapsed");
  await click("[data-reading-coverage] summary");
  await contains("[data-suite-evidence]", "Suite results unknown");
  await click("[data-evidence-tests]");
  await wait('[data-verify-page="tests"]');
  check("Evidence links to suite status without claiming an unrun test passed", await find('[data-verify-page="tests"]').isVisible());
  await shot("suite", "The test example has no command configured and no result");
  await page.keyboard.press("Escape");
  await find("[data-verify]").waitFor({ state: "hidden" });
  check("Opening an item leaves it unapproved", (await ui.view(id)).tally.approved, 0);
  await click("[data-approve]");
  await wait("[data-approved]");
  await click("[data-next]");
  await item(FORM);
  await wait('[data-current=true][data-progress-state=read]');
  await click("[data-next]");
  await item(LAYOUT);
  await click('[aria-label="Park for later"]');
  await wait('[data-current=true][data-progress-state=held]');
  check("The guide distinguishes approval, reading and parking", await find("[data-progress-state]").evaluateAll((steps) =>
    steps.slice(0, 3).map((step) => step.dataset.progressState)), ["done", "read", "held"]);
  const swatches = await find("[data-progress-state]").evaluateAll(steps => steps.slice(0, 3).map(step => {
    const b = step.getBoundingClientRect();
    const css = getComputedStyle(step);
    return { width: b.width, height: b.height, color: css.backgroundColor, shadow: css.boxShadow };
  }));
  check("Approval, reading and parking marks have distinct visible fills at migration scale", swatches.every(s => s.width >= 2 && s.height >= 3 && s.shadow === "none") &&
    new Set(swatches.map(s => s.color)).size === 3);
  stage = "Open a checkpoint at the chapter boundary";
  await click("[data-next]");
  await contains("[data-review-status]", "Reading checkpoint");
  check("The checkpoint is part of the reading pane", await find("[data-page-scroll] [data-chapter-checkpoint]").count(), 1);
  check("The checkpoint keeps the review unobscured", await find("[role=dialog] [data-chapter-checkpoint]").count(), 0);
  await contains("[data-review-status]", "1 of 3 approved · 0 unread · 1 parked");
  check("Checkpoint shows one approval, zero unread and one parked before Alerts",
    (await find("[data-review-status]").innerText()).includes("Alerts"));
  await shot("checkpoint", "One approved, one read and one parked before the Alerts chapter");
  await page.keyboard.press("a");
  check("The checkpoint cannot approve the last item", (await ui.view(id)).tally.approved, 1);
  await click(`[data-checkpoint-item="${slug(TEST)}"]`);
  await item(TEST);
  await click("[data-chapter-layout]");
  await click('[data-chapter-mode="flow"]');
  await wait(`[data-verdict-item="${slug(TEST)}"]`);
  await wait(`[data-item-page="${slug(LAYOUT)}"] h1`);
  check("Continuous reading has one decision bar for three items", await find("[data-verdict-bar]").count(), 1);
  await find(`[data-chapter-item="${slug(FORM)}"]`).evaluate(el => el.scrollIntoView({ block: "start" }));
  await wait(`[data-verdict-item="${slug(FORM)}"]`);
  await wait("[data-approve]");
  check("Scrolling moves the decision target without approving anything", (await ui.view(id)).tally.approved, 1);
  await shot("continuous", "Continuous reading follows the visible item and names the target of approval.");
  const ownDraft = "Unsaved words for the shared form";
  await find(`[data-chapter-item="${slug(FORM)}"] [data-chain-words]`).fill(ownDraft);
  await click("[data-chapter-layout]");
  await click('[data-chapter-mode="single"]');
  await wait('[data-chapter-layout="single"]');
  check("One-at-a-time reading keeps the current item's comment draft", await find("[data-chain-words]").inputValue(), ownDraft);
  await click("[data-chapter-layout]");
  await click('[data-chapter-mode="flow"]');
  await wait(`[data-verdict-item="${slug(FORM)}"]`);
  await click("[data-next]");
  await wait(`[data-verdict-item="${slug(LAYOUT)}"]`);
  check("Next never moves a comment to the neighbouring item",
    await find('[data-chapter-active="true"] [data-chain-words]').inputValue(), "");
  await find(`[data-chapter-item="${slug(FORM)}"] [data-chain-words]`).fill("");
  await wait(`[data-verdict-item="${slug(FORM)}"]`);
  await click("[data-next]");
  await wait(`[data-verdict-item="${slug(LAYOUT)}"]`);
  await click("[data-next]");
  await wait("[data-chapter-checkpoint]");
  await page.getByRole("button", { name: "Begin chapter" }).click();
  const first = "src/screens/alerts/AlertsScreen00.tsx";
  const second = "src/screens/alerts/AlertsScreen01.tsx";
  await item(first);
  check("The next chapter keeps its own layout", await find("[data-chapter-layout]").getAttribute("data-chapter-layout"), "single");
  const storedLayout = async () => {
    const navigation = await ui.call("GET", "/v1/ui/reviews/" + id + "/navigation");
    return Object.values(navigation.chapterLayouts ?? {}).includes("flow");
  };
  await reads(storedLayout, true, "Saving the chapter layout");
  check("The first chapter layout was saved with the review", await storedLayout());

  stage = "Open shared context from a simple screen and follow its source reference";
  await page.locator("[data-guide-pinned]").click({ modifiers: ["Shift"] });
  await click('[data-explainer-open="shared-form"]');
  await contains("[data-explainer-dialog]", "298 screens");
  check("The explainer links every other caller and neither exception", await find("[data-explainer-item]").count() === 297
    && !await find(`[data-explainer-item="${slug(MISSED)}"],[data-explainer-item="${slug(OFFLINE)}"]`).count());
  const sharedSearch = find('[data-reference-search="explainer-item"]');
  await sharedSearch.fill("TelematicsScreen00");
  check("Shared-context search shows the caller requested", await find("[data-explainer-item]").count(), 1);
  await sharedSearch.press("ArrowDown");
  check("The keyboard enters the filtered caller list", await find("[data-explainer-item]:focus").getAttribute("data-explainer-item"), slug(UNCERTAIN));
  await shot("shared-context", "Shared explanation with keyboard focus on a specific caller.");
  await sharedSearch.fill("");
  await find('[data-reference-list=explainer-item] [data-reference-group]').selectOption({ index: 1 });
  const groupSize = await find("[data-explainer-item]").count();
  check("Filtering by chapter narrows the list", groupSize > 0 && groupSize < 297);
  await find("[data-explainer-dialog] [data-reference-clear]").click();
  check("Clearing filters restores all related screens", await find("[data-explainer-item]").count(), 297);
  await click(`[data-explainer-file="${FORM}"]`);
  await contains(`[data-viewer-body][aria-label="${FORM}"] [data-full-file]`, "export const useSettingsForm");
  await wait('[data-sidebar-state="expanded"]');
  check("With the guide open, Notifications, Settings and Updates appear once in order",
    await find("[data-settings-open]").count() === 1 &&
    await find("[data-update-button]").count() === 1 &&
    await find("[data-global-actions] [data-notifications] + [data-settings-open] + [data-update-button]").isVisible());
  check("The guide stays open on committed source without the dirty replacement", await find('[data-guide-pinned=true]').isVisible()
    && !dirty.test(await find("[data-full-file]").innerText()));
  await shot("shared-source", "Shared form source at the reviewed revision beside the pinned chapter guide");
  await click("[data-viewer-close]");

  stage = "Inspect why the offline exception differs from the uncertain change";
  for (const file of [OFFLINE, UNCERTAIN]) {
    const entry = review.items.find((i) => i.id === slug(file));
    await click(`[data-chapter-label="${entry.chapter}"]`);
    await click(`[data-item-row="${entry.id}"]`);
    await item(file);
    await contains("[data-item-why]", file === OFFLINE ? "migration commit" : "I infer");
    check("Rationale source is explicit for " + (file === OFFLINE ? "Workshop" : "Telematics"),
      await find('[data-section="why"]').getAttribute("data-why-source"), file === OFFLINE ? "commit" : "inference");
    if (file === UNCERTAIN) await contains("[data-question]", "Should tracking keep unsaved edits");
    if (file === OFFLINE) {
      await click("[data-reason-commit] summary");
      const reason = await find("[data-reason-commit]").innerText();
      check("The original Git message for the offline exception opens beside the rationale",
        reason.includes(fixture.migration) && reason.includes("WorkshopScreen03 stays on the old store until its offline drafts are moved."));
      await shot("reason", "Workshop’s rationale with the cited message from the migration commit");
      await click("[data-reason-commit] summary");
      const sample = find("[data-unified-sample]");
      await sample.waitFor();
      const lines = await sample.innerText();
      check("One caller surrounds the two clearly labelled versions", lines.split("function WorkshopScreen03()").length === 2 &&
        lines.includes("formStore") && await sample.locator('[data-label="Before"]').count() === 1 &&
        await sample.locator('[data-label="After"]').count() === 1);
      await click('[data-excerpt-location="6"]');
      await wait('[data-full-file] [data-new="6"][aria-current="location"]');
      check("The citation opens the changed return line, not the context above it",
        (await find('[data-new="6"][aria-current="location"]').innerText()).includes(".trim()"));
      await shot("citation", "The cited change in the full source, including the existing form store");
      check("Imports, plain source and history are labelled icon buttons", await find("[data-file-tools] button").evaluateAll(buttons =>
        buttons.length === 3 && buttons.every(button => button.getAttribute("aria-label") &&
          !button.innerText.trim() && button.querySelector("svg")?.getBoundingClientRect().width > 0)));
      await click("[data-viewer-imports]");
      await wait('[data-follow-import="formStore"]');
      await click('[data-follow-import="formStore"]');
      await contains('[data-viewer-body][aria-label="src/legacy/formStore.ts"] [data-source-line="1"][aria-current="location"]', "export const formStore");
      check("An unchanged implementation opens read-only and keeps Workshop on screen",
        await find('[data-item-page="' + entry.id + '"]').count() === 1 && !await find("[data-edit-source]").count());
      await shot("legacy-import", "Workshop still imports the original form store, unchanged in the diff.");
      await find("[data-viewer-body]").press("Alt+ArrowLeft");
      await contains('[data-viewer-body][aria-label="' + OFFLINE + '"] [data-full-file]', ".trim()");
      await click("[data-viewer-close]");
    }
    const { content } = await ui.item(id, entry.id);
    check(file === OFFLINE ? "Workshop records the stated reason" : "Telematics leaves intent open", content.open.length, file === OFFLINE ? 0 : 1);
    await shot(file === OFFLINE ? "intentional" : "uncertain", file === OFFLINE ? "Commit attribution for the offline deviation" : "Uncertain tab behaviour with an open question");
  }
  stage = "Return through two item jumps with Back";
  await page.keyboard.press("Alt+ArrowLeft");
  await item(OFFLINE);
  await page.keyboard.press("Alt+ArrowLeft");
  await item(first);

  stage = "Follow the item’s file reference and pin it across navigation";
  await click(`[data-diff-open="${first}"]`);
  await find('[data-full-file] [data-row="add"]').first().waitFor();
  const source = await find("[data-full-file]").innerText();
  check("The screen reference opens both sides and both annotated edits", source.includes("formStore") && source.includes("useSettingsForm")
    && await find("[data-block-purpose]").count() === 2);
  await click("[data-viewer-pin]");
  stage = "Follow an imported symbol from a pinned caller with the keyboard";
  const positions = () => page.evaluate(() => ["[data-page-scroll]", "[data-viewer-body]"].map(s => {
    const el = document.querySelector(s);
    return [el.scrollTop, el.scrollLeft];
  }));
  await find("[data-viewer-body]").focus();
  const initial = await positions();
  await page.keyboard.press("Control+Shift+o");
  await wait("[data-import-filter]:focus");
  await wait('[data-follow-import="useSettingsForm"]');
  check("Both imported symbols link to their committed definitions", await find("[data-follow-import]").count(), 2);
  await find("[data-import-filter]").fill("settings");
  await page.keyboard.press("ArrowDown");
  await wait('[data-follow-import="useSettingsForm"]:focus');
  await shot("symbol", "Choose a definition from the pinned Alerts screen without leaving its review item.");
  await page.keyboard.press("Enter");
  await wait('[data-viewer-body][aria-label="' + FORM + '"] [data-new="1"][aria-current="location"]');
  check("Import lookup reads the committed hook and keeps the original item",
    !dirty.test(await find("[data-full-file]").innerText()) && await find('[data-item-page="' + slug(first) + '"]').count() === 1);
  await shot("symbol-source", "The exact definition of useSettingsForm at the reviewed commit, with the original reader beside it.");
  await find("[data-viewer-body]").press("Alt+ArrowLeft");
  await pinned(first);
  await reads(positions, initial, "The reader and the original source return to both saved positions");
  check("Back in code preserves both reading positions and the pin", await positions(), initial);
  stage = "Keep the caller pinned while continuing the chapter";
  await click("[data-next]");
  await item(second);
  await pinned(first);
  check("Next keeps the first screen pinned beside the second", await find('[data-item-row][aria-current=true]').getAttribute("data-item-row") === slug(second));
  await wait('[data-current=true][data-progress-state=read]');
  await shot("pinned-file", "The first screen stays pinned while reading a second implementation");

  stage = "Flush navigation, then restart the server and renderer on the same SQLite home";
  await reads(async () => {
    const saved = await ui.call("GET", `/v1/ui/reviews/${id}/navigation`);
    return saved.page?.item === slug(second) && saved.tabs?.open[0]?.pinned && saved.guide?.pinned;
  }, true, stage);
  await page.close();
  await server.close();
  const restored = await open();
  await click(`[data-review-card="${id}"] [data-card-open]`);
  await item(second);
  await pinned(first);
  await wait('[data-progress-state=held]');
  const marks = await restored.call("GET", `/v1/ui/reviews/${id}/workspace`);
  const marked = (kind, file) => marks.some((mark) => mark.kind === kind && mark.value && mark.item === slug(file));
  const after = await restored.view(id);
  check("Reopening restores both pins, the active chapter and separate reading decisions",
    marked("read", FORM) && marked("park", LAYOUT) && !marked("park", FORM) && after.tally.approved === 1
    && after.items.find((item) => item.id === slug(TEST)).approval.state === "approved");
  await shot("restored", "Restored chapter, pinned source and decisions after reopening SQLite");
  stage = "Use restored Back history";
  // The pinned source has its own history. Return focus to the review first.
  await find("[data-page-scroll]").focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await item(first);
  await pinned(first);
  await page.waitForFunction(() => {
    const row = document.querySelector("[data-item-row][aria-current=true]");
    if (!row) return false;
    const b = row.getBoundingClientRect();
    return [b.top + 2, b.bottom - 2].every(y => row.contains(document.elementFromPoint(b.left + b.width / 2, y)));
  }, null, { timeout: 5000 });
  check("The current row clears the sticky chapter heading on Back", true);
  check("Restored Back history returns to the first caller with its source", await find('[data-current=true][data-progress-state=read]').isVisible());
}

async function item(file) {
  await wait(`[data-item-page="${slug(file)}"] h1`);
  await wait(`[data-item-row="${slug(file)}"][aria-current=true]`);
}
async function pinned(file) {
  await wait('[data-guide-pinned=true]');
  await wait('[data-viewer-pin][aria-pressed=true]');
  await find(`[data-viewer-body][aria-label="${file}"] [data-full-file] [data-row]`).first().waitFor();
}

// Keep the original dirty migration, both PR fixtures, and their gap tests intact.
// This comparison can run the actual Node test and finish without discarding edits.
async function finishMigration() {
  stage = "Plan the clean 304-file checkout for an end-to-end decision";
  const clean = prepare(join(temp, "complete"), { clean: true });
  const ui = uiClient({ origin: new URL(server.url).origin, uiToken: server.uiToken });
  await find("[data-new-review]").first().click();
  if (await find('[data-plan-source="local"]').getAttribute("aria-pressed") !== "true") await click('[data-plan-source="local"]');
  const plan = await inspect(() => find("[data-repo-path]").fill(clean.repo), undefined, clean);
  check("The second migration checkout is clean and its comparable set is unchanged", [plan.checkout.uncommitted.clean, plan.sameEdits[0].files.length], [true, 297]);
  await find("[data-review-title-field]").fill("Fleet settings · Review by behaviour");
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/v1/ui/plans/create")),
    click("[data-new-review-start]"),
  ]);
  const id = data(await response.json()).review;
  await reads(async () => bridge.started.length, 5, "the independent migration writer");
  const { message, cwd, thread } = bridge.started.at(-1);
  check("The independent writer gets the clean checkout and a per-file evidence requirement",
    cwd === clean.repo && message.includes("every file's own edit") && message.includes(clean.tip));
  const { files, groups, order } = groupedAuthor(id, clean, plan, message);
  const result = data(await server.service.commit(id, { thread, files, note: null, basis: data(await server.service.pull(id, [])).basis }, bridge.grant(thread)));
  bridge.finish(thread);
  await server.service.pollAsks();
  await server.service.idle();
  const ready = await ui.view(id);
  check("Ten repeated behaviours keep 297 files and seven exceptions or shared decisions separate",
    [groups.length, new Set(groups.flatMap(g => g.paths)).size, order.length, result.created.length, result.warnings.length], [10, 297, 17, 17, 0]);
  check("Every file has exact evidence and no decisions yet", ready.files.length === 304 && ready.files.every(f =>
    !f.coverage.unmapped && !f.coverage.gaps.length && f.coverage.matches?.length === 1 && !f.coverage.approved));
  const comparisons = [OFFLINE, MISSED, UNCERTAIN, GAP];
  check("Workshop, Reports, Telematics and billing each have an independent decision", comparisons.every(path =>
    ready.files.find(file => file.path === path)?.items.join() === slug(path)));
  await contains('[data-section="progress"]', "0 of 304 files approved");
  await shot("grouped", "A clean 304-file migration, with a shared behaviour for the repeated edit in each chapter");
  await click('[data-guide-start="' + order[0] + '"]');
  const walked = [];
  const times = [];
  const confirmations = [];
  for (const [index, key] of order.entries()) {
    stage = "Review behaviour " + (index + 1) + " of " + order.length;
    await wait('[data-item-page="' + key + '"] h1');
    const group = groups.find(g => g.id === key);
    if (group) {
      await wait("[data-matching-examples]");
      const count = group.paths.length;
      await contains("[data-item-coverage]", (count * 2) + " changes across " + count + " files");
      await click("[data-expand-evidence]");
      await wait('[data-expand-evidence][aria-expanded="true"]');
      const rendered = await find("[data-file-row]").evaluateAll(rows => rows.map(row => ({
        path: row.dataset.file,
        lines: Array.from(row.querySelectorAll("[data-excerpt]"), x => x.textContent),
        file: row.querySelector("[data-diff-open]")?.dataset.diffOpen,
      })));
      const proves = row => {
        const name = row.path.split("/").at(-1).split(".")[0];
        return row.file === row.path && row.lines.length === 2 && row.lines.every(line => line.includes("formStore") && line.includes("useSettingsForm"))
          && row.lines[1].includes(name);
      };
      assert.equal(rendered.length, count);
      assert.ok(rendered.every(proves));
      walked.push(...rendered.map(row => row.path));
      if (group === groups[0]) {
        await shot("matching", "All implementations can be inspected together. Each one links to its own source and contributes two verified changes.");
        const last = group.paths.at(-1);
        await click('[data-diff-open="' + last + '"]');
        await contains("[data-full-file]", last.split("/").at(-1).split(".")[0]);
        await shot("last-file", "The final implementation in the group opens at its actual path in the code pane");
        await click("[data-viewer-close]");

        await click("[data-open-diffs]");
        await click('[data-tab-picker="' + count + '"]');
        await find("[data-open-files] [role=option]").filter({ hasText: group.paths[1].split("/").at(-1) }).click();
        await wait('[data-viewer-body][aria-label="' + group.paths[1] + '"] [data-full-file]');
        await find('[data-viewer-tab][aria-selected=true]').press("Delete");
        await wait('[data-tab-picker="' + (count - 1) + '"]');
        await wait('[data-viewer-body][aria-label="' + group.paths[2] + '"] [data-full-file]');
        check("Closing a picked tab keeps focus and the diff on the same neighbouring file",
          await find('[data-viewer-tab][aria-selected=true]:focus').getAttribute("aria-label"), group.paths[2]);
        await click("[data-viewer-close]");
      }
    }
    const current = ready.items.find(row => row.id === key);
    const next = order[index + 1];
    await find("[data-page-scroll]").focus();
    const started = performance.now();
    await page.keyboard.press("a");
    if (current.reviewCheck) {
      await wait("[data-decision-check]");
      confirmations.push(key);
      await click("[data-confirm-approval]");
    }
    if (next) await wait('[data-item-page="' + next + '"] h1');
    else await contains('[data-section="progress"]', "304 of 304 files approved");
    times.push(Math.round(performance.now() - started));
    if (group === groups[0]) {
      const after = await ui.view(id);
      check("One decision covers each file in the first matching set without deciding any exception",
        after.files.filter(f => group.paths.includes(f.path)).every(f => f.coverage.approved && f.coverage.covered === 2)
        && after.files.filter(f => comparisons.includes(f.path)).every(f => !f.coverage.approved));
      await shot("approved-group", "The keyboard receipt identifies the credited changes while reading continues");
    }
  }
  report.keyboardDecisionMs = times;
  check("All 297 repeated implementations rendered both hunks and their own source targets",
    walked.length === 297 && isDeepStrictEqual([...walked].sort(), [...plan.sameEdits[0].files].sort()));
  check("The three unresolved questions required explicit confirmation", confirmations.sort(), [MISSED, UNCERTAIN, GAP].map(slug).sort());
  const final = await ui.view(id);
  check("All 17 behaviours and all 304 files have decisions on the tip", final.items.length === 17 && final.git.tipSha === clean.tip &&
    final.items.every(i => i.approval.state === "approved") && final.files.every(f => f.coverage.approved));
  stage = "Check the suite blocker and run the committed test before Finish";
  await click("[data-verification]");
  await click('[data-verify-tab="finish"]');
  await wait('[data-blocker="tests_not_run"]');
  check("The previous approval action stays out of Finish", await find("[data-verify] [data-toast-action]").count(), 0);
  await shot("last-check", "The only outstanding decision is running the required test on this checkout");
  await click('[data-verify-tab="tests"]');
  await click("[data-run-tests]");
  await wait('[data-test-state="Passed"]');
  const state = await ui.call("POST", "/v1/ui/reviews/" + id + "/verify", { kind: "check" });
  const suite = state.verification.tests[0].run;
  check("The required Node test passed at the exact migration tip", suite.revision.head === clean.tip && suite.outcome === "passed");
  await shot("tested", "The real label test passed on the review commit");
  await click('[data-verify-tab="finish"]');
  await contains("[data-completion=ready] h3", "Ready to finish");
  await wait("[data-finish-review]:enabled");
  await wait("[data-pr-body]");
  check("A local PR draft is available before Finish", !!(await find("[data-pr-body]").inputValue()).trim());
  await shot("ready", "All behaviours, files and tests accounted for on the migration comparison");
  await click("[data-finish-review]");
  await contains("[data-completion=finished] h3", "Review finished locally");
  const last = final.items.find(i => i.id === order.at(-1));
  assert.ok(last?.decisionToken);
  await assert.rejects(ui.act(id, { kind: "unapprove", item: last.id, expected: last.decisionToken, restore: true }),
    /invalid_action: The quick undo is no longer available/);
  check("Finish expires the prior shortcut, including in a second window",
    !await find("[data-toast-action]").count() && (await ui.call("POST", "/v1/ui/reviews/" + id + "/verify", { kind: "check" })).completedAt !== null);
  check("Completing the review leaves the clean checkout intact and starts no extra writer", clean.unchanged() && bridge.started.length === 5);
  await wait("[data-completion=finished] [data-copy-draft]:enabled");
  await contains("[data-completion=finished] h3", "Review finished locally");
  await shot("finished", "Migration review complete locally, with no publication or push");
  await revisitGroup(ui, clean, id, groups[0]);
}

async function revisitGroup(ui, clean, id, group) {
  stage = "Revisit a completed item after two commits and an intermediate file approval";
  const post = (path, body) => ui.call("POST", "/v1/ui/reviews/" + id + path, body);
  const refresh = async () => {
    await server.service.tick();
    return ui.act(id, { kind: "check" });
  };
  await page.keyboard.press("Escape");
  await find("[data-verify]").waitFor({ state: "hidden" });
  const [first, second] = [...group.paths].sort();
  const name = path => path.split("/").at(-1).split(".")[0];
  const changeLabel = (path, label) => {
    const original = readFileSync(join(clean.repo, path), "utf8");
    const next = original.replace(/useSettingsForm\("[^"]+"\)/, 'useSettingsForm("' + label + '")');
    assert.notEqual(next, original);
    write(clean.repo, path, next);
  };
  changeLabel(first, "First draft");
  const middle = commit(clean.repo, "Try a new label on the first screen");
  const file = (await refresh()).files.find(f => f.path === first);
  await post("/workspace", { kind: "file", path: first, value: "all", previous: file.coverage.selection, fingerprint: file.fingerprint });
  check("A separate decision covers the first version of the first screen",
    (await ui.view(id)).files.find(f => f.path === first).coverage.approved);
  changeLabel(first, "Fleet summary");
  changeLabel(second, "Fleet details");
  const head = commit(clean.repo, "Use separate titles for the two fleet screens");
  const changed = await refresh();
  const stale = await ui.item(id, group.id);
  const changes = stale.sinceApproval;
  check("The item still compares with its own original approval", [stale.approval.state, changes?.since, changes?.head,
    changes?.files.map(f => f.path)], ["stale", clean.tip, head, [first, second]]);
  const untouched = changed.files.filter(f => group.paths.includes(f.path) && f.path !== first && f.path !== second);
  check("Other screens in the same group retain their decisions", untouched.length === group.paths.length - 2 && untouched.every(f => f.coverage.approved));
  const verification = await post("/verify", { kind: "check" });
  check("New commits retire the earlier completion and test result",
    verification.completedAt === null && !verification.readiness.ready &&
    verification.readiness.blockers.some(b => b.code === "tests_stale"));
  await contains('[data-section="progress"]', "1 changed since approval");
  await click("[data-continue]");
  await wait('[data-item-page="' + group.id + '"] h1');
  check("Continue goes straight to the one stale item", await find('[data-item-page="' + group.id + '"] h1').isVisible());
  await contains("[data-since-approval]", "2 files changed");
  await contains("[data-compare-item]", "Compare 2 changed files");
  const before = await find("[data-page-scroll]").evaluate(el => el.scrollTop);
  await shot("returned-group", "The comparison stays accessible when returning to an example below the original warning");
  await click("[data-compare-item]");
  await wait("[data-revisit-files]");
  await page.keyboard.press("Escape");
  await find("[data-history]").waitFor({ state: "hidden" });
  check("Checking the change from the sticky item bar keeps the original reading position",
    Math.abs(before - await find("[data-page-scroll]").evaluate(el => el.scrollTop)) < 3);
  await find('[data-banner="stale"]').evaluate(el => el.scrollIntoView({ block: "center" }));
  await shot("reopened-group", "Two edited screens need review inside the previously approved group");
  await click('[data-banner="stale"] [data-file-history]');
  await wait("[data-history-body]");
  const revisions = async () => Promise.all(["from", "to", "head"].map(attr =>
    find("[data-history-" + attr + "]").getAttribute("data-history-" + attr)));
  const labels = () => find("[data-history-body]").innerText();
  check("The comparison spans both commits", await revisions(), [clean.tip, head, head]);
  check("The first file compares the original title with the final one", (await labels()).includes(name(first)) &&
    (await labels()).includes("Fleet summary") && !(await labels()).includes("First draft"));
  await contains("[data-revisit-files]", "File 1 of 2");
  await shot("since-item", "Item comparison across two commits despite a more recent approval of this file");
  await click('[data-history-commit="' + middle + '"]');
  await contains("[data-history-body]", "First draft");
  check("The intermediate decision is available separately", await revisions(), [clean.tip, middle, head]);
  await click("[data-history-total]");
  await contains("[data-history-body]", "Fleet summary");
  await click("[data-history-next]");
  await contains("[data-history-body]", "Fleet details");
  await contains("[data-revisit-files]", "File 2 of 2");
  check("Stepping to the second screen retains the same approval and head", await revisions(), [clean.tip, head, head]);
  await shot("since-second", "The second affected screen, ready to return to the decision");
  await click("[data-history-previous]");
  await contains("[data-history-body]", "Fleet summary");
  await click("[data-history-next]");
  await wait("[data-history-decision]");
  await click("[data-history-decision]");
  await wait("[data-decision-check]");
  await contains("[data-decision-check]", head.slice(0, 8));
  await page.keyboard.press("Escape");
  await find("[data-decision-check]").waitFor({ state: "hidden" });
  const after = await ui.view(id);
  check("Browsing and leaving the decision open changed no item, file or block approval",
    after.items.find(i => i.id === group.id).approval.state === "stale" && isDeepStrictEqual(
      after.files.map(f => f.coverage.selection), changed.files.map(f => f.coverage.selection)));
}
