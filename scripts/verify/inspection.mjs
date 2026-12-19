/** Offline regression for the built editor, dependency decisions and history. Optional output folder for screenshots. */
import { capturePrivate } from "../lib/privateCapture.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { initFakeT3 } from "../../test/fake-t3/control.mjs";
import { cliJson, commit, git, initRepo, readJson, removeQuietly, runEnv, startHeadless, tempDir, uiClient, write } from "../lib/harness.mjs";

const output = process.argv[2];
if (output) mkdirSync(output, { recursive: true });
const temp = tempDir("inspection-");
const home = join(temp, "review");
const state = join(temp, "bridge.json");
mkdirSync(home);
initFakeT3(state);
const env = runEnv(home, state, { REVIEW_RUNTIME: "external" });
const server = await startHeadless(env);
const browser = await chromium.launch();
const page = await browser.newPage({ colorScheme: "light", viewport: { width: 1480, height: 920 }, reducedMotion: "reduce" });
page.setDefaultTimeout(10000);
const files = [];
const checks = [];
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const check = (name, observed, expected) => {
  checks.push({ name, observed, expected });
  assert.deepEqual(observed, expected, name);
  console.log("OK", name);
};
const find = (s) => page.locator(s).first();
const wait = (s) => find(s).waitFor({ state: "visible" });
const click = (s) => find(s).click();
const shot = async (name, label) => {
  if (!output) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const file = "inspect-" + name + ".png";
  const masked = await capturePrivate(page, { path: join(output, file) });
  files.push({ file, masked, label, ...page.viewportSize(), theme: "light", reduced: true });
};

function prepare() {
  const repo = initRepo(join(temp, "fleet"));
  const path = "src/validation.ts";
  const line = (n) => "export const maximumInterval = " + n + ";";
  const body = (n) => [
    line(n), "", "export function validateInterval(value: number) {",
    "  return value > 0 && value <= maximumInterval;", "}", "",
  ].join("\n");
  write(repo, path, body(900));
  write(repo, "src/shared.ts", 'export { validateInterval } from "./validation";\n');
  write(repo, "tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "@fleet/*": ["./src/*"] } } }));
  write(repo, "package.json", JSON.stringify({ private: true, scripts: { test: "node verify.cjs" } }));
  write(repo, "verify.cjs", "require('assert').match(require('fs').readFileSync('src/validation.ts', 'utf8'), /maximumInterval = [0-9]+;/);\n");
  commit(repo, "Define the validation interval");
  git(repo, "checkout", "-qb", "fleet");
  write(repo, path, body(300));
  const consumers = ["telematics", "diagnostics", "trips"];
  const fields = (slug) => "src/" + slug + ".ts";
  const contents = (slug) => 'import React from "react";\nimport { validateInterval } from "@fleet/shared";\nexport const save' + slug + ' = (n: number) => validateInterval(n);\n';
  for (const slug of consumers) write(repo, fields(slug), contents(slug));
  const original = commit(repo, "Validate intervals across vehicle forms");
  const cli = (...args) => {
    const { result } = cliJson(env, args, { cwd: repo });
    if (!result.ok) throw Error(JSON.stringify(result.error));
    return result.data;
  };
  const thread = "56666202-8888-4011-9101-333333333333";
  const id = cli("new", "--title", "Shared interval validation", "--base", "main", "--tip", "fleet", "--project", repo, "--thread", thread).review.id;
  const copy = join(temp, "guide");
  cli("pull", id, "--out", copy);
  const manifest = readJson(join(copy, "review.json"));
  const chapters = [{ n: 1, title: "Polling intervals", blurb: "Follow the new limit into the three vehicle forms." }];
  write(copy, "review.json", JSON.stringify({ ...manifest, chapters, items: ["polling", ...consumers] }));
  function add(slug, title, summary, file, before, after) {
    write(copy, "items/" + slug + "/item.json", JSON.stringify({ chapter: 1, visible: false, title, summary, files: [file],
      excerpts: [{ file, before, after, caption: summary }] }));
  }
  add("polling", "Limit polling to five minutes", "Reject intervals longer than 300 seconds when validating a vehicle form.", path, line(900), line(300));
  for (const slug of consumers) add(slug, "Check the " + slug + " interval", "The " + slug + " form uses the shared interval check before saving.", fields(slug), null, contents(slug).trim());
  cli("commit", id, "--from", copy, "--thread", thread, "--note", "Describe the limit and its consumers");
  return { repo, id, path, original, body, consumers };
}

const ui = uiClient(server);
try {
  const { repo, id, path, original, body, consumers } = prepare();
  const head = () => git(repo, "rev-parse", "HEAD");
  const read = () => readFileSync(join(repo, path), "utf8");
  const base = "/v1/ui/reviews/" + id;
  const history = (extra = {}) => ui.call("POST", base + "/history", { path, ...extra });
  for (const item of [...consumers, "polling"]) {
    const before = await ui.item(id, item);
    await ui.act(id, { kind: "approve", item, expected: before.decisionToken });
  }
  await page.goto(server.url);
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-chapter-label]");
  if (await find("[data-chapter-label]").getAttribute("aria-expanded") !== "true") await click("[data-chapter-label]");
  await click('[data-item-row="polling"]');
  await wait('[data-item-page="polling"] h1');
  await click('[data-excerpt-location="1"]');
  await wait("[data-approve-file][aria-pressed=true]");
  await wait('[data-diff-line][data-new="1"][aria-current="location"]');
  check("The comparison mode is above the file and file actions stay below the scroll area", await find("[data-viewer=diff]").evaluate(panel => {
    const bounds = selector => panel.querySelector(selector).getBoundingClientRect();
    const body = bounds("[data-viewer-body]");
    const footer = bounds("[data-file-footer]");
    return bounds("[data-viewer-layout]").bottom <= bounds("[data-viewer-title]").top &&
      body.bottom <= footer.top && Math.abs(panel.getBoundingClientRect().bottom - footer.bottom) <= 1 &&
      ["[data-edit-source]", "[data-approve-file]"].every(selector => {
        const button = bounds(selector);
        return button.height > 0 && button.top >= footer.top && button.bottom <= footer.bottom;
      });
  }), true);
  await click("[data-viewer-pin]");
  check("The cited line starts on the exact approval", [
    await find('[data-diff-line][data-new="1"]').textContent(), await page.locator("[data-citation-moved]").count(),
  ], ["export const maximumInterval = 300;", 0]);
  const subject = n => "Limit the tracking interval to " + n + " seconds";
  const stage = async (n) => {
    await click("[data-edit-source]");
    const input = find("[data-working-copy] textarea");
    await input.fill(body(n));
    await click("[data-preview-source]");
    await wait("[data-source-preview]");
    await find("[data-commit-subject]").fill(subject(n));
  };
  const save = async () => {
    const pending = page.waitForResponse((r) => r.url().endsWith("/source/commit"));
    await click("[data-commit-source]");
    return (await pending).json();
  };
  write(repo, "local.txt", "A file staged by someone else\n");
  git(repo, "add", "--", "local.txt");
  await stage(240);
  check("Preview leaves the checkout alone", [head(), read()], [original, body(300)]);
  await shot("01", "A local edit preview beside the original evidence");
  const saved = await save();
  assert.ok(saved.ok, JSON.stringify(saved));
  const first = saved.data.sha;
  check("The reviewer's subject identifies the local commit", git(repo, "log", "-1", "--format=%s"), subject(240));
  check("First edit commits just the displayed file", [head(), read(), git(repo, "diff", "--cached", "--name-only")], [first, body(240), "local.txt"]);
  git(repo, "restore", "--staged", "local.txt");
  rmSync(join(repo, "local.txt"));
  await wait("[data-changes-since]");
  await wait("[data-impact]");
  const moved = await find("[data-citation-moved]").innerText();
  check("The pin reports the original and current commits after the edit", [
    moved.includes(original.slice(0, 8)), moved.includes(first.slice(0, 8)), await find('[data-diff-line][data-new="1"]').textContent(),
  ], [true, true, "export const maximumInterval = 240;"]);
  await shot("02", "A changed approval highlights the three consumers");
  await click("[data-impact]");
  await wait("[data-impact-decisions]");
  check("One group identifies three importers", (await ui.view(id)).impacts.map((i) => i.groups.map((g) => g.items.length)), [[3]]);
  check("The impact follows the alias and re-export, with no unrelated React label",
    [(await find("[data-impact-decisions]").innerText()).includes("validateInterval"),
      (await find("[data-impact-decisions]").innerText()).includes("React"),
      (await find("[data-impact-via]").innerText()).includes("src/shared.ts")], [true, false, true]);
  await find("[data-impact-decisions]").getByText("Check the trips interval", { exact: true }).click();
  await shot("03", "Reopen only Trips and retain the other approvals");
  await click("[data-impact-apply]");
  await find("[data-impact-decisions]").waitFor({ state: "hidden" });
  const after = await ui.view(id);
  check("Selective reassessment leaves two other approvals intact", after.items.map((item) => item.approval.state), ["stale", "approved", "approved", "none"]);
  await stage(180);
  const next = await save();
  assert.ok(next.ok, JSON.stringify(next));
  const second = next.data.sha;
  await wait("[data-changes-since]");
  await click("[data-changes-since]");
  await wait("[data-history-body]");
  const total = await history();
  const visibleRevisions = async () => Promise.all(["mode", "from", "to", "head"].map(
    attr => find("[data-history-" + attr + "]").getAttribute("data-history-" + attr)
  ));
  check("Cumulative comparison starts at the approval", [total.from, total.to], [original, second]);
  check("The cumulative view names the displayed revisions", await visibleRevisions(), ["total", original, second, second]);
  check("Distinct subjects identify each fix in the history", await Promise.all([first, second].map(
    async (sha, i) => (await find('[data-history-commit="' + sha + '"]').innerText()).includes(subject(i === 0 ? 240 : 180))
  )), [true, true]);
  check("Historical view has no approval controls", await page.locator("[data-history] [data-approve-block], [data-history] [data-approve-file]").count(), 0);
  await shot("04", "Whole change since approval after two local edits");
  const choose = async (sha) => {
    await click('[data-history-commit="' + sha + '"]');
    await wait("[data-history-body]");
    await wait("[data-history-preview]");
  };
  await choose(first);
  const one = await history({ commit: first });
  check("Earlier fix compared independently", [one.from, one.to], [original, first]);
  check("The historical comparison retains the current head separately", await visibleRevisions(), ["commit", original, first, second]);
  await shot("05", "Inspect one of the two fixes in isolation");
  await click("[data-history-preview]");
  await wait("[data-revert-reason]");
  check("A later edit blocks a dependent revert", [head(), await page.locator("[data-history-revert]").count()], [second, 0]);
  await click("[data-history-subsequent] > summary");
  check("The blocked preview names the later subject and overlapping path", [
    await find("[data-history-mode]").getAttribute("data-history-mode"),
    (await find("[data-history-subsequent]").innerText()).includes(subject(180)),
    await find("[data-history-overlap]").getAttribute("data-history-overlap"),
  ], ["blocked", true, path]);
  await shot("06", "Reverting the first edit would also discard later work");
  await choose(second);
  await click("[data-history-preview]");
  await wait("[data-history-revert]");
  check("The applicable inverse is labelled as a preview", await find("[data-history-mode]").getAttribute("data-history-mode"), "preview");
  await shot("07", "Exact inverse of the newest change before local confirmation");
  await click("[data-history-revert]");
  await find("[data-history]").waitFor({ state: "hidden" });
  check("Undo creates a new commit without losing the prior edit", [git(repo, "rev-parse", "HEAD^"), read()], [second, body(240)]);
  await click("[data-file-history]");
  await wait("[data-history-body]");
  check("Revert is present on reopening file history", (await history()).commits[0].origin, "revert");
  await page.keyboard.press("Escape");
  await find("[data-history]").waitFor({ state: "hidden" });
  await wait("[data-edit-source]");
  await stage(120);
  const before = head();
  write(repo, path, body(360));
  const requested = page.waitForRequest((r) => r.url().endsWith("/source/commit"));
  const refusal = await save();
  const draft = (await requested).postDataJSON();
  check("Concurrent uncommitted work survives a refused editor save", [refusal.ok, head(), read()], [false, before, body(360)]);
  await wait("[data-working-copy] [role=alert]");
  await shot("08", "External edits are protected and my unsaved draft is retained");
  const competing = commit(repo, "A second writer raises the threshold to 360");
  await click("[data-compare-source]");
  await wait("[data-source-comparison]");
  const comparison = await find("[data-source-comparison]").textContent();
  check("A fresh comparison keeps both the current code and the draft", ["360", "120"].map((v) => comparison.includes(v)), [true, true]);
  check("Saving is disabled until the conflict is resolved", await page.locator("[data-commit-source]:enabled").count(), 0);
  await shot("09", "Compare the newer commit and the unsaved draft without overwriting either");
  // Even replaying the exact old save outside the disabled control must fail.
  await assert.rejects(() => ui.call("POST", base + "/source/commit", draft), /invalid_action/);
  check("A newer commit cannot be overwritten", [head(), read()], [competing, body(360)]);
  // A new desktop window gets a fresh UI bootstrap. Reloading the stripped URL has no credential.
  await page.goto("about:blank");
  await page.goto(server.url);
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-edit-source]");
  const resumed = await find("[data-citation-moved]").innerText();
  check("Restoring a pin never reuses the old citation against a later commit",
    [resumed.includes(original.slice(0, 8)), resumed.includes(competing.slice(0, 8))], [true, true]);
  check("The restored source offers the correct draft", (await find("[data-edit-source]").innerText()).trim(), "Resume draft");
  await click("[data-edit-source]");
  await wait("[data-working-copy] [role=alert]");
  check("The exact draft and current checkout survive reload", [await find("[data-working-copy] textarea").inputValue(), head(), read()], [body(120), competing, body(360)]);
  await shot("10", "The unsaved code is restored after reloading and remains separate from the newer commit");
  await click("[data-compare-source]");
  await click("[data-start-recovery]");
  await wait("[data-recover-draft]");
  check("A real overlap starts with no winner", await find("[data-preview-recovery]").isDisabled(), true);
  await click("[data-start-from-draft]");
  await find("[data-recovery-text]").fill("export const maximumInterval = 180;\n");
  await shot("11", "Both writers changed the same line. The reviewer chooses a third value.");
  await click("[data-preview-recovery]");
  await wait("[data-source-preview]");
  check("Reconciliation previews against the latest source without writing", [head(), read()], [competing, body(360)]);
  await click("[data-undo-recovery]");
  await wait("[data-source-comparison]");
  check("Undo restores the original draft", (await find("[data-source-comparison]").textContent()).includes("120"), true);
  await click("[data-start-recovery]");
  await click("[data-start-from-draft]");
  await find("[data-recovery-text]").fill("export const maximumInterval = 180;\n");
  await click("[data-preview-recovery]");
  const merged = await save();
  check("A fresh save preserves the competing commit and records the reviewer’s choice", [merged.ok, git(repo, "rev-parse", "HEAD^"), read()], [true, competing, body(180)]);
  const known = head();
  write(repo, "src/palette.ts", "export const blue = '#058';\n");
  const later = commit(repo, "Add the Fleet palette");
  await ui.act(id, { kind: "check" });
  await click("[data-file-history]");
  await wait("[data-history-body]");
  await choose(known);
  await click("[data-history-preview]");
  await wait("[data-revert-keeps]");
  await click("[data-revert-keeps] summary");
  check("Independent later work is identified before a whole-fix revert", [
    (await find("[data-revert-keeps]").innerText()).includes("Add the Fleet palette"), head(), read()], [true, later, body(180)]);
  await shot("12", "The palette is independent of the editor fix. The preview keeps its later commit.");
  await click("[data-history-revert]");
  await find("[data-history]").waitFor({ state: "hidden" });
  check("Reversing an earlier fix leaves the intervening commit and tree intact", [
    git(repo, "rev-parse", "HEAD^"), read(), git(repo, "show", "HEAD:src/palette.ts"),
    git(repo, "diff", "--name-only", later, "HEAD"), git(repo, "status", "--porcelain"),
  ], [later, body(360), "export const blue = '#058';", path, ""]);
  check("Renderer exceptions", errors, []);
} catch (error) {
  await shot("failure", "Inspection failure").catch(() => {});
  throw error;
} finally {
  if (output) writeFileSync(join(output, "inspection.json"), JSON.stringify({ checks, files, errors }, null, 2) + "\n");
  await browser.close();
  await server.stop();
  removeQuietly(temp);
}
