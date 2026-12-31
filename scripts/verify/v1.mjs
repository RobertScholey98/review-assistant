/** Simulate upgrading a machine with v1 installed. No live provider or personal profile. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { cliPath, commit, git, initRepo, removeQuietly, root as checkout, tempDir, write } from "../lib/harness.mjs";
import { IDLE_MS } from "../lib/launch.mjs";
import { privateFixture } from "../lib/privateFixture.mjs";

const dir = tempDir("upgrade-v1-");
const browser = await chromium.launch();
let app;
try {
  // Exercise the built entry points separately from the injected bridge below.
  for (const mode of ["external", "fixture"]) {
    const profile = join(dir, mode);
    mkdirSync(profile);
    // Both must refuse. If the CLI started a host instead, the host would outlive this script, so it gets a short idle time.
    for (const args of [[cliPath, "list", "--json"], [join(checkout, "dist/server/host.js")]]) {
      const result = spawnSync(process.execPath, args, {
        encoding: "utf8", timeout: 10_000,
        env: { ...process.env, REVIEW_APP: "headless", REVIEW_HOME: profile, REVIEW_RUNTIME: mode, REVIEW_FAKE_T3_STATE: join(profile, "state"), REVIEW_HOST_IDLE_MS: String(IDLE_MS) },
      });
      assert.ifError(result.error);
      assert.ok(result.status > 0);
      assert.match(result.stdout + result.stderr, /Unset REVIEW_RUNTIME/);
      assert.deepEqual(readdirSync(profile), []);
    }
  }
  delete process.env.REVIEW_HOME;
  Object.assign(process.env, { HOME: dir, APPDATA: dir, XDG_CONFIG_HOME: dir });
  const root = process.platform === "darwin" ? join(dir, "Library", "Application Support") : dir;
  const home = join(root, "review-assistant-v2");
  const old = join(root, "review-assistant");
  mkdirSync(old, { recursive: true });
  const path = initRepo(join(dir, "reports"));
  write(path, "interval.ts", "export const interval = 90;\n");
  commit(path, "Initial interval");
  git(path, "checkout", "-qb", "feature");
  write(path, "interval.ts", "export const interval = 60;\n");
  commit(path, "Send reports every minute");

  const source = join(old, "review.db");
  const db = new DatabaseSync(source);
  db.exec(`PRAGMA user_version = 14;
    CREATE TABLE project(id TEXT PRIMARY KEY, name TEXT, repo_path TEXT);
    CREATE TABLE review(id TEXT PRIMARY KEY, project_id TEXT, title TEXT, base TEXT, tip TEXT, created_at TEXT, settled_at TEXT);
    CREATE TABLE item_revision(content_json TEXT);
    CREATE TABLE thread(thread_id TEXT);
    CREATE TABLE chain_entry(text TEXT);
    CREATE TABLE verdict(rev TEXT);
    INSERT INTO chain_entry VALUES ('private-v1-draft');
    INSERT INTO verdict VALUES ('old-approval');
    INSERT INTO thread VALUES ('old-author');
    INSERT INTO review VALUES ('r_retire', 'p', 'Retire this', 'main', 'old', '2025-01-01', NULL),
      ('r_repeat', 'p', 'Timing', 'main', 'missing', '2025-01-02', NULL),
      ('r_closed', 'p', 'Settled in v1', 'main', 'feature', '2025-01-03', '2025-01-04');`);
  db.prepare("INSERT INTO project VALUES ('p', 'Reports', ?)").run(path);
  db.close();
  const original = readFileSync(source);
  app = await privateFixture(home);
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  const row = id => page.locator(`[data-v1-review="r_${id}"]`);
  const start = page.locator("[data-new-review-start]");
  await page.goto(app.server.url);
  await row("retire").getByText("Settle", { exact: true }).click();
  await row("retire").waitFor({ state: "hidden" });
  await page.goto("about:blank");
  app = await app.restart();
  await page.goto(app.server.url);
  await row("repeat").waitFor();
  assert.equal(await row("retire").count(), 0);
  await page.locator("[data-home-settled]").click();
  await row("retire").getByText("Regenerate").waitFor();
  await row("closed").getByText("Regenerate").waitFor();
  assert.deepEqual(await app.ui.reviews(), []);
  await row("repeat").getByText("Regenerate").click();
  await page.waitForFunction(() => document.querySelector("[data-tip]")?.value === "missing");
  assert.ok(await start.isDisabled());
  await page.locator("[data-tip]").fill("feature");
  const confirm = page.locator("[data-v1-confirm]");
  await confirm.waitFor();
  assert.ok(await start.isDisabled());
  assert.equal(app.bridge.started.length, 0);
  await confirm.click();
  await page.locator("[data-tip]").fill(git(path, "rev-parse", "HEAD"));
  await confirm.waitFor();
  assert.equal(await confirm.getAttribute("aria-checked"), "false");
  assert.ok(await start.isDisabled());
  await confirm.click();
  const create = "/v1/ui/plans/create";
  const sent = page.waitForRequest(req => req.url().endsWith(create));
  await start.click();
  const request = (await sent).postDataJSON();
  assert.equal(request.regeneratedFrom, "r_repeat");
  assert.equal(request.ownership, "peer");
  assert.equal(request.agent.access, "ask");
  const { review: id } = await app.ui.call("POST", create, request);
  assert.notEqual(id, "r_repeat");
  await app.server.service.idle();
  assert.equal(app.bridge.started.length, 1);
  const writer = app.bridge.started[0];
  assert.match(writer.message, /The user asked for this review in revdoc/);
  assert.doesNotMatch(JSON.stringify(writer), /old-author|private-v1-draft|old-approval/);
  assert.equal((await app.ui.view(id)).items.length, 0);
  await app.publish({ id, thread: writer.thread }, [{ n: 1, title: "Reporting", blurb: "Timing settings." }], {
    interval: { chapter: 1, title: "Report every minute", summary: "Reduce the wait from 90 seconds to 60.",
      files: ["interval.ts"], excerpts: [{ file: "interval.ts", before: "export const interval = 90;", after: "export const interval = 60;", caption: "Use a one-minute interval." }] },
  });
  await page.locator("[data-chapter-label]").first().waitFor();
  await page.goto("about:blank");
  app = await app.restart();
  assert.deepEqual(await app.ui.call("POST", create, request), { review: id });
  await assert.rejects(app.ui.call("POST", create, { ...request, regeneratedFrom: "r_absent" }), /unavailable/);
  await assert.rejects(app.ui.call("POST", create, { ...request, ownership: "mine" }), /private feedback/);
  assert.equal(app.bridge.started.length, 1);
  const reviews = await app.ui.reviews();
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].tally.none, 1);
  assert.equal(reviews[0].tally.approved, 0);
  assert.equal((await app.ui.view(id)).git.tipSha, git(path, "rev-parse", "HEAD"));
  await page.goto(app.server.url);
  await page.locator(`[data-review-card="${id}"]`).waitFor();
  assert.equal(await row("repeat").count(), 0);
  await app.ui.act(id, { kind: "settle", settled: true });
  await app.ui.call("DELETE", `/v1/ui/reviews/${id}`);
  const retired = (await app.ui.call("GET", "/v1/ui/home")).legacy.reviews;
  assert.ok(retired.find(review => review.id === "r_repeat")?.settledAt);
  assert.deepEqual(readdirSync(old), ["review.db"]);
  assert.deepEqual(readFileSync(source), original);
  console.log("V1 upgrade passed. Settlement persisted, one fresh review was written and the original stayed intact.");
} finally {
  await browser.close();
  await app?.server.close();
  removeQuietly(dir);
}
