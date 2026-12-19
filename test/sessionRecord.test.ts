import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { savedModels } from "../src/core/bridge/modelCache";
import { checkModel } from "../src/core/bridge/models";
import { accepted, fromActivity, fromStatus, gone, readStored } from "../src/core/bridge/record";
import type { ControllableActivity, SessionRun, SessionState } from "../src/core/bridge/session";
import type { ThreadStatus } from "../src/core/types";
import { disposeTemps, tempDir } from "./helpers";

afterAll(disposeTemps);

const AT = "2026-12-16T10:00:00.000Z";
const status = (change: Partial<ThreadStatus> = {}): ThreadStatus => ({ status: "completed", activeRunId: null, latestRunId: "a", pending: 0, link: null, worktreePath: null, ...change });
const run = (id: string, word: string, answer: string | null = null): SessionRun => ({ id, status: word, reroutedTo: null, answer });
const read = (session: Partial<SessionState>, change: Partial<ControllableActivity> = {}): ControllableActivity => ({
  thread: { status: "completed", model: "example", providerInstanceId: "codex", pendingRequestCount: 0 }, messages: [{ role: "assistant", text: "private words" }], error: null,
  session: { agent: { provider: "codex", model: "example", effort: "low", access: "ask", runtimeMode: "approval-required" }, activeRun: null, runs: [], requests: [], events: [], ...session }, ...change,
});
const start = accepted("a", AT, "unread");

describe("what is kept of a session", () => {
  it("takes an end from the very run, and not from a newer one", () => {
    expect(fromStatus(start, status(), "finished", "a", AT).run).toMatchObject({ id: "a", outcome: "completed" });
    expect(fromStatus(start, status({ latestRunId: "b" }), "finished", "a", AT).run).toMatchObject({ id: "a", outcome: "unknown" });
    expect(fromActivity(start, read({ runs: [run("b", "completed", "later"), run("a", "failed")] }), "a", AT)).toMatchObject({ state: "finished", run: { id: "a", outcome: "failed", answered: false } });
  });

  it.each([
    ["still works in another run that carried on", read({ activeRun: "b", runs: [run("b", "running"), run("a", "cancelled")] }), { state: "working", run: { id: "b", outcome: "open" } }],
    ["was cancelled and may be carried on", read({ runs: [run("a", "cancelled")] }), { state: "unconfirmed", run: { id: "a", outcome: "cancelled" } }],
    ["no longer lists the run", read({ runs: [run("z", "completed")] }), { state: "unconfirmed", run: { id: "a" } }],
    ["works in the background", read({ runs: [run("a", "completed", "x")] }, { thread: { status: "waiting", model: "m", providerInstanceId: "codex", pendingRequestCount: 0 } }), { state: "working" }],
    ["answers with messages alone", { ...read({}), session: undefined }, { state: "working", activity: "limited" }],
  ])("doesn't say finished of a session that %s", (_, activity, expected) => {
    expect(fromActivity(start, activity, "a", AT)).toMatchObject(expected);
  });

  it("holds at most eight events of the run, and no text, request or credential", () => {
    const events = Array.from({ length: 50 }, (_, i) => ({ id: `item-${i}`, position: i, run: i < 45 ? "a" : "other", kind: "command" as const, status: "completed", at: AT }));
    const record = fromActivity(start, read({
      runs: [run("a", "failed")], events,
      requests: [{ id: "secret-request", run: "a", kind: "command", at: AT, answerable: true, summary: "rm private", reason: null, questions: [] }],
    }, { error: `refused sk-ant-${"a1".repeat(12)} ${"x".repeat(2000)}` }), "a", AT);
    expect(record.events.map((e) => e.position)).toEqual([37, 38, 39, 40, 41, 42, 43, 44]);
    expect(record.error).toContain("refused [hidden]");
    expect(JSON.stringify(record)).not.toMatch(/sk-ant|private words|rm private|secret-request|item-/);
    expect(JSON.stringify(record).length).toBeLessThan(2000);
    expect(readStored({ for: "a", record })).toEqual({ for: "a", record });
  });

  it("drops a record it can't read and keeps a confirmed end when the session is gone", () => {
    expect(readStored({ for: "a", record: { ...start, command: "rm" } })).toBeNull();
    expect(readStored(null)).toBeNull();
    const finished = fromStatus(start, status(), "finished", "a", AT);
    expect(gone(finished)).toEqual(finished);
    expect(gone(start).state).toBe("unconfirmed");
  });
});

describe("the models a provider lists", () => {
  const model = (slug: string, more: object = {}) => ({ slug, name: slug.toUpperCase(), isCustom: false, capabilities: null, ...more });
  function saved(change: object = {}) {
    const home = tempDir("review-models-");
    mkdirSync(join(home, "caches"));
    writeFileSync(join(home, "caches", "codex.json"), JSON.stringify({
      instanceId: "codex", driver: "codex", enabled: true, installed: true, status: "ready", auth: { status: "authenticated", email: "someone@example.com" }, checkedAt: AT,
      models: [model("gpt-6.1-terra", { isDefault: true }), model("gpt-6.1-sol"), model("gpt-5.5", { isLegacy: true, aliases: ["five"] }), model("--flag")], ...change,
    }));
    return savedModels(home, "codex", Date.parse(AT) - 1);
  }

  it("reads ids and titles alone, and leaves out a name that could pass for a flag", () => {
    const list = saved();
    expect(list).toMatchObject({ source: "live", checkedAt: AT, problem: null, complete: true });
    expect(list.models.map((m) => [m.id, m.title, m.isDefault, m.legacy])).toEqual([["gpt-6.1-terra", "GPT-6.1-TERRA", true, false], ["gpt-6.1-sol", "GPT-6.1-SOL", false, false], ["gpt-5.5", "GPT-5.5", false, true]]);
    expect(JSON.stringify(list)).not.toContain("someone@");
  });

  it.each([
    [{ installed: false }, { problem: "not_installed", complete: false, models: [] }],
    [{ auth: { status: "unauthenticated" } }, { problem: "signed_out", complete: false }],
    [{ enabled: false }, { problem: "disabled" }],
    [{ status: "error", modelsRetained: true }, { problem: "check_failed", complete: false }],
    [{ modelsIncomplete: true }, { problem: null, complete: false }],
    [{ instanceId: "other" }, { source: "none", checkedAt: null, models: [] }],
    [{ models: "none" }, { source: "none", models: [] }],
  ])("says what %o leaves unknown", (change, expected) => {
    expect(saved(change)).toMatchObject(expected);
  });

  it("tells a listed name, a likely typo and one it can't judge apart", () => {
    const list = saved();
    expect(checkModel(list, " gpt-6.1-terra ")).toEqual({ kind: "listed" });
    expect(checkModel(list, "FIVE")).toEqual({ kind: "listed" });
    expect(checkModel(list, "gpt-6.1-tera")).toEqual({ kind: "unlisted", suggestions: ["gpt-6.1-terra"] });
    expect(checkModel(list, "my-own-model")).toEqual({ kind: "unlisted", suggestions: [] });
    for (const unknown of [undefined, saved({ installed: false })]) expect(checkModel(unknown, "gpt-6.1-tera")).toEqual({ kind: "unknown" });
    expect(checkModel(saved({ modelsIncomplete: true }), "my-own-model")).toEqual({ kind: "unknown" });
    expect(checkModel(list, "")).toEqual({ kind: "unknown" });
  });
});
