// An example review to read, in a new private home. It builds a small real Git project with passing `node --test`
// tests, keeps it inside the home, and imports a written review of its feature branch through the review service, the
// way `review import` does. No agent, T3 server or network is started: the review has no author thread, so asking and
// requesting changes start fresh private threads once the app runs on this home.
//
//   REVIEW_HOME=<new or empty folder> node scripts/seed-reading.mjs
//
// It refuses a home that holds anything, so it never touches existing reviews. The last line it prints is
// `SEED {json}` with the home, the checkout, the review's id and its base and tip.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { BASE, COMMITS, EVALUATE, VALIDATE } from "./reading-fixture/project.mjs";
import { reviewFiles } from "./reading-fixture/review.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fail = (message) => {
  console.error(`seed-reading: ${message}`);
  process.exit(1);
};

if (process.argv.length > 2) fail("takes no arguments. Usage: REVIEW_HOME=<new or empty folder> node scripts/seed-reading.mjs");
if (!process.env.REVIEW_HOME) fail("set REVIEW_HOME to a new or empty folder. Usage: REVIEW_HOME=<folder> node scripts/seed-reading.mjs");
const home = resolve(process.env.REVIEW_HOME);
if (existsSync(home)) {
  const held = readdirSync(home).filter((name) => name !== ".DS_Store");
  if (held.length > 0) fail(`${home} already holds ${held.slice(0, 4).join(", ")}${held.length > 4 ? " and more" : ""}. Seed a new or empty REVIEW_HOME; nothing was changed.`);
}

// ---- the checkout: a fresh repository that reads no user or system git config ----

const checkout = join(home, "example-checkouts", "uptime-alerts");
const gitEnv = {
  ...(process.env.DEVELOPER_DIR && { DEVELOPER_DIR: process.env.DEVELOPER_DIR }),
  PATH: process.env.PATH,
  LANG: "en_US.UTF-8",
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Example Author",
  GIT_AUTHOR_EMAIL: "author@example.invalid",
  GIT_COMMITTER_NAME: "Example Author",
  GIT_COMMITTER_EMAIL: "author@example.invalid",
};
const git = (...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: checkout, env: gitEnv, encoding: "utf8" });
  if (r.status !== 0) fail(`git ${args.join(" ")} failed: ${r.stderr || r.error?.message}`);
  return r.stdout.trim();
};
const write = (files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    writeFileSync(join(checkout, path), text);
  }
};
const commit = (message, date) => {
  git("add", "-A");
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", message], {
    cwd: checkout,
    env: { ...gitEnv, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    encoding: "utf8",
  });
  if (r.status !== 0) fail(`git commit failed: ${r.stderr}`);
  return git("rev-parse", "HEAD");
};

mkdirSync(checkout, { recursive: true });
git("init", "-q", "-b", "main");
write(BASE);
const base = commit(COMMITS.base, "2026-12-01T10:00:00Z");
git("checkout", "-q", "-b", "alert-rules");
write(VALIDATE);
const validate = commit(COMMITS.validate, "2026-12-08T14:20:00Z");
write(EVALUATE);
const tip = commit(COMMITS.evaluate, "2026-12-09T09:45:00Z");

const tests = spawnSync(process.execPath, ["--test"], { cwd: checkout, env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" });
if (tests.status !== 0) fail(`the example project's tests failed:\n${tests.stdout}${tests.stderr}`);
const passed = /(?:#|ℹ) pass (\d+)/.exec(tests.stdout)?.[1] ?? "?";

// ---- the review, through the same service call as `review import` ----

const { manifest, items } = reviewFiles({ commits: { validate, evaluate: tip } });
// A walkthrough can give items a page of the running application, as an author would: {"item-id": "/path"}.
for (const [id, route] of Object.entries(JSON.parse(process.env.REVIEW_SEED_ROUTES ?? "{}"))) if (items[id]) items[id].route = route;
const files = { "review.json": { text: JSON.stringify({ ...manifest, review: "r_import" }) } };
for (const [id, body] of Object.entries(items)) files[`items/${id}/item.json`] = { text: JSON.stringify(body) };

// Bundled beside this script, so the service's modules resolve this checkout's packages; removed once loaded.
const scratch = mkdtempSync(join(here, "reading-fixture", ".build-"));
let service;
try {
  await build({ entryPoints: [join(here, "reading-fixture", "service.ts")], outfile: join(scratch, "service.mjs"), bundle: true, platform: "node", format: "esm", packages: "external", target: "node22", logLevel: "error" });
  const { openService } = await import(pathToFileURL(join(scratch, "service.mjs")).href);
  service = openService(home);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
let result;
try {
  result = await service.importReview({ path: checkout, title: "Alert rules: checks at load and a cooldown", base: "main", tip: "alert-rules", describedAt: tip, files, verdicts: [] });
} finally {
  await service.close();
}
if (!result.ok) fail(`the review was refused: ${JSON.stringify(result.error, null, 2)}`);
const { review, warnings } = result.data;

for (const w of warnings) console.log(`warning: ${w.code ?? ""} ${w.message ?? JSON.stringify(w)}`);
console.log(`Seeded "${review.title}" (${review.id}): ${Object.keys(items).length} items in ${manifest.chapters.length} chapters.`);
console.log(`Checkout: ${checkout} on alert-rules, ${passed} tests passing.`);
console.log(`Home: ${home} (private runtime). Open the app with REVIEW_HOME set to it.`);
console.log("SEED " + JSON.stringify({ home, checkout, review: review.id, base, tip, branch: "alert-rules" }));
