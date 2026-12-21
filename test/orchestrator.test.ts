import { describe, expect, it } from "vitest";
import { parseRouting, planningInput, routingPrompt, routingCurrent } from "../src/core/coordination/orchestrator";
import { uiPrefsPatch } from "../src/core/prefs";
import { plan } from "../src/core/coordination/plan";
import type { PlannedRequest } from "../src/core/coordination/types";
import type { ChainN, ReviewId } from "../src/core/types";

const review = "r_batch" as ReviewId;
function request(chain: number, seq = 1, text = "Update the report"): PlannedRequest {
  return { review, chain: chain as ChainN, seq, text, anchor: { kind: "review" }, files: null };
}
const outgoing = [request(1), request(1, 2), request(2)];
const open = [request(4)];
const input = planningInput(review, outgoing, open);

describe("review orchestrator protocol", () => {
  it("rejects instructions, missing or repeated requests, split comments and reassignment of open work", () => {
    const complete = [["1.1", "1.2"], ["2.1"]];
    for (const groups of [[], [["1.1"]], [...complete, ["1.2"]], [...complete, ["4.1"]], [["1.1"], ["1.2", "2.1"]]])
      expect(parseRouting(JSON.stringify({ groups, conflicts: [] }), input, review)).toBeNull();
    for (const conflict of [{ a: "4.1", b: "1.1" }, { a: "1.1", b: "1.1" }, { a: "1.1", b: "10.1" }])
      expect(parseRouting(JSON.stringify({ groups: complete, conflicts: [{ ...conflict, why: "Incompatible." }] }), input, review)).toBeNull();
    expect(parseRouting(JSON.stringify({ groups: complete, conflicts: [], command: "do more" }), input, review)).toBeNull();
    expect(parseRouting("looks good", input, review)).toBeNull();
  });

  it("accepts only unrelated departures while a plan is pending", () => {
    const route = (extra = {}) => parseRouting(JSON.stringify({groups,conflicts:[],...extra}), input, review)!;
    const smaller = planningInput(review,outgoing,[]);
    expect(routingCurrent(review,route(),smaller)).toBe(true);
    expect(routingCurrent(review,route(),planningInput(review,outgoing,[...open,request(5)]))).toBe(false);
    expect(routingCurrent(review,route(),planningInput(review,[request(1,1,"Changed")],[]))).toBe(false);
    expect(routingCurrent(review,route({conflicts:[{a:"1.1",b:"4.1",why:"Incompatible."}]}),smaller)).toBe(false);
    expect(routingCurrent(review,route({dependencies:[{after:"2.1",before:"4.1"}]}),smaller)).toBe(false);
  });

  const low = { provider: "codex", model: "test", effort: "low" } as const;
  const high = { ...low, effort: "high" };
  const groups = [["1.1", "1.2"], ["2.1"]];
  it("accepts only one allowed writer id per group and pins the exact reasoning level", () => {
    const batch = planningInput(review, outgoing, open, { allowedWriters: [low, high] });
    const route = (writers: unknown) => parseRouting(JSON.stringify({ groups, writers, conflicts: [] }), batch, review);
    for (const bad of [undefined, [], ["w1"], ["w1", "low"], ["w1", "w3"], ["w1", "w2", "w2"], [low, high]])
      expect(route(bad)).toBeNull();
    expect([...route(["w2", "w1"])!.writers]).toEqual([["1.1", high], ["1.2", high], ["2.1", low]]);
    expect(route(["w2", "w2"])!.writers.get("2.1")).toEqual(high);
    expect(batch.snapshot).not.toBe(planningInput(review, outgoing, open, { allowedWriters: [high, low] }).snapshot);
  });

  it("separates model preferences from the batch plan and omits them when there is no choice", () => {
    const modelGuidance = "- Use High for UI changes.\n- Use Low for copy edits.";
    const batch = (allowedWriters: readonly (typeof low | typeof high)[]) =>
      planningInput(review, outgoing, open, { allowedWriters, modelGuidance });
    for (const one of [batch([]), batch([high])])
      expect(routingPrompt("Report", one)).not.toContain("UI changes");
    const many = batch([low, high]);
    const prompt = routingPrompt("Report", many, "Preserve existing behaviour.");
    expect(JSON.parse(prompt.split("\n").at(-1)!)).toMatchObject({ modelGuidance, guidance: "Preserve existing behaviour." });
    expect(many.snapshot).not.toBe(planningInput(review, outgoing, open, { allowedWriters: [low, high] }).snapshot);
    expect(parseRouting(JSON.stringify({ groups, writers: ["w1", "w4"], conflicts: [] }), many, review)).toBeNull();
  });

  it("applies a single allowed writer locally and otherwise follows the review writer", () => {
    const pinned = planningInput(review, outgoing, open, { allowedWriters: [high] });
    const response = JSON.stringify({ groups, conflicts: [] });
    expect([...parseRouting(response, pinned, review)!.writers.values()]).toEqual([high, high, high]);
    expect(parseRouting(response, input, review)!.writers.size).toBe(0);
    expect(parseRouting(JSON.stringify({ groups, conflicts: [], writers: ["w1", "w1"] }), input, review)).toBeNull();
  });

  it("accepts distinct exact choices or reset and rejects duplicates, malformed ids and access overrides", () => {
    const valid = (allowedWriters: unknown) => uiPrefsPatch.safeParse({ settings: { allowedWriters } }).success;
    expect(valid([low, high])).toBe(true);
    expect(valid(null)).toBe(true);
    for (const bad of [[], [low, low], [{ ...high, effort: "" }], [{ ...low, access: "full" }], [{ ...low, provider: "other" }]])
      expect(valid(bad)).toBe(false);
  });

  it("bounds the size of a group without separating entries from a long conversation", () => {
    for (const same of [false, true]) {
      const many = Array.from({ length: 7 }, (_, i) => same ? request(1, i + 1) : request(i + 1));
      const batch = planningInput(review, many, []);
      const text = JSON.stringify({ groups: [batch.requests.map(r => r.id)], conflicts: [] });
      expect(!!parseRouting(text, batch, review)).toBe(same);
    }
  });

  it("exposes only the outgoing entry, review metadata and existing work of this review", () => {
    const privateText = "this should never be shared";
    const entry = { ...request(1), notes: privateText, draft: privateText, attachments: [privateText], chat: privateText };
    const existing = { ...request(2, 1, privateText), review: "other" as ReviewId };
    const batch = planningInput(review, [entry], [...open, existing]);
    const prompt = routingPrompt("Report", batch, "Start with the totals.");
    expect(prompt).not.toContain(privateText);
    expect(prompt).toContain("Start with the totals.");
    expect(batch.work.map(r => r.id)).toEqual(["4.1"]);
    expect(batch.snapshot).not.toBe(planningInput(review, [entry], []).snapshot);
    expect(batch.snapshot).not.toBe(planningInput(review, [request(1, 1, "Change the report")], open).snapshot);
  });

  it("retains local conflict checks and isolates unblocked work even when the model groups everything together", () => {
    const batch = [request(1, 1, "Keep the constant exported"), request(2, 1, "Remove the constant"), request(3, 1, "Write a test")];
    const routing = parseRouting('{"groups":[["1.1","2.1","3.1"]],"conflicts":[]}', planningInput(review, batch, []), review);
    expect(routing).toBeTruthy();
    const groups = plan(batch, [], routing!).groups;
    expect(groups.find(g => g.conflicts.length)?.requests.map(r => r.chain)).toEqual([1, 2]);
    expect(groups.find(g => !g.conflicts.length)?.requests.map(r => r.chain)).toEqual([3]);
  });
});
