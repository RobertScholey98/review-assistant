import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Reviews } from "../src/core/reviews";
import { inspectPlan } from "../src/core/planning";
import type { AgentChoice, Result, StartInput, StartResult } from "../src/core/types";
import { FakeBridge } from "./fakeBridge";
import { disposeTemps, git, makeRepo, tempDir } from "./helpers";

const terra: AgentChoice = { provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "ask" };
const sonnet: AgentChoice = { provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "low", access: "ask" };
class Bridge extends FakeBridge {
  readonly registersCheckout = true;
  response = "The quantity changed from one to two.";
  async final() { return { kind: "text" as const, text: this.response }; }
  attempts: StartInput[] = [];
  override async start(input: StartInput): Promise<StartResult> {
    this.attempts.push(input);
    if (input.agent?.model === "missing")
      return { kind: "failed", error: "Model missing is not advertised by provider codex. Choose another." };
    return super.start(input);
  }
}

async function read<T>(value: Promise<Result<T>>) {
  const result = await value;
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

const services = new Set<Reviews>();
afterEach(async () => {
  for (const service of services) await service.close();
  services.clear();
  disposeTemps();
});

async function writer(ownership: "mine" | "peer" = "mine", agent = { ...terra, model: "missing" }) {
  const repo = makeRepo();
  repo.write("item.ts", "export const quantity = 1;\n");
  repo.commit("Initial");
  git(repo.root, "switch", "-q", "-c", "feature");
  repo.write("item.ts", "export const quantity = 2;\n");
  repo.commit("Two");
  const home = tempDir("review-writer-");
  const bridge = new Bridge();
  const open = () => {
    const service = Reviews.open({ dbPath: join(home, "db"), blobsDir: join(home, "blobs"), bridge, log: () => {} });
    services.add(service);
    return service;
  };
  const service = open();
  const input = { path: repo.root, base: "main", tip: "feature" };
  const plan = await read(inspectPlan(input));
  const { review: id } = await read(service.createPlan({ input, title: "Quantities", choice: { kind: "skip", instructions: "Check stock." }, token: plan.token, agent, ownership }));
  await service.idle();
  const view = await read(service.view(id));
  return { service, repo, id, bridge, view, token: view.agentSetup!.token, open };
}

describe("review-specific provider recovery", () => {
  it("uses a pinned short writing model after restart and lets Learn follow the writer's provider again", async () => {
    const { service, id, bridge, open } = await writer("mine", { ...sonnet, model: "other-writer", effort: "high" });
    bridge.finish(bridge.started[0]!.thread);
    await service.pollAsks();
    const model = { provider: "codex", model: "custom/short-v2", effort: "persistent" } as const;
    expect(service.setPrefs({ settings: { textProvider: model } }).ok).toBe(true);
    await service.close();
    const reopened = open();
    const suggest = async (expected: AgentChoice) => {
      const count = bridge.attempts.length;
      await read(reopened.openLearn(id, { about: { kind: "review" } }));
      await reopened.idle();
      expect(bridge.attempts).toHaveLength(count + 1);
      expect(bridge.attempts.at(-1)?.agent).toEqual({ ...expected, access: "read-only" });
    };
    await suggest(model);
    reopened.setPrefs({ settings: { textProvider: "codex" } });
    await suggest(terra);
    reopened.setPrefs({ settings: { textProvider: "review" } });
    await suggest(sonnet);
  });

  it.each([
    ["provider", sonnet],
    ["model", { ...terra, model: "different-model" }],
    ["effort", { ...terra, effort: "medium" as const }],
  ] as const)("routes a follow-up after a %s change to a new reader and preserves each answer's session", async (_, next) => {
    const { service, id, bridge, open } = await writer("mine", terra);
    bridge.finish(bridge.started[0]!.thread);
    const update = async () => {
      await service.idle();
      await service.pollAsks();
      await service.pollRounds();
      await service.idle();
      return read(service.view(id));
    };
    await update();
    const { chain } = await read(service.converse(id, { about: { kind: "review" }, text: "What changed?", access: "read-only" }));
    await service.idle();
    const first = bridge.started.at(-1)!;
    bridge.finish(first.thread);
    const answered = await update();
    expect(answered.chains[0]?.entries.at(-1)?.text).toBe(bridge.response);
    const prior = answered.sessions?.find(s => s.role === "question")!;
    await read(service.changeAgent(id, { agent: next, token: answered.agentSetup!.token, retry: false }));
    await service.idle();
    expect([bridge.started.length, bridge.sent.length]).toEqual([2, 0]);
    await read(service.converse(id, { chain, text: "Where is that set?", access: "read-only" }));
    await service.idle();
    expect([bridge.started.length, bridge.sent.length]).toEqual([3, 0]);
    const second = bridge.started.at(-1)!;
    expect(second.thread).not.toBe(first.thread);
    expect(second.cwd).toBe(first.cwd);
    expect(second.message).toContain(bridge.response);
    expect(second.message).toContain("Where is that set?");
    expect(bridge.attempts.at(-1)?.agent).toEqual({ ...next, access: "read-only" });
    bridge.response = "In item.ts on line one.";
    bridge.finish(second.thread);
    const result = await update();
    const current = result.sessions?.find(s => s.role === "question" && s.key !== prior.key)!;
    expect(current.agent).toEqual({ ...next, access: "read-only" });
    await service.close();
    const reopened = open();
    const saved = await read(reopened.view(id));
    expect(saved.chains[0]?.ask?.sources).toMatchObject({ 2: { session: prior.key }, 4: { session: current.key } });
    expect(saved.chains[0]?.entries.at(-1)?.text).toBe(bridge.response);
    // Changing writer access alone must neither replace nor elevate a read-only session.
    await read(reopened.changeAgent(id, { agent: { ...next, access: "write" }, token: saved.agentSetup!.token, retry: false }));
    await read(reopened.converse(id, { chain, text: "What was the old value?", access: "read-only" }));
    await reopened.idle();
    expect(bridge.started).toHaveLength(3);
    expect(bridge.sent[0]?.thread).toBe(second.thread);
    expect((await read(reopened.view(id))).sessions?.find(s => s.key === current.key)?.agent?.access).toBe("read-only");
  });

  it("surfaces a rejected writer and retries the exact request only once with a chosen replacement", async () => {
    const { service, id, bridge, view, token } = await writer();
    expect(view.attention?.some(a => a.id.startsWith("writer/"))).toBe(true);
    expect(view.agentSetup?.retry?.reason).toContain("Model missing");
    const request = { token, agent: sonnet, retry: true };
    const results = await Promise.all([service.changeAgent(id, request), service.changeAgent(id, request)]);
    await service.idle();
    expect(results.map(r => r.ok)).toEqual([true, false]);
    expect(bridge.attempts.map(a => a.agent?.model)).toEqual(["missing", sonnet.model]);
    expect(bridge.attempts[1]!.message).toContain("Check stock.");
    expect(bridge.attempts[1]!.cwd).toEqual(bridge.attempts[0]!.cwd);
    const latest = await read(service.view(id));
    expect(latest.agent).toEqual(sonnet);
    expect(latest.agentSetup?.retry).toBeUndefined();
    expect(latest.agentSetup?.blocked).toBeTruthy();
    expect((await service.changeAgent(id, { ...request, token: latest.agentSetup!.token, retry: false })).ok).toBe(false);
    expect(bridge.started).toHaveLength(1);
  });

  it("preserves the setting through reopen and rejects stale settings even after changing back", async () => {
    const { service, id, token, bridge, open, view } = await writer();
    await read(service.changeAgent(id, { agent: sonnet, token, retry: false }));
    await service.close();
    services.delete(service);
    const again = open();
    const current = await read(again.view(id));
    expect(current.agent).toEqual(sonnet);
    await read(again.changeAgent(id, { agent: view.agent!, token: current.agentSetup!.token, retry: false }));
    expect((await again.changeAgent(id, { agent: terra, token, retry: true })).ok).toBe(false);
    expect(bridge.attempts).toHaveLength(1);
  });

  it("refuses an old comparison even with a freshly loaded settings token", async () => {
    const { service, id, token, bridge, repo } = await writer();
    repo.write("item.ts", "export const quantity = 3;\n");
    repo.commit("Three");
    expect((await service.changeAgent(id, { agent: sonnet, token, retry: true })).ok).toBe(false);
    const fresh = await read(service.view(id));
    expect(fresh.agentSetup?.retry?.blocked).toMatch(/comparison changed/);
    expect((await service.changeAgent(id, { agent: sonnet, token: fresh.agentSetup!.token, retry: true })).ok).toBe(false);
    expect((await service.act(id, { kind: "retry_start", thread: fresh.threads[0]!.n })).ok).toBe(false);
    expect(bridge.attempts).toHaveLength(1);
  });

  it("requires an explicit writer with prompts on a colleague’s PR", async () => {
    const { service, id, token, bridge } = await writer("peer");
    for (const access of ["read-only", "write"] as const) {
      expect((await service.changeAgent(id, { agent: { ...terra, access }, token, retry: true })).ok).toBe(false);
    }
    expect((await service.changeAgent(id, { agent: { ...terra, model: "--flag" }, token, retry: false })).ok).toBe(false);
    expect(bridge.attempts).toHaveLength(1);
  });

  it("preserves the previous session when a known failed run has no published items", async () => {
    const { service, id, bridge } = await writer("mine", terra);
    bridge.finish(bridge.started[0]!.thread, true);
    await service.pollAsks();
    await service.pollRounds();
    await service.idle();
    const after = await read(service.view(id));
    expect(after.agentSetup?.retry).toBeTruthy();
    await read(service.changeAgent(id, { agent: sonnet, token: after.agentSetup!.token, retry: true }));
    await service.idle();
    const restarted = await read(service.view(id));
    expect(restarted.sessions?.map(s => s.agent?.model).sort()).toEqual([sonnet.model, terra.model]);
    expect(restarted.sessions?.find(s => s.agent?.model === terra.model)?.status).toBe("failed");
  });
});
