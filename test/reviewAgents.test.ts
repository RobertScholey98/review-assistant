import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionRequest } from "../src/core/bridge/session";
import { Reviews } from "../src/core/reviews";
import { inspectPlan } from "../src/core/planning";
import type { AgentChoice, Result, StartInput, StartResult } from "../src/core/types";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, git, makeRepo, tempDir } from "./helpers";

const terra: AgentChoice = { provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "ask" };
const sonnet: AgentChoice = { provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "low", access: "ask" };
class Bridge extends FakeRuntime {
  response = "The quantity changed from one to two.";
  override finish(thread: Parameters<FakeRuntime["finish"]>[0], failed = false) {
    super.finish(thread, failed, this.response);
  }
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

async function writer(ownership: "mine" | "peer" = "mine", agent = { ...terra, model: "missing" }, autoApprove?: "once" | "default") {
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
  const { review: id } = await read(service.createPlan({ input, title: "Quantities", choice: { kind: "skip", instructions: "Check stock." }, token: plan.token, agent, ownership, autoApprove }));
  await service.idle();
  const view = await read(service.view(id));
  return { service, repo, id, bridge, view, token: view.agentSetup!.token, open };
}

describe("automatic review orchestration", () => {
  async function pending() {
    const app = await writer("mine", terra);
    const { service, bridge, id } = app;
    bridge.finish(bridge.started[0]!.thread);
    await service.pollAsks();
    const request = (text: string) => read(service.startChain(id, { about: { kind: "review" }, text }, "request"));
    await request("Document the published totals");
    await request("Add a product identifier");
    await request("Update the guide for published values");
    const send = async () => {
      const view = await read(service.view(id));
      await read(service.act(id, { kind: "send_round", operation:crypto.randomUUID(), batchToken: view.batchToken }));
      await service.idle();
      return bridge.started.at(-1)!;
    };
    const complete = async (text: string) => {
      bridge.response = text;
      bridge.finish(bridge.started.at(-1)!.thread);
      await service.pollAsks();
      await service.idle();
      return read(service.view(id));
    };
    return { ...app, request, send, complete };
  }

  it("orders and groups assignments with a distinct read-only model, dispatching without confirmation", async () => {
    const { service, bridge, id, send, complete } = await pending();
    const model = { provider: "claudeAgent" as const, model: "planner", effort: "max" };
    expect(service.setPrefs({ settings: { orchestratorModel: model } }).ok).toBe(true);
    const planner = await send();
    expect(planner.agent).toEqual({ ...model, access: "read-only" });
    expect(planner.title).toBe("Plan change requests");
    expect(bridge.started).toHaveLength(2);
    expect((await read(service.view(id))).batchPlanning?.state).toBe("planning");
    expect((await service.act(id, { kind: "send_round" })).ok).toBe(false);
    const view = await complete(JSON.stringify({ groups: [["2.1"], ["1.1", "3.1"]], conflicts: [] }));
    expect(view.batchPlanning).toBeUndefined();
    expect(view.rounds.open).toHaveLength(0);
    const assignments = [...view.coordination!.assignments].sort((a,b) => a.id - b.id);
    expect(assignments.map(a => a.requests.map(r => r.chain))).toEqual([[2], [1, 3]]);
    expect(bridge.started).toHaveLength(3);
    expect(bridge.started[2]?.agent).toEqual(terra);
    expect(bridge.started[2]?.message).toContain("Add a product identifier");
    expect(bridge.started[2]?.message.split("Related requests")[0]).not.toContain("Document the published totals");
  });

  const options = [
    { provider: "codex", model: "astra", effort: "high" },
    { provider: "claudeAgent", model: "fable", effort: "max" },
  ] as const;
  const routed = { groups: [["2.1"], ["1.1", "3.1"]], writers: ["w2", "w1"], conflicts: [] };

  it("routes each assignment to its selected writer with the review’s access", async () => {
    const { service, bridge, send, complete } = await pending();
    const modelGuidance = "- Prefer Fable for multi-file changes.\n- Use Astra High for UI work.";
    expect(service.setPrefs({ settings: { allowedWriters: [] } }).ok).toBe(false);
    expect(service.setPrefs({ settings: { allowedWriters: options, modelGuidance } }).ok).toBe(true);
    const planner = await send();
    expect(planner.agent).toEqual({ ...terra, access: "read-only" });
    expect(JSON.parse(planner.message.split("\n").at(-1)!).modelGuidance).toBe(modelGuidance);
    expect(JSON.parse(planner.message.split("\n").at(-1)!).allowedWriters).toEqual([
      { ...options[0], id: "w1" }, { ...options[1], id: "w2" },
    ]);
    const view = await complete(JSON.stringify(routed));
    const ordered = [...view.coordination!.assignments].sort((a, b) => a.id - b.id);
    expect(ordered.map(a => a.writerModel)).toEqual([options[1], options[0]]);
    expect(bridge.started[2]?.agent).toEqual({ ...options[1], access: "ask" });
    expect(bridge.started[2]?.message).not.toContain("Prefer Fable");
    expect(bridge.started[2]?.message).toContain("Add a product identifier");
  });

  it("pauses a stale plan if the model guidance changes, then uses the updated guidance", async () => {
    const { service, bridge, send, complete } = await pending();
    service.setPrefs({ settings: { allowedWriters: options, modelGuidance: "Use Fable for most changes" } });
    await send();
    service.setPrefs({ settings: { modelGuidance: "Prefer Astra for code" } });
    const stale = await complete(JSON.stringify(routed));
    expect(stale.batchPlanning?.state).toBe("failed");
    expect(bridge.started).toHaveLength(2);
    const retry = await send();
    expect(retry.message).toContain("Prefer Astra for code");
    expect(retry.message).not.toContain("Use Fable for most changes");
    expect((await complete(JSON.stringify(routed))).batchPlanning).toBeUndefined();
  });

  it("keeps requests pending after an invalid choice or a change of allowed writers during planning", async () => {
    const { service, bridge, send, complete } = await pending();
    service.setPrefs({ settings: { allowedWriters: options } });
    await send();
    await complete("malformed");
    await complete("malformed");
    const invalid = await complete(JSON.stringify({ ...routed, writers: ["w1", "w3"] }));
    expect(invalid.batchPlanning?.state).toBe("failed");
    expect(invalid.rounds.open).toHaveLength(3);
    await send();
    service.setPrefs({ settings: { allowedWriters: [options[1], options[0]] } });
    const stale = await complete(JSON.stringify(routed));
    expect(stale.batchPlanning?.state).toBe("failed");
    expect(stale.rounds.open).toHaveLength(3);
    expect(bridge.started).toHaveLength(5);
  });

  it("holds only incompatible requests and plans the next send against open work", async () => {
    const { bridge, request, send, complete } = await pending();
    const planner = await send();
    expect(planner.agent).toEqual({ ...terra, access: "read-only" });
    const view = await complete(JSON.stringify({ groups: [["1.1", "2.1", "3.1"]], conflicts: [
      { a: "1.1", b: "3.1", why: "The guides require different definitions." },
    ] }));
    expect(view.coordination?.assignments.find(a => a.state === "held")?.requests.map(r => r.chain)).toEqual([1, 3]);
    expect(bridge.started.at(-1)!.message).toContain("Add a product identifier");
    await request("Change the reference format");
    const next = await send();
    expect(JSON.parse(next.message.split("\n").at(-1)!).existing.map((r: { id: string }) => r.id).sort()).toEqual(["1.1", "2.1", "3.1"]);
    const after = await complete(JSON.stringify({ groups: [["4.1"]], conflicts: [{ a: "4.1", b: "2.1", why: "Incompatible formats." }] }));
    expect(after.coordination?.assignments.find(a => a.requests[0]?.chain === 4)?.hold?.kind).toBe("conflict");
  });

  it("retries only a failed follow-up with its guidance, leaving unrelated pending requests private", async () => {
    const { service, bridge, id, request, send, complete } = await pending();
    await send();
    const view = await complete('{"groups":[["1.1","2.1","3.1"]],"conflicts":[]}');
    const writer = bridge.started.at(-1)!;
    const chain = view.coordination!.assignments[0]!.requests[0]!.chain;
    await read(service.reply(id, { thread: writer.thread, chain, text: "Which documentation?" }, bridge.grant(writer.thread)));
    await read(service.act(id, { kind: "request_chain", chain, text: "Include the API documentation" }));
    await request("Keep this unrelated request pending");
    const before = await read(service.view(id));
    const only = { chain, seq: 3 };
    const action = { kind: "send_round" as const, operation:crypto.randomUUID(), batchToken: before.batchToken, only, plan: "Use the API names." };
    await read(service.act(id, action));
    await service.idle();
    const prompt = bridge.started.at(-1)!.message;
    expect(prompt).toContain("Include the API documentation");
    expect(prompt).not.toContain("Keep this unrelated request pending");
    await complete("invalid");
    await complete("invalid");
    const failed = await complete("invalid");
    expect(failed.batchPlanning).toMatchObject({ state: "failed", batch: action });
    await read(service.act(id, {...action,operation:crypto.randomUUID()}));
    await service.idle();
    expect(bridge.started.at(-1)!.message).toBe(prompt);
    const sent = await complete('{"groups":[["1.3"]],"conflicts":[]}');
    expect(sent.rounds.open.map(r => r.chain)).toEqual([4]);
  });

  it("keeps a failed selection pending and reattaches an accepted plan after restart", async () => {
    const { service, bridge, id, open, send, complete, request } = await pending();
    await send();
    await complete("invalid");
    await complete("invalid");
    const invalid = await complete('{"groups":[["1.1"]],"conflicts":[]}');
    expect(invalid.batchPlanning?.state).toBe("failed");
    expect(invalid.rounds.open).toHaveLength(3);
    bridge.startMode = "fail";
    await send();
    expect((await read(service.view(id))).batchPlanning?.state).toBe("failed");
    bridge.startMode = "deliver";
    await send();
    await request("Adjust the report title");
    await service.close();
    services.delete(service);
    const reopened = open();
    const after = await read(reopened.view(id));
    expect(after.batchPlanning?.state).toBe("planning");
    expect(after.rounds.open.map(r=>r.chain)).toEqual([4]);
    expect(after.coordination?.assignments ?? []).toEqual([]);
    expect(bridge.started.slice(1).every(s => s.agent?.access === "read-only")).toBe(true);
  });
});

describe("review-specific provider recovery", () => {
  it("applies the project choice to new handoffs only and keeps access pinned on each review", async () => {
    const { service, repo, id, view, bridge, open } = await writer("mine", terra);
    bridge.finish(bridge.started[0]!.thread);
    await service.pollAsks();
    const project = { id: view.project.id, path: repo.root, environment: null };
    expect((await read(service.repo(repo.root))).writerAccess).not.toBe("write");
    await read(service.saveProject({ ...project, writerAccess: "write" }));
    await service.close();
    const next = open();
    expect(next.projects()).toMatchObject({ data: [{ writerAccess: "write" }] });
    expect((await read(next.repo(repo.root))).writerAccess).toBe("write");
    expect((await read(next.view(id))).agent?.access).toBe("ask");
    expect(next.agentDefaults()).toMatchObject({ data: { access: "ask" } });
    const handoff = async (path: string, expected: string) => {
      const { review } = await read(next.createReview({ title: "From another tool", path, base: "main", tip: "feature", instructions: "Review the change." }));
      await next.idle();
      expect(bridge.started.at(-1)!.agent?.access).toBe(expected);
      bridge.finish(bridge.started.at(-1)!.thread);
      await next.pollAsks();
      return review;
    };
    const other = makeRepo();
    other.write("file", "first");
    other.commit("base");
    git(other.root, "switch", "-q", "-c", "feature");
    other.write("file", "second");
    other.commit("change");
    await handoff(other.root, "ask");
    await read(next.saveProject({ ...project, environment: { command: "npm start", previewUrl: "/" } }));
    const created = await handoff(repo.root, "write");
    await read(next.saveProject({ ...project, writerAccess: "ask" }));
    expect((await read(next.view(created))).agent?.access).toBe("write");
    await handoff(repo.root, "ask");
    await read(next.saveProject({ ...project, writerAccess: "auto" }));
    await handoff(repo.root, "ask");
  });

  it("rechecks the local Auto default before launch and remembers a project opt-out", async () => {
    const { service, bridge, repo, view, open } = await writer("mine", terra);
    bridge.finish(bridge.started[0]!.thread);
    await service.pollAsks();
    const project = { id: view.project.id, path: repo.root, environment: null };
    const input = { path: repo.root, base: "main", tip: "feature" };
    const { token } = await read(inspectPlan(input));
    const request = { input, title: "Next", token, choice: { kind: "skip" as const }, agent: terra,
      ownership: "mine" as const, autoApprove: "default" as const };
    expect((await read(service.repo(repo.root))).writerAccess).toBe("auto");
    await read(service.saveProject({ ...project, writerAccess: "ask" }));
    await service.close();
    const next = open();
    expect((await read(next.repo(repo.root))).writerAccess).toBe("ask");
    expect((await next.createPlan(request)).ok).toBe(false);
    expect(bridge.started).toHaveLength(1);
    await read(next.saveProject({ ...project, writerAccess: "auto" }));
    const { review } = await read(next.createPlan(request));
    await next.idle();
    expect((await read(next.view(review))).sessions![0]?.approvals?.enabled).toBe(true);
    expect(bridge.started[1]?.agent?.access).toBe("ask");
  });

  it("keeps peer reviews and explicit Ask first choices supervised in a trusted project", async () => {
    const { service, repo, view, bridge } = await writer("mine", terra);
    bridge.finish(bridge.started[0]!.thread);
    await service.pollAsks();
    await read(service.saveProject({ id: view.project.id, path: repo.root, environment: null, writerAccess: "write" }));
    const input = { path: repo.root, base: "main", tip: "feature" };
    const { token } = await read(inspectPlan(input));
    const request = { input, title: "Next", token, choice: { kind: "skip" as const, instructions: "" } };
    for (const [ownership, agent, expected] of [["peer", undefined, "ask"], ["mine", undefined, "write"], ["mine", terra, "ask"]] as const) {
      await read(service.createPlan({ ...request, ownership, agent }));
      await service.idle();
      expect(bridge.started.at(-1)!.agent?.access).toBe(expected);
      bridge.finish(bridge.started.at(-1)!.thread);
      await service.pollAsks();
    }
    expect(await service.createPlan({ ...request, ownership: "peer", agent: { ...terra, access: "write" } })).toMatchObject({ ok: false });
  });

  it("remembers provider defaults separately without changing an existing writer", async () => {
    const { service, id, open } = await writer("mine", terra);
    const codexDefault = { model: "codex-test", effort: "xhigh" };
    const claudeDefault = { model: "claude-test", effort: "max" };
    expect(service.setPrefs({ settings: { defaultProvider: "claudeAgent", codexDefault, claudeDefault } }).ok).toBe(true);
    await service.close();
    const reopened = open();
    expect(reopened.agentDefaults()).toEqual({ ok: true, data: { provider: "claudeAgent", ...claudeDefault, access: "ask" } });
    expect((await read(reopened.view(id))).agent).toEqual(terra);
    reopened.setPrefs({ settings: { claudeDefault: null } });
    expect(reopened.agentDefaults()).toMatchObject({ ok: true, data: { provider: "claudeAgent", model: "claude-opus-5-5" } });
    reopened.setPrefs({ settings: { defaultProvider: "codex" } });
    expect(reopened.agentDefaults()).toEqual({ ok: true, data: { provider: "codex", ...codexDefault, access: "ask" } });
    expect((await read(reopened.view(id))).agent).toEqual(terra);
  });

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
    await suggest({ provider: "codex", model: "gpt-6.3-astra", effort: "low" });
    reopened.setPrefs({ settings: { textProvider: "review" } });
    await suggest({ provider: "claudeAgent", model: "claude-opus-5-5", effort: "low" });
    reopened.setPrefs({ settings: { defaultProvider: "codex", claudeDefault: { model: "test-claude", effort: "max" } } });
    await suggest({ provider: "claudeAgent", model: "test-claude", effort: "max" });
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

describe("permissions for a running review writer", () => {
  async function fixture(autoApprove?: "once" | "default", agent = sonnet) {
    const app = await writer("mine", agent, autoApprove);
    const { bridge, id, service } = app;
    const thread = bridge.started[0]!.thread;
    bridge.run(thread);
    const run = (await read(bridge.activity(thread))).session!.activeRun!;
    const approvals: string[] = [];
    const activity = bridge.activity.bind(bridge);
    const control = bridge.control.bind(bridge);
    let pending: SessionRequest[] = [];
    const ask = (key: string, kind: SessionRequest["kind"] = "command", options?: Partial<SessionRequest>) => {
      pending = [{ id: key, kind, run, answerable: true, at: new Date().toISOString(), summary: "git diff", reason: null, questions: [], ...options }];
      bridge.request(thread, 1);
    };
    bridge.activity = async t => {
      const result = await activity(t);
      return result.ok && result.data.session ? { ok: true, data: {
        ...result.data, session: { ...result.data.session, requests: pending },
      } } : result;
    };
    bridge.control = async (t, input) => {
      if (input.action !== "approve_once") return control(t, input);
      approvals.push(input.request);
      pending = [];
      bridge.request(thread, 0);
      return { ok: true, data: { ...input, status: "recorded" } };
    };
    const policy = async (app = service) => (await read(app.view(id))).sessions![0]!.approvals!;
    return { ...app, thread, run, approvals, ask, policy };
  }

  it("allows the pending tool immediately, switches back without a restart, and rejects stale windows", async () => {
    const { id, service, bridge, policy, ask, approvals, thread } = await fixture();
    ask("first");
    await service.pollAsks();
    expect(approvals).toEqual([]);
    const off = await policy();
    expect(off.enabled).toBe(false);
    const enable = { key: off.key, token: off.token, enabled: true };
    await read(service.writerApprovals(id, enable));
    expect(approvals).toEqual(["first"]);
    const on = await policy();
    expect(on.enabled).toBe(true);
    expect((await service.writerApprovals(id, enable)).ok).toBe(false);
    ask("later", "file_change");
    await service.pollAsks();
    expect(approvals).toEqual(["first", "later"]);
    const view = await read(service.view(id));
    expect(view.sessions![0]!.controls![0]).toMatchObject({ automatic: true, outcome: "recorded", kind: "file_change" });
    expect(view.agentSetup?.blocked).toBeTruthy();
    await read(service.writerApprovals(id, { ...on, enabled: false }));
    ask("manual");
    await service.pollAsks();
    expect(approvals).toEqual(["first", "later"]);
    expect((await service.writerApprovals(id, enable)).ok).toBe(false);
    expect(bridge.started).toHaveLength(1);
    expect(bridge.sent).toHaveLength(0);
    bridge.finish(thread);
    bridge.request(thread, 0);
    await service.pollAsks();
    expect(await policy()).toBeUndefined();
  });

  it("defaults to scoped Auto while leaving questions, unknown grants and mismatched requests alone", async () => {
    const { service, ask, approvals, bridge, thread, policy } = await fixture("default", terra);
    expect((await policy()).enabled).toBe(true);
    expect(bridge.started[0]!.agent!.access).toBe("ask");
    for (const kind of ["question", "other", "permission"] as const) {
      ask(kind, kind);
      await service.pollAsks();
    }
    ask("different", "command", { run: "other" });
    await service.pollAsks();
    ask("unnamed", "command", { run: null });
    await service.pollAsks();
    ask("withdrawn", "command", { answerable: false });
    await service.pollAsks();
    expect(approvals).toEqual([]);
    ask("read", "file_read");
    await service.pollAsks();
    expect(approvals).toEqual(["read"]);
    bridge.begin(thread, "another");
    ask("next", "command", { run: "another" });
    await service.pollAsks();
    expect(approvals).toEqual(["read"]);
  });

  it("drops an in-flight automatic check when a second window switches back to Ask first", async () => {
    const { service, id, bridge, policy, approvals, ask } = await fixture("once");
    const enabled = await policy();
    ask("racing");
    const activity = bridge.activity.bind(bridge);
    let entered!: () => void, release!: () => void;
    const reading = new Promise<void>(resolve => { entered = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    bridge.activity = async thread => {
      const read = await activity(thread);
      entered();
      await resume;
      return read;
    };
    const checking = service.pollAsks();
    await reading;
    await read(service.writerApprovals(id, { ...enabled, enabled: false }));
    release();
    await checking;
    expect(approvals).toEqual([]);
  });

  it("keeps a grant for the exact same run after restart and never replays an uncertain approval", async () => {
    const { service, open, bridge, policy, ask } = await fixture("once");
    const calls: string[] = [];
    bridge.control = async () => {
      calls.push("attempt");
      return { ok: false, error: { code: "unavailable", message: "lost acknowledgement" } };
    };
    await service.close();
    const next = open();
    ask("uncertain");
    await next.pollAsks();
    await next.pollAsks();
    expect(calls).toHaveLength(1);
    expect(await policy(next)).toMatchObject({ enabled: false, paused: true });
    await next.close();
    const restarted = open();
    await restarted.pollAsks();
    expect(calls).toHaveLength(1);
  });

  it("cannot enable Auto for a peer review or a full-access process", async () => {
    for (const ownership of ["peer", "mine"] as const) {
      const { service, id, view, repo } = await writer(ownership, ownership === "peer" ? sonnet : { ...terra, access: "write" });
      const session = view.sessions![0]!;
      expect(session.approvals).toBeUndefined();
      expect((await service.writerApprovals(id, { key: session.key, token: view.agentSetup!.token, enabled: true })).ok).toBe(false);
      const input = { path: repo.root, base: "main", tip: "feature" };
      const plan = await read(inspectPlan(input));
      expect((await service.createPlan({ input, title: "Bad grant", choice: { kind: "skip" }, token: plan.token,
        ownership, agent: view.agent!, autoApprove: "once" })).ok).toBe(false);
    }
  });
});
