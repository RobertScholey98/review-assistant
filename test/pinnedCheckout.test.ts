import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { inspectPlan } from "../src/core/planning";
import { Reviews } from "../src/core/reviews";
import type { Result } from "../src/core/types";
import { FakeBridge } from "./fakeBridge";
import { disposeTemps, git, makeRepo, tempDir } from "./helpers";

afterAll(disposeTemps);

function read<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

it.each(["named", "detached", "linked"])("verifies a pinned commit in its %s checkout without granting write access", async (kind) => {
  const repo = makeRepo();
  repo.write("package.json", JSON.stringify({ scripts: { test: "node -e 'process.exit(0)'" } }));
  repo.commit("initialise");
  git(repo.root, "checkout", "-q", "-b", "feature");
  repo.write("index.ts", "export const value = 12;\n");
  const tip = repo.commit("feature");
  if (kind === "detached") git(repo.root, "checkout", "--detach", tip);
  if (kind === "linked") git(repo.root, "checkout", "main");
  const path = kind === "linked" ? repo.worktree("feature") : repo.root;
  const home = tempDir("pinned-preview-");
  const bridge = Object.assign(new FakeBridge(), { registersCheckout: true });
  const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined });
  try {
    const input = { path, base: "main", tip };
    const preview = read(await inspectPlan(input));
    expect(preview.checkout.holdsTip).toBe(true);
    const { review } = read(await service.createPlan({
      title: "Pinned comparison", input, token: preview.token, choice: { kind: "skip" }, ownership: "peer",
      agent: { provider: "codex", model: "example", access: "ask", effort: "low" },
    }));
    await service.idle();
    expect(bridge.started[0]).toMatchObject({ cwd: path, worktree: null });
    const view = read(await service.view(review));
    expect(view.tipCheckout).toBeNull();
    expect(await service.source(review, "index.ts", view.files[0]!.fingerprint!)).toMatchObject({ ok: false });
    const check = read(await service.verify(review));
    expect(check.verification?.checkout).toMatchObject({ kind: "ok", reason: null });
    const test = check.verification!.plans.find((p) => p.purpose === "test")!;
    expect(test.token).toBeTruthy();
    git(path, "checkout", "--detach", "main");
    const stale = await service.verify(review, { kind: "run_tests", plan: test.id, token: test.token! });
    expect(stale).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(read(await service.verify(review)).readiness.blockers.some((b) => b.code === "tests_unavailable")).toBe(true);
  } finally {
    await service.close();
  }
});
