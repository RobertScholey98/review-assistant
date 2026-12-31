// Exercise the packaged Mac app and its own CLI. No installation, account or provider.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeApp, findHost, IDLE_MS, launchApp, stopAtExit, stopHost } from "../lib/launch.mjs";

const root = resolve(import.meta.dirname, "../..");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const command = (exe, args, env = process.env) =>
  execFileSync(exe, args, { cwd: root, env, timeout: 60000, encoding: "utf8" }).trim();
const commit = command("git", ["rev-parse", "HEAD"]);
const original = join(
  root,
  "release",
  "rc-2.1.0-" + commit.slice(0, 12),
  process.arch === "arm64" ? "mac-arm64" : "mac",
  "revdoc 2.1 RC.app",
  "Contents",
);
const home = realpathSync(mkdtempSync(join(tmpdir(), "revdoc-smoke-")));
const contents = join(home, "revdoc 2.1 RC.app", "Contents");
const packageRoot = join(contents, "Resources", "app");
const executablePath = join(contents, "MacOS", "revdoc");
const plist = (key) => command("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", join(contents, "Info.plist")]);
const parent = join(home, "Library", "Application Support");
const profiles = join(parent, "revdoc-rc-2.1.0");
const env = {
  HOME: home,
  REVIEW_HOME: join(home, "decoy"),
  TMPDIR: home,
  DEVELOPER_DIR: "/Library/Developer/CommandLineTools",
  LANG: "en_US.UTF-8",
  PATH: [home, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter),
  // Each profile's host outlives its app. One that a killed run leaves behind exits by itself after this long.
  REVIEW_HOST_IDLE_MS: String(IDLE_MS),
};
const lab = (...args) => JSON.parse(command(process.execPath, ["scripts/assessment-lab.mjs", ...args], env));
const jobs = (profile) => {
  const db = new DatabaseSync(join(profile, "review.db"), { readOnly: true });
  try {
    return db
      .prepare("SELECT role,state FROM reader_job ORDER BY id")
      .all()
      .map((r) => [r.role, r.state]);
  } finally {
    db.close();
  }
};
const opened = [];
// Every profile an app was started on, with what takes back the promise to stop its host on the way out.
const hosts = new Map();
const usageLog = join(home, "fixture.log");
const processes = new Set();
// `server` is the pid of the process that serves the profile: its host, or the app itself when it was built before the
// host split. The private runtime and the SDK sessions are that process's children.
async function checkRuntime(profile, server) {
  // The existing model picker requests provider discovery at launch. Waiting
  // for it avoids racing the runtime while checking for unexpected sessions.
  const file = join(profile, "runtime", "userdata", "server-runtime.json");
  for (let i = 0; i < 150 && !existsSync(file); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  const { pid, origin } = read(file);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(command("/bin/ps", ["-p", String(pid), "-o", "ppid="]), String(server));
  assert(!processes.has(pid));
  processes.add(pid);
}
async function checkAdvisory(page, app, server) {
  // Refuse to exercise the button unless this process uses our throwaway home.
  assert.equal(await app.evaluate(() => process.env.HOME), home);
  const bell = page.getByRole("button", { name: /^Activity, [0-9]+ unread$/ });
  await bell.click();
  const feed = page.locator("[data-notification-list]");
  await feed.waitFor();
  await feed.getByRole("tab", { name: "This review" }).click();
  await feed.getByRole("tab", { name: "All reviews" }).click();
  assert.equal(await feed.locator("button:not([data-notification-open], [role=tab]), textarea, input").count(), 0);
  assert.equal(await page.locator("[data-review-status]").count(), 0);
  await page.keyboard.press("Escape");
  await feed.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("button", { name: "Work", exact: true }).count(), 0);
  await page.locator("[data-activity-open]").click();
  console.log("Verified the Activity feed opens separately from writer details.");
  await page.locator('[data-progress-tab="advisory"]').click();
  await page.getByRole("button", { name: "Preview assessment" }).click();
  await page.locator("[data-advisory-preview]").waitFor();
  await page.getByText("Guide summaries", { exact: false }).first().click();
  await page.getByText("The input border becomes lighter.", { exact: true }).last().waitFor();
  assert(!existsSync(usageLog));
  await page.getByRole("button", { name: "Start assessment" }).click();
  try {
    await page.locator('[data-assessment-state="complete"]').waitFor();
    const results = page.locator("[data-advisory-results]");
    await results.getByText(/The corner radius changes to 8px/).waitFor();
    await results.getByText(/Unexplained in the summaries/).click();
    await results.getByText("Neither summary mentions the radius.").waitFor();
    await results.getByRole("button", { name: "Disagree" }).click();
    await results.getByRole("button", { name: "Disagreed · Undo" }).waitFor();
    await page.locator('[data-progress-tab="activity"]').click();
    await page.locator('[data-progress-tab="advisory"]').click();
    await page.getByRole("button", { name: "Disagreed · Undo" }).waitFor();
    assert.deepEqual(
      readFileSync(usageLog, "utf8").trim().split("\n"),
      ["inventory", "comparison", "editor"].flatMap((stage) => [
        "open " + server,
        "initialize",
        "get_settings",
        "mcp_status",
        "get_usage",
        stage,
      ]),
    );
    console.log(
      "Verified local-only preview, three isolated SDK sessions using a fake executable, cited gaps and private disagreement.",
    );
    const before = readFileSync(usageLog, "utf8");
    await page.getByRole("button", { name: "Opus 5.6 High", exact: true }).click();
    await page.getByRole("button", { name: "Preview assessment" }).click();
    await page
      .locator("[data-advisory-preview]")
      .getByText(/Opus 5.6 High will read/)
      .waitFor();
    assert.equal(readFileSync(usageLog, "utf8"), before);
    await page.getByRole("button", { name: "Start assessment" }).click();
    const failed = page.locator('[data-assessment-state="failed"]');
    await failed.getByText(/Paused at 65%/).waitFor();
    await failed.getByText(/0 of 3 starts/).waitFor();
    assert.deepEqual(readFileSync(usageLog, "utf8").slice(before.length).trim().split("\n"), [
      "open " + app.process().pid,
      "initialize",
      "get_settings",
      "mcp_status",
      "get_usage",
    ]);
    console.log("Verified Opus High quota refusal before releasing the first prompt.");
  } catch (error) {
    console.log(
      "Disposable advisory output",
      await page.locator("[data-advisory]").allTextContents(),
      existsSync(usageLog) && readFileSync(usageLog, "utf8"),
    );
    throw error;
  }
}
async function launch(fixture, expectJobs = []) {
  const profile = fixture ? join(profiles, "cases", fixture.caseId) : join(profiles, "profile");
  const local = fixture ? { ...env, REVDOC_RC_CASE: fixture.caseId } : env;
  if (!hosts.has(profile)) hosts.set(profile, stopAtExit(profile));
  const app = await launchApp(local, { packaged: executablePath, timeout: 30000 });
  opened.push(app);
  const page = await app.firstWindow({ timeout: 30000 });
  // The window's address is the host's, which the app has only once it has found a host or started one.
  await page.waitForURL(/^http:/, { timeout: 30000 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(15000);
  await page.locator(fixture ? '[data-review-card="' + fixture.review + '"]' : "[data-home-empty]").waitFor();
  const info = await app.evaluate(({ app }) => ({
    version: app.getVersion(),
    profile: app.getPath("userData"),
    session: app.getPath("sessionData"),
  }));
  assert.deepEqual(info, { version: "2.1.0", profile: join(profile, "electron"), session: join(profile, "electron") });
  // The server api.json names has to be this launch's, so it must answer /health under the pid in the file.
  const serving = await findHost(profile);
  assert.ok(serving, "the profile's server answers under the pid in api.json");
  const { api } = serving;
  assert.equal(api.version, "2.1.0");
  if (api.host) {
    // A host is a process of its own, which runs the build this app was packaged with.
    assert.notEqual(api.pid, app.process().pid);
    assert.equal(api.build, readFileSync(join(packageRoot, "dist", "build-id"), "utf8").trim());
    assert.equal(serving.health.build, api.build);
  } else {
    // An app built before the host split serves from its own process.
    assert.equal(api.pid, app.process().pid);
  }
  assert.equal(new URL(page.url()).port, String(api.port));
  if (fixture) {
    assert.equal(await page.locator("[data-review-card]").count(), 1);
    const reply = JSON.parse(
      command(process.execPath, [join(packageRoot, "bin", "review.mjs"), "list", "--project", fixture.repo, "--json"], local),
    );
    assert.deepEqual(
      reply.data.map((r) => r.id),
      [fixture.review],
    );
    await page.locator("[data-card-open]").first().click();
    await page.locator("#pane-review").waitFor();
    await page.locator("#pane-review").getByText("Input border contrast", { exact: true }).first().waitFor();
    if (fixture.mode === "blind") await checkAdvisory(page, app, api.pid);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(jobs(profile), expectJobs);
  await checkRuntime(profile, api.pid);
  assert.ok(!existsSync(env.REVIEW_HOME));
  assert.ok(!existsSync(join(parent, "review-assistant-v2")));
  console.log("Verified", fixture?.mode ?? "empty", "profile, renderer, private journal and isolated runtime.");
  return api.port;
}
try {
  // Outside the source tree Node cannot silently use missing dependencies
  // from the checkout. Do not launch until identity and marker checks pass.
  command("/usr/bin/ditto", [resolve(original, ".."), resolve(contents, "..")]);
  assert.equal(plist("CFBundleIdentifier"), "io.github.robertscholey98.review-assistant.rc210");
  assert.equal(plist("CFBundleShortVersionString"), "2.1.0");
  assert.equal(plist("CFBundleExecutable"), "revdoc");
  assert.ok(plist("NSMicrophoneUsageDescription"));
  assert.equal(read(join(packageRoot, "package.json")).candidateCommit, commit);
  assert.equal(readFileSync(join(packageRoot, "runtime/preview"), "utf8").trim(), "rc-2.1.0");
  assert.ok(existsSync(join(packageRoot, "runtime/dist/bin.mjs")));
  assert.ok(!existsSync(join(packageRoot, "scripts/assessment-lab.mjs")));
  command("/usr/bin/codesign", ["--verify", "--deep", "--strict", resolve(contents, "..")]);
  console.log("Verified bundled identity, version, revision, private runtime and signature.");

  const checkEnv = { ...env, PATH: process.env.PATH, npm_config_offline: "true", NPM_CONFIG_USERCONFIG: "/dev/null" };
  execFileSync("npm", ["ls", "--offline", "--omit=dev", "--all"], { cwd: packageRoot, env: checkEnv, stdio: "pipe" });
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {version} from "transcribe-cpp";
    if(!version().version) throw Error("Missing native speech library");
  `,
    ],
    { cwd: packageRoot, env },
  );
  const dist = join(packageRoot, "dist");
  for (const path of readdirSync(dist, { recursive: true })) {
    if (/\.[cm]?js$/.test(path))
      assert.doesNotMatch(
        readFileSync(join(dist, path), "utf8"),
        /observationStudy|Read changes independently|Compare independent findings|controls-v2/,
        path,
      );
  }
  console.log("Verified dependency tree, native speech library and absence of lab entry points outside checkout.");
  assert.ok(existsSync(join(dist, "server", "advisory.mjs")));
  assert.ok(!existsSync(join(packageRoot, "scripts/verify/advisory-fixture.mjs")));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(
    join(bin, "claude"),
    // The existing catalogue probes the local CLI. Refuse only the harmless
    // version lookup so it cannot hang on stdin or masquerade as an SDK run.
    '#!/bin/sh\nif [ "$#" -eq 1 ] && [ "$1" = "--version" ]; then exit 1; fi\nexec ' +
      quote(process.execPath) +
      " " +
      quote(join(root, "scripts/verify/advisory-fixture.mjs")) +
      ' "$@"\n',
    { mode: 0o700, flag: "wx" },
  );
  const guide = lab("create", "guide");
  const blind = lab("create", "blind");
  const plan = lab("plan", blind.caseId);
  const result = lab("run", blind.caseId, plan.consent);
  assert.equal(result.providerCalls, 0);
  assert.equal(result.state, "complete");
  const primary = await launch();
  assert.notEqual(await launch(guide), primary);
  await closeApp(opened.pop());
  assert.notEqual(
    await launch(blind, [
      ["inventory", "observe/applied"],
      ["comparison", "observe/applied"],
    ]),
    primary,
  );
  assert.deepEqual(lab("status", blind.caseId), result);
  assert.equal(lab("plan", blind.caseId).pin, plan.pin, "Opening a review must leave it eligible for blind labelling");
  console.log("Verified simultaneous isolation, bundled CLI routing and unchanged hidden exercise.");
} finally {
  for (const app of opened.reverse()) await closeApp(app);
  // A host outlives its app and holds its profile, so each one is stopped before the folder goes. The apps are closed
  // first, because an app that loses its host starts another.
  for (const [profile, stopped] of hosts) {
    await stopHost(profile);
    stopped();
  }
  rmSync(home, { recursive: true, force: true });
}
