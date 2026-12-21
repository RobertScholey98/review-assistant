/** Real app routes with a local stand-in for the provider. No installed runtime, account or network needed. */
import { capturePrivate } from "./privateCapture.mjs";
import { build } from "esbuild";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { uiClient } from "./harness.mjs";

export async function privateFixture(home, configure = () => {}) {
  // Keep import.meta.url beneath this checkout so bundled modules find the production renderer.
  const dir = mkdtempSync(resolve("dist", "integration-"));
  const path = join(dir, "fixture.mjs");
  try {
    await build({
      stdin: {
        contents: 'export {startServer} from "./src/server/index.ts"; export {FakeRuntime} from "./test/fakeRuntime.ts";',
        resolveDir: process.cwd(),
      },
      bundle: true, platform: "node", format: "esm", packages: "external", outfile: path,
    });
    const { startServer, FakeRuntime } = await import(pathToFileURL(path).href);
    const bridge = new FakeRuntime();
    configure(bridge);
    const start = async () => {
      const server = await startServer({ home, bridge, trackerMs: 0 });
      const origin = new URL(server.url).origin;
      const ui = uiClient({ ...server, origin });
      const create = async (repo, title, ownership = "mine", tip = "feature") => {
        const input = { path: repo, base: "main", tip };
        const inspected = await ui.call("POST", "/v1/ui/plans", input);
        const { review } = await ui.call("POST", "/v1/ui/plans/create", {
          input, token: inspected.token, choice: { kind: "skip" }, title, ownership,
          agent: { provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "ask" },
        });
        await server.service.idle();
        const thread = bridge.started.at(-1)?.thread;
        if (!thread) throw new Error("Expected a simulated author.");
        return { id: review, thread };
      };
      const publish = async ({ id, thread }, chapters, items, extra = {}) => {
        const wire = (obj) => ({ text: JSON.stringify(obj) });
        const files = { "review.json": wire({ format: 1, review: id, chapters, items: Object.keys(items), ...extra }) };
        for (const [slug, body] of Object.entries(items)) files["items/" + slug + "/item.json"] = wire(body);
        const pull = await server.service.pull(id, []);
        if (!pull.ok) throw Error(pull.error.message);
        const result = await server.service.commit(id, { thread, files, note: null, basis: pull.data.basis },
          thread === null ? { thread: null } : bridge.grant(thread));
        if (!result.ok) throw Error(JSON.stringify(result.error));
        if (thread !== null) bridge.finish(thread);
        await server.service.pollAsks();
        await server.service.idle();
      };
      return { server, bridge, origin, ui, create, publish, restart: async () => { await server.close(); return start(); } };
    };
    return await start();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

export function diagnostics(page, folder, name) {
  if (folder) mkdirSync(folder, { recursive: true });
  const errors = [];
  const checks = [];
  const files = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const find = (s) => page.locator(s).first();
  const wait = (s) => find(s).waitFor({ state: "visible" });
  const click = (s) => find(s).click();
  const shot = async (n, label) => {
    if (!folder) return;
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    const file = name + "-" + n + ".png";
    const masked = await capturePrivate(page, { path: join(folder, file) });
    const prefs = await page.evaluate(() => ({
      theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
    }));
    files.push({ file, masked, label, ...page.viewportSize(), ...prefs });
  };
  const check = (label, condition, observed) => {
    checks.push({ label, passed: !!condition, observed });
    if (!condition) throw new Error(label + " · " + JSON.stringify(observed));
    console.log("OK", label);
  };
  const report = (extra = {}) => {
    const body = { simulated: ["model", "provider"], checks, files, errors, ...extra };
    if (folder) writeFileSync(join(folder, name + ".json"), JSON.stringify(body, null, 2) + "\n");
  };
  return { check, errors, find, wait, click, shot, report };
}
