import { accessSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { commit, git, initRepo, readJson, removeQuietly, root, uiClient, write } from "../../lib/harness.mjs";

export const file = "src/polling.ts";
export const code = "export const maximumInterval = 300;";
export const selection = "five-minute limit";
export const item = "polling";

export async function start(home, bridge) {
  // packageRoot() locates the built renderer by walking up from the server bundle.
  accessSync(join(root, "dist/renderer/index.html"));
  const dir = mkdtempSync(join(root, "dist/learning-"));
  try {
    const outfile = join(dir, "server.mjs");
    await build({
      entryPoints: [join(root, "scripts/verify/learning-fixture/server.ts")],
      platform: "node", format: "esm", bundle: true, outfile,
    });
    const { launch } = await import(pathToFileURL(outfile).href);
    return await launch(home, bridge);
  } finally {
    removeQuietly(dir);
  }
}

export async function prepare(server, home, temp) {
  const repo = initRepo(join(temp, "fleet"));
  const source = (line) => [
    line, "", "export function validInterval(seconds: number) {",
    "  return seconds > 0 && seconds <= maximumInterval;", "}", "",
  ].join("\n");
  const before = "export const maximumInterval = 900;";
  write(repo, file, source(before));
  const base = commit(repo, "Validate the polling interval");
  git(repo, "checkout", "-qb", "shorter-interval");
  write(repo, file, source(code));
  const tip = commit(repo, "Limit polling intervals to five minutes");

  const agent = uiClient({ origin: server.origin, sign: server.sign, uiToken: readJson(join(home, "api.json")).agentToken });
  const { review: { id } } = await agent.call("POST", "/v1/agent/reviews", {
    title: "Vehicle location updates", base: "main", tip: "shorter-interval", path: repo, thread: null,
  });
  const json = (contents) => ({ text: JSON.stringify(contents) });
  const path = "/v1/agent/reviews/" + id;
  await agent.call("POST", path + "/commit", {
    basis: (await agent.call("GET", path + "/pull")).basis,
    thread: null,
    files: {
      "review.json": json({
        format: 1, review: id, items: [item],
        chapters: [{ n: 1, title: "Polling intervals", blurb: "Check how often the map receives a new location." }],
      }),
      ["items/" + item + "/item.json"]: json({
        chapter: 1, title: "Keep vehicle locations fresh", visible: false,
        summary: "The new five-minute limit rejects polling intervals above 300 seconds.",
        why: "A fifteen-minute delay can leave the last location on the map long after the vehicle has moved.",
        files: [file], excerpts: [{ file, before, after: code, caption: "The maximum interval falls from 900 to 300 seconds." }],
      }),
    },
  });
  return attach(server, home, repo, { id, base, tip });
}

export function attach(server, home, repo, { id, base, tip }) {
  const ui = uiClient(server);
  const agent = uiClient({ origin: server.origin, sign: server.sign, uiToken: readJson(join(home, "api.json")).agentToken });
  const path = "/v1/agent/reviews/" + id;
  return {
    id, base, tip,
    view: () => ui.view(id),
    details: () => ui.item(id, item),
    context: (thread) => agent.call("GET", path + "/context?thread=" + thread),
    checkout: () => [git(repo, "rev-parse", "HEAD"), git(repo, "status", "--porcelain")],
  };
}
