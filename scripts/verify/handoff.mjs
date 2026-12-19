// Called by runtime/scripts/smoke.mjs --review. Its disposable home contains both mock provider configurations.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, startHeadless, uiClient } from "../lib/harness.mjs";

async function verifyDesktop({ childEnv, work, requests, reply, provider }) {
  const { _electron: electron } = await import("playwright");
  const build = process.env.REVIEW_PREVIEW_ID ?? "preview";
  assert.match(build, /^(preview|hc-[0-9a-f]{12})$/);
  const contents = join(root, "release", build, "mac-" + process.arch, "Review Assistant.app/Contents");
  assert.equal(readFileSync(join(contents, "Resources/app/runtime/preview"), "utf8").trim(), build === "preview" ? "private" : build);
  const { ELECTRON_RUN_AS_NODE, REVIEW_RUNTIME, ...env } = childEnv;
  const app = await electron.launch({ executablePath: join(contents, "MacOS/Review Assistant"), env, timeout: 30_000 });
  try {
    const page = await app.firstWindow();
    await page.locator("[data-window-start]").first().waitFor();
    const mark = page.locator("[data-mark]").first();
    await mark.evaluate((image) => image.decode());
    const output = execFileSync(process.execPath, [
      join(contents, "Resources/app/bin/review.mjs"), "handoff", "--base", "main", "--tip", "feature",
      "--title", "Check independent review", "--json",
    ], { cwd: work, env, encoding: "utf8", timeout: 20_000 });
    const id = JSON.parse(output).data.review;
    await page.locator(`[data-review-card="${id}"] [data-card-open]`).click({ timeout: 15_000 });
    await page.locator("[data-writer-activity]").click({ timeout: 45_000 });
    await page.getByRole("button", { name: "Sessions & work" }).click();
    await page.locator("[data-activity-session]").first().click({ timeout: 45_000 });
    const dialog = page.locator("[data-review-activity] [data-session-panel]");
    for (let i = 0; i < 12 && !(await dialog.innerText()).includes(reply); i++) {
      await sleep(500);
      await dialog.getByText("Refresh", { exact: true }).click({ timeout: 15_000 });
    }
    const text = await dialog.innerText();
    assert(text.includes(reply) && text.includes(provider === "codex" ? "Codex" : "Claude"));
    assert(text.includes(childEnv.REVIEW_MODEL) && text.includes("low effort"));
    assert(requests.some((request) => request.body.includes(id)));
    console.log(provider, "verified packaged writer and reply in Activity");
  } finally {
    await app.close();
  }
}

export async function verifyHandoff({ env, repo, home, requests, reply }) {
  const git = (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" });
  git("config", "user.name", "Fixture");
  git("config", "user.email", "review@example.com");
  git("checkout", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("branch", "feature");
  const work = join(home, "linked checkout");
  git("worktree", "add", "-q", work, "feature");
  writeFileSync(join(work, "example.ts"), "export const answer = 42;");
  git("-C", work, "add", "example.ts");
  git("-C", work, "commit", "-qm", "test");
  for (const provider of ["codex", "claudeAgent"]) {
    const reviewHome = join(home, "review " + provider);
    const childEnv = {
      ...env, REVIEW_HOME: reviewHome, REVIEW_RUNTIME: "private", REVIEW_PROVIDER: provider,
      REVIEW_MODEL: provider === "codex" ? "gpt-6.1-terra" : "claude-sonnet-5-5", REVIEW_EFFORT: "low",
      T3CODE_THREAD_ID: "a1111111-1111-4444-8888-000000000000",
    };
    if (process.argv.includes("--desktop")) {
      await verifyDesktop({ childEnv, work, requests, reply, provider });
      continue;
    }
    const server = await startHeadless(childEnv);
    const command = (...args) => execFileSync(process.execPath, [join(root, "bin/review.mjs"), ...args], {
      cwd: work, env: childEnv, encoding: "utf8", timeout: 20_000,
    });
    const state = join(reviewHome, "runtime/userdata/server-runtime.json");
    try {
      const id = JSON.parse(command("handoff", "--base", "main", "--tip", "feature", "--title", "Check independent review", "--json")).data.review;
      const ui = uiClient(server);
      assert.equal((await ui.call("GET", "/v1/ui/about")).privateRuntime, true);
      const deadline = Date.now() + 60_000;
      for (;;) {
        const view = await ui.view(id);
        const thread = view.threads[0];
        if (thread.phase.kind === "start_failed") throw new Error(JSON.stringify(thread.phase));
        if (Date.now() > deadline) throw new Error("No reply for " + provider + " " + JSON.stringify(thread));
        if (thread.thread && requests.some((r) => r.body.includes(id))) {
          assert.notEqual(thread.thread, childEnv.T3CODE_THREAD_ID);
          assert.equal(thread.hasActivity, true);
          assert.equal(thread.link, null);
          const session = await ui.call("GET", `/v1/ui/reviews/${id}/threads/1/activity`);
          assert.equal(session.thread.providerInstanceId, provider);
          assert.equal(session.error, null);
          if (session.messages.some((message) => message.role === "assistant" && message.text === reply)) {
            assert.match(command("context", id, "--thread", thread.thread), /agent handoff:/);
            console.log(provider, "verified handoff, independent writer, reply and context");
            break;
          }
        }
        await sleep(250);
      }
      // Exercise an abrupt exit as well as the ordinary shutdown path.
      if (provider === "codex") {
        const { pid } = JSON.parse(readFileSync(state, "utf8"));
        server.child.kill("SIGKILL");
        for (let i = 0; i < 150 && existsSync(state); i++) await sleep(100);
        assert.equal(existsSync(state), false, "private server survived parent crash");
        console.log("Runtime released its state after parent crash", pid);
      }
    } finally {
      if (server.child.signalCode === null) await server.stop();
    }
    assert.equal(existsSync(state), false);
  }
}
