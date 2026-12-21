import { join } from "node:path";
import { renameSync } from "node:fs";
import { afterAll, expect, it, vi } from "vitest";
import { inspectPlan } from "../src/core/planning";
import { Reviews } from "../src/core/reviews";
import type { Result } from "../src/core/types";
import type { VerificationAction } from "../src/core/verification";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, git, makeRepo, tempDir } from "./helpers";

afterAll(disposeTemps);

function read<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

it("keeps project setup local to a Git repository across worktrees and restarts", async () => {
  const home = tempDir("project-settings-");
  const repo = makeRepo();
  repo.write("README.md", "demo");
  repo.commit("initialise");
  const other = join(home, "feature");
  git(repo.root, "worktree", "add", "-q", "-b", "feature", other);
  const open = () => Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge: new FakeRuntime(), log: () => undefined });
  const environment = { command: "npm run demo", previewUrl: "/demo" };
  let service = open();
  try {
    expect(read(service.projects())).toEqual([]);
    const project = read(await service.saveProject({ path: repo.root, environment }));
    expect((await service.saveProject({ path: other, environment: null })).ok).toBe(false);
    expect(JSON.stringify(read(service.prefs()))).not.toContain(environment.command);
    await service.close();
    service = open();
    expect(read(service.projects())).toEqual([project]);
    expect((await service.saveProject({ id: "different", path: repo.root, environment: null })).ok).toBe(false);
    read(await service.saveProject({ id: project.id, path: project.path, environment: null }));
    expect(read(service.projects())).toEqual([{ ...project, environment: null }]);
    read(await service.saveProject({ id: project.id, path: other, environment: null, writerAccess: "write" }));
    expect(read(await service.repo(other)).writerAccess).toBe("write");
    expect(read(await service.repo(repo.root)).writerAccess).toBe("write");
    const replacement = makeRepo();
    renameSync(join(repo.root, ".git"), join(home, "original-git"));
    renameSync(join(replacement.root, ".git"), join(repo.root, ".git"));
    expect(read(await service.repo(repo.root)).writerAccess).toBe("ask");
  } finally {
    await service.close();
  }
});

it("finishes a review only with the suites it requires now, and ties the receipt to their results", { timeout: 90_000 }, async () => {
  const repo = makeRepo();
  const pass = 'node -e "process.exit(0)"';
  repo.write("package.json", JSON.stringify({ scripts: { test: pass, "test:unit": pass } }));
  repo.commit("initialise");
  git(repo.root, "checkout", "-q", "-b", "feature");
  repo.write("index.ts", "export const value = 12;\n");
  const tip = repo.commit("feature");
  const home = tempDir("verification-service-");
  const bridge = new FakeRuntime();
  const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined });
  try {
    const input = { path: repo.root, base: "main", tip };
    const { review } = read(await service.createPlan({
      title: "Two suites", input, token: read(await inspectPlan(input)).token, choice: { kind: "skip" }, ownership: "peer",
      agent: { provider: "codex", model: "example", access: "ask", effort: "low" },
    }));
    await service.idle();
    const { thread } = bridge.started[0]!;
    const item = { title: "The value", chapter: 1, summary: "The value is 12.", files: ["index.ts"], noEvidence: "It is one constant." };
    const wire = (value: object) => ({ text: JSON.stringify(value) });
    read(await service.commit(review, {
      basis: read(await service.pull(review, [])).basis,
      thread, note: null,
      files: { "review.json": wire({ format: 1, review, chapters: [{ n: 1, title: "Value", blurb: "What it is." }], items: ["value"] }), "items/value/item.json": wire(item) },
    }, bridge.grant(thread)));
    // The writer holds the checkout until its session is over.
    bridge.finish(thread);
    await service.pollAsks();
    await service.idle();
    const verify = async (action?: VerificationAction) => read(await service.verify(review, action));
    const tests = async () => (await verify()).readiness.blockers.filter((b) => b.code.startsWith("tests_")).map((b) => `${b.code} ${b.plan}`);
    const run = async (plan: string): Promise<void> => {
      const token = (await verify()).verification!.plans.find((p) => p.id === plan)!.token!;
      await verify({ kind: "run_tests", plan, token });
      await vi.waitFor(async () => expect((await verify()).verification!.tests.find((t) => t.plan === plan)?.run?.outcome).toBe("passed"), { timeout: 10_000 });
    };

    await run("test");
    const view = read(await service.view(review));
    for (const { id, decisionToken } of view.items) read(await service.act(review, { kind: "approve", item: id, expected: decisionToken }));
    for (const file of read(await service.view(review)).files) read(await service.mark(review, { kind: "file", path: file.path, fingerprint: file.fingerprint!, previous: file.coverage!.selection, value: "all" }));
    const file=read(await service.view(review)).files[0]!;
    read(await service.act(review,{kind:"treatment",decision:"direct",operation:crypto.randomUUID(),path:file.path,
      expected:file.gap!.expected,reason:"Checked the constant is 12."}));
    expect((await verify()).readiness).toEqual({ ready: true, blockers: [] });

    await verify({ kind: "require_tests", plan: "test:unit", required: true });
    expect(await tests()).toEqual(["tests_not_run test:unit"]);
    await run("test:unit");
    expect(await tests()).toEqual([]);

    const both = (await verify()).token!;
    // Even without a first edit, another review's writer owns this checkout.
    // It must be impossible to certify it or start a test in the gap before the edit.
    const other = read(await service.createReview({
      path: repo.root, title: "Another look", base: "main", tip: "feature", instructions: "Inspect the constant.",
    }));
    await service.idle();
    expect(bridge.started).toHaveLength(2);
    const held = await verify();
    expect(held.readiness).toMatchObject({ ready: false, blockers: [{ code: "work_open" }] });
    expect(held.token).toBeNull();
    expect(held).toMatchObject({ testHold: { title: expect.stringContaining("Another review") } });
    expect((await service.finish(review, both)).ok).toBe(false);
    const primary = held.verification!.plans.find(p => p.id === "test")!;
    expect(await service.verify(review, { kind: "run_tests", plan: "test", token: primary.token! })).toMatchObject({ ok: false });
    const own = read(await service.verify(other.review));
    expect(own).toMatchObject({ testHold: { target: { kind: "session" } } });
    const writer = bridge.started.at(-1)!.thread;
    bridge.finish(writer);
    await service.pollAsks();
    await service.idle();
    expect((await verify()).token).toEqual(both);

    const one = (await verify({ kind: "require_tests", plan: "test:unit", required: false })).token!;
    expect(one).not.toBe(both);
    expect(await service.finish(review, both)).toMatchObject({ ok: false });
    expect(read(await service.view(review)).completedAt).toBeUndefined();
    expect(read(await service.finish(review, one)).completedAt).toBeTruthy();
    const overview = read(await service.view(review));
    expect(overview.completedAt).toBe((await verify()).completedAt);
    expect(overview).not.toHaveProperty("token");
    expect(overview).not.toHaveProperty("draft");
    repo.write("index.ts", "export const value = 99;\n");
    expect(read(await service.view(review)).completedAt).toBeUndefined();
    repo.write("index.ts", "export const value = 12;\n");
    expect(read(await service.view(review)).completedAt).toBe(overview.completedAt);
    // Asking for more takes the receipt back until it is finished again.
    expect(await verify({ kind: "require_tests", plan: "test:unit", required: true })).toMatchObject({ completedAt: null, token: both });
    expect(read(await service.view(review)).completedAt).toBeUndefined();
    await run("test:unit");
    const rerun = await verify();
    expect(rerun.token).not.toBe(both);
    expect(rerun.readiness.ready).toBe(true);
    expect(rerun.completedAt).toBeNull();
    expect(rerun.earlierDecision).toEqual({ at: overview.completedAt, head: tip });
    expect(await service.finish(review, one)).toMatchObject({ ok: false });
    const renewed = read(await service.finish(review, rerun.token!));
    expect(renewed.completedAt).toBeTruthy();
    expect(renewed.earlierDecision).toBeUndefined();
    expect((await verify()).earlierDecision).toBeUndefined();
    expect(read(await service.view(review)).completedAt).toBe(renewed.completedAt);
  } finally {
    await service.close();
  }
});
