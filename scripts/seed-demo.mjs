// Seed an isolated v2 profile through the real CLI and a simulated writer.
// --headless leaves the fixture running. --no-open closes it for restart tests.
import { setupStorefront, BASE, TIP, ITEMS, chapters, order, path, pr, writeItems } from "./lib/storefront.mjs";
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { privateFixture } from "./lib/privateFixture.mjs";
import { cliPath, commit, initRepo, readJson, requireBuilt, root, tempDir, write } from "./lib/harness.mjs";
import { IDLE_MS } from "./lib/launch.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const unknown = [...flags].filter((f) => f !== "--headless" && f !== "--no-open");
const positional = args.filter((a) => !a.startsWith("--"));
if (unknown.length > 0 || positional.length > 1) {
  console.error("usage: node scripts/seed-demo.mjs [--headless | --no-open] [<home>]");
  process.exit(2);
}
const headless = flags.has("--headless");
const noOpen = flags.has("--no-open");
// Seeding uses the CLI and a server inside this process. Only the app it opens runs the host.
requireBuilt("dist/cli/main.js", ...(headless || noOpen ? [] : ["dist/server/host.js", "dist/electron/main.cjs", "dist/renderer/index.html"]));

const home = positional[0] === undefined ? tempDir("review-demo-home-") : resolve(positional[0]);
mkdirSync(home, { recursive: true });
const work = tempDir("review-demo-");
const repo = initRepo(join(work, "storefront"));
setupStorefront(repo);
// The app this opens starts a host that outlives its window. A demo home is used once, so its host leaves a minute after
// the window closes, where the default would keep one process per demo for ten minutes. A REVIEW_HOST_IDLE_MS the
// caller set wins. REVIEW_APP keeps a command below from opening a window while the server here reports no clients.
const env = { REVIEW_HOST_IDLE_MS: String(IDLE_MS), ...process.env, REVIEW_HOME: home, REVIEW_RUNTIME: "private", REVIEW_APP: "headless" };
delete env.T3CODE_THREAD_ID;
delete env.ELECTRON_RUN_AS_NODE;
const { server, bridge, create, ui } = await privateFixture(home);

async function seed() {
  const { id, thread } = await create(repo, "Storefront UI refresh", "mine", "ui/refresh");
  env.REVIEW_WRITER_TOKEN = "fake-" + bridge.grant(thread).run;
  const copy = join(work, "copy");
  const cli = (...args) => promisify(execFile)(process.execPath, [cliPath, ...args], { env, cwd: repo });
  const save = note => cli("commit", id, "--from", copy, "--thread", thread, "--note", note);
  await cli("pull", id, "--out", copy);
  const manifest = join(copy, "review.json");
  const guide = { ...readJson(manifest), chapters, items: order };
  writeFileSync(manifest, JSON.stringify(guide));
  for (const chapter of [1, 2]) {
    writeItems(copy, order.filter(slug => ITEMS[slug].chapter === chapter));
    await save("Chapter " + chapter);
  }
  writeFileSync(manifest, JSON.stringify({ ...guide, path, pr }));
  await save("The reading order");
  delete env.REVIEW_WRITER_TOKEN;
  bridge.finish(thread);
  await server.service.pollAsks();
  await server.service.idle();

  for (const item of ["colour-tokens", "button-two-sizes"]) {
    const { decisionToken, reviewCheck } = (await ui.view(id)).items.find(row => row.id === item);
    await ui.act(id, { kind: "approve", item, expected: decisionToken, confirmed: reviewCheck?.token });
  }
  write(repo, "src/components/Button.tsx", TIP["src/components/Button.tsx"].replace("lg: 44", "lg: 48"));
  commit(repo, "Large buttons are 48px, for touch");
  write(repo, "src/components/Notice.tsx", BASE["src/components/Toast.tsx"].replace("export function Toast(", "export function Notice(").replace("info: 'info'", "info: 'note'"));
  commit(repo, "The info notice gets its own icon");
  await ui.act(id, { kind: "check" });
  return { home, repo, review: id };
}

try {
  const result = await seed();
  if (headless) {
    console.log(`SEED ${JSON.stringify({ ...result, url: server.url })}`);
    const stop = () => void server.close().finally(() => process.exit(0));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } else {
    await server.close();
    if (!noOpen) {
      const electron = createRequire(join(root, "package.json"))("electron");
      spawn(electron, [root], { env: { ...env, REVIEW_APP: "" }, detached: true, stdio: "ignore" }).unref();
    }
    console.log(`SEED ${JSON.stringify(result)}`);
  }
} catch (error) {
  await server.close();
  throw error;
}
