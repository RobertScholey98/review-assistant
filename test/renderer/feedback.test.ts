import { describe, expect, it, vi } from "vitest";
import { routeWords } from "../../src/core/learning/intent";
import type { ChainEntry, ChainN, ItemId, ReviewView } from "../../src/core/types";
import { clarificationPair, converse, entryLabel, exactQuestions, outcome, seenIn, type Context } from "../../src/renderer/feedback/conversation";

const n = 3 as ChainN;
const text = "Fix the empty path";
const request: ChainEntry = { kind: "request", text, round: null, at: "", seq: 5 };
const ask: ChainEntry = { kind: "ask", text: "Why?", delivery: { state: "sent", at: "" }, at: "", seq: 1 };
const answer: ChainEntry = { kind: "reply", by: { kind: "ask" }, text: "Details", at: "", seq: 4 };
function view(entries: ChainEntry[] = []): ReviewView {
  return {
    review: { id: "example", settledAt: null }, ownership: "mine", privateRuntime: true, git: { kind: "ok", tipSha: "tip", mergeBase: "merge" },
    chains: [], itemChains: [{ n, entries }], rounds: { open: entries.length ? [{ chain: n }] : [] },
  } as unknown as ReviewView;
}

function context(fresh = view([request])) {
  const tell = vi.fn<Context["tell"]>().mockResolvedValue(null);
  const api = {
    converse: vi.fn<Context["api"]["converse"]>().mockImplementation(async (_, input) =>
      ({ ok: true, data: { chain: n, route: routeWords(input.text, input.access, "chain" in input) } })),
    view: vi.fn<Context["api"]["view"]>().mockResolvedValue({ ok: true, data: fresh }),
  };
  return { review: view(), api, tell, refresh: vi.fn(), showNotice: vi.fn() };
}

describe("private comments", () => {
  it("keeps automatic routing private on the existing conversation", async () => {
    const host = context();
    await converse(host, n, text, { access: "auto", now: true });
    expect(host.api.converse).toHaveBeenCalledWith("example", { text, chain: n, access: "auto" });
    expect(host.tell).not.toHaveBeenCalled();
  });
  it("saves the actual comparison and untrimmed selection with the first message", async () => {
    const host = context();
    const about = { kind: "section", item: "cache" as ItemId, section: "summary", quote: "  the cache  " } as const;
    await converse(host, about, text, { access: "change", now: false, seen: seenIn(host.review) });
    expect(host.api.converse).toHaveBeenCalledWith("example", { text, about, access: "change", now:false, operation:expect.any(String),seen: { tip: "tip", base: "merge" } });
    expect(host.tell).not.toHaveBeenCalled();
  });
  it("never sends a batch that grew, even within one chain", async () => {
    const host = context(view([request, { ...request, seq: 6 }]));
    await converse(host, n, text, { access: "change", now: true });
    expect(host.tell).not.toHaveBeenCalled();
    expect(host.api.view).not.toHaveBeenCalled();
    expect(host.api.converse).toHaveBeenCalledExactlyOnceWith("example",{text,chain:n,access:"change",now:true,operation:expect.any(String)});
  });
  it("uses the draft's submission key after disconnect and another key for a later identical message",async()=>{
    const host=context();
    const intent={access:"change" as const,now:true,operation:crypto.randomUUID()};
    host.api.converse.mockResolvedValueOnce({ok:false,error:{code:"unavailable",message:"Disconnected"}});
    expect(await converse(host,n,text,intent)).toHaveProperty("refused");
    await converse(host,n,text,intent);
    await converse(host,n,text,{access:"change",now:false});
    const submits=host.api.converse.mock.calls.map(([,input])=>input);
    expect(submits[0]).toEqual(submits[1]);
    expect(submits[2]?.operation).not.toBe(intent.operation);
    expect(submits[2]?.now).toBe(false);
    expect(host.tell).not.toHaveBeenCalled();
  });
  it("never requests changes for a peer or a read-only message", async () => {
    for (const peer of [true, false]) {
      const host = context();
      if (peer) host.review = { ...host.review, ownership: "peer" };
      await converse(host, n, text, { access: peer ? "change" : "read-only", now: true });
      expect(host.api.converse).toHaveBeenCalledWith("example", { text, chain: n, access: "read-only" });
      expect(host.tell).not.toHaveBeenCalled();
    }
  });
  it("keeps unclear messages read-only", async () => {
    const host = context();
    await converse(host, n, "Could you fix this?", { access: "auto", now: true });
    expect(host.showNotice).toHaveBeenCalledWith(expect.objectContaining({ title: "Clarifying your comment" }));
    expect(host.tell).not.toHaveBeenCalled();
  });
  it("links the exact questions, ignoring intervening words", () => {
    const entries = [ask, { ...ask, seq: 2 }, { ...ask, seq: 3 }, answer];
    const details = { entries, ask: { status: { kind: "answered" as const }, link: null, answers: { 4: [1, 3] } } };
    expect(exactQuestions(answer, details).map((e) => e.seq)).toEqual([1, 3]);
    expect(outcome({ ...details, state: "waiting" })).toBe("Answered privately");
    expect(outcome({ ...details, state: "waiting", entries: [...entries, request] })).toBe("Pending review");
  });
});

describe("clarifications", () => {
  const other = { ...ask, seq: 2, text: "Which file?" };
  const prompt = { ...answer, seq: 3, text: "Should I change it?" };
  const running = {
    state: "working" as const, entries: [ask, other, prompt],
    ask: { status: { kind: "working" as const, since: "" }, link: null, clarifying: [1],
      answers: { 3: [1] }, clarification: { question: 1, reply: 3 } },
  };
  it("keeps the decision anchored while the next ordinary question is pending and after its answer", () => {
    const answered = { ...running, state: "waiting" as const, entries: [...running.entries, answer],
      ask: { ...running.ask, status: { kind: "answered" as const }, answers: { 3: [1], 4: [2] } } };
    for (const chain of [running, answered]) {
      expect(outcome(chain)).toBe("Needs your reply");
      expect(clarificationPair(chain)).toEqual({ question: ask, reply: prompt, seq: 3 });
      expect(entryLabel(prompt, chain)).toBe("Clarification");
      expect(entryLabel(answer, chain)).toBe("Read-only answer");
    }
    expect(exactQuestions(prompt, { ...running, ask: { ...running.ask, answers: undefined } })).toEqual([ask]);
  });
  it("labels a complete answer to an ambiguous comment as an answer", () => {
    const explained = { ...running, ask: { ...running.ask, clarification: undefined, clarificationReplies: [] } };
    expect(entryLabel(prompt, explained)).toBe("Read-only answer");
    expect(clarificationPair(explained)).toBeUndefined();
  });
  it("uses historical routing only for labels after a reply or dismissal", () => {
    const resolved = { ...running, state: "approved" as const, ask: { ...running.ask, clarification: undefined } };
    expect(clarificationPair(resolved)).toBeUndefined();
    expect(entryLabel(prompt, resolved)).toBe("Clarification");
    expect(outcome(resolved)).toBe("Resolved");
    const followUp = { ...resolved, state: "open" as const, entries: [...resolved.entries, request] };
    expect(outcome(followUp)).toBe("Pending review");
    expect(clarificationPair(followUp)).toBeUndefined();
  });
});
