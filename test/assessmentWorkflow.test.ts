import { createHash } from "node:crypto";
import { inventoryRules, comparisonRules, editorRules } from "../src/core/assessment/lab/instructions";
import { describe, expect, it } from "vitest";
import { prepareReading, replay, type Receipts } from "../src/core/assessment/lab/workflow";
import type { Snapshot } from "../src/core/assessment/evidence";

const snapshot: Snapshot = {
  git: { kind: "ok", baseSha: "a".repeat(40), mergeBase: "a".repeat(40), tipSha: "b".repeat(40) },
  files: [
    {
      path: "list.ts",
      patch: "+const count = 1;",
      blocks: [{ id: "b-one", boundary: 0, before: null, after: { first: 1, last: 1 } }],
    },
  ],
  requests: [],
  limitations: [],
};
const guide = JSON.stringify({ items: [{ title: "Show count", summary: "List size on screen", evidence: ["b-one"] }] });
const effects = ["one", "two"].map((id) => ({
  id,
  kind: "behaviour",
  requests: [],
  reason: "Observation " + id,
  evidence: ["b-one"],
}));
const inventory = JSON.stringify({ effects, requests: [], unchecked: [] });
const link = ["support", "direct", "*", ["i1"], "Show count", null, "The number supplies the count on screen."];
const gap = ["behaviour", "unexplained", "*", [], null, "Count threshold", "The threshold is absent."];
const comparison = { effects: { one: [link, gap], two: [link] }, items: { i1: ["supported", ["b-one"], "The count is shown."] } };
const card = { refs: [2], reason: "Check the minimum threshold." };
const cards = JSON.stringify({ cards: [card] });
function records(c = JSON.stringify(comparison), e = cards) {
  const saved: Receipts = {};
  for (const text of [inventory, c, e]) {
    const next = replay(snapshot, guide, saved).next;
    if (!next) break;
    saved[next.stage] = { pin: next.pin, text, stop: "end_turn", turns: 1 };
  }
  return saved;
}
const run = (saved: Receipts) => replay(snapshot, guide, saved);

describe("offline assessor", () => {
  it("keeps guide text out of the first reading and priority labels out of editorial evidence", () => {
    const job = prepareReading(snapshot);
    expect(job.prompt).not.toContain("Show count");
    const saved = records();
    expect(run({ inventory: saved.inventory }).next?.prompt).toContain("Show count");
    expect(run({ ...saved, editor: undefined }).next?.prompt).not.toContain('"priority":');
    expect(run(saved)).toMatchObject({
      run: "complete",
      counts: { gaps: 1, warnings: 1 },
      shown: [{ subjects: ["edit/one/2"], evidence: ["b-one"] }],
    });
  });
  it("rechecks the prompt and answer chain before reusing any downstream work", () => {
    const saved = records();
    const changed = { ...snapshot, git: { ...snapshot.git, tipSha: "c".repeat(40) } };
    expect(replay(changed, guide, saved).issues).toContain("Stale inventory");
    const moved = replay(snapshot, guide.replace("Show count", "Hide count"), saved);
    expect(moved.issues).toContain("Stale comparison");
    expect(moved.first.reading.effects).toEqual(effects);
    for (const [key, issue] of [
      ["inventory", "Stale comparison"],
      ["comparison", "Stale editor"],
    ] as const) {
      const copy = structuredClone(saved);
      copy[key]!.text += " ";
      const x = run(copy);
      expect(x.issues).toContain(issue);
      expect(x.shown).toEqual([]);
      expect(x.next).toBeUndefined();
    }
  });
  it("leaves missing or invalid guide and comparison visibly incomplete", () => {
    const saved = records();
    expect(replay(snapshot, "{", saved)).toMatchObject({ first: { reading: { effects } }, run: "partial", shown: [] });
    const r = run({ inventory: saved.inventory });
    expect(r.next?.stage).toBe("comparison");
    expect(r.ledger.unverified).toEqual(effects);
    for (const bad of ["", "{}", '{"effects":', '{"effects":{},"items":{},"items":{}}']) {
      const failed = run(records(bad));
      expect(failed.ledger.unverified).toEqual(effects);
      expect(failed.next).toBeUndefined();
      expect(failed.run).toBe("partial");
    }
  });
  it("keeps surviving notes but marks shared evidence unread on inventory damage", () => {
    const rec = records();
    rec.inventory!.text = inventory.replace('"id":"two"', '"id":2');
    expect(run(rec)).toMatchObject({
      run: "unavailable",
      first: { unread: ["b-one"], reading: { effects: [effects[0]] } },
      shown: [],
    });
  });
  it("keeps independently valid gaps at original addresses, withholds broken links and offers a partial editorial input", () => {
    const broken = JSON.stringify(comparison).replace('"Show count"', '"invented phrase"');
    const saved = records(broken, JSON.stringify({ cards: [{ ...card, refs: [1] }] }));
    const r = run(saved);
    expect(r.run).toBe("partial");
    expect(r.ledger.gaps.map((x) => x.subject)).toEqual(["edit/one/2"]);
    expect(r.ledger.unverified).toEqual([effects[0]]);
    expect(r.ledger.links.map((x) => x.subject)).toEqual(["edit/two/1"]);
    expect(r.shown[0]?.subjects).toEqual(["edit/one/2"]);
    expect(run({ ...saved, editor: undefined }).next?.prompt).toContain("partial working list");
    expect(run({ ...saved, editor: records().editor }).shown).toEqual([]);
  });
  it("isolates duplicate escaped IDs and unsupported citations", () => {
    const text = JSON.stringify(comparison);
    for (const bad of [
      text.replace('"two":', '"t\\u0077o":[],"two":'),
      text.replace('"two":[["support","direct","*"', '"two":[["support","direct",[2]'),
    ]) {
      const r = run(records(bad));
      expect(r.ledger.unverified).toEqual([effects[1]]);
      expect(r.ledger.gaps).toHaveLength(1);
    }
    const r = run(records(text.replace('"i1":', '"i\\u0031":[],"i1":')));
    expect(r.claims[0]?.verdict).toBeNull();
    expect(r.ledger.gaps).toHaveLength(1);
    expect(r.run).toBe("partial");
  });
  it("keeps claim disagreements inspectable even when no card selects them", () => {
    const c = JSON.stringify(comparison).replace('"supported"', '"unsupported"');
    const r = run(records(c, '{"cards":[]}'));
    expect(r.disputed).toMatchObject([{ id: "i1", selected: false }]);
    expect(r.shown).toEqual([]);
    expect(r.counts.disputes).toBe(1);
  });
  it("separates evidence limits, missing editor and deliberate silence", () => {
    const c = JSON.stringify({ ...comparison, effects: { one: [link], two: [link] } });
    const saved = records(c, '{"cards":[]}');
    expect(run(saved)).toMatchObject({ run: "complete", limited: false, counts: { gaps: 0, warnings: 0, linked: 2 } });
    expect(run({ ...saved, editor: undefined })).toMatchObject({
      run: "partial",

      next: { stage: "editor" },
    });
    const limited = { ...snapshot, limitations: ["Context omitted"] };
    const copy: Receipts = {};
    for (const text of [inventory, c, '{"cards":[]}']) {
      const job = replay(limited, guide, copy).next!;
      copy[job.stage] = { pin: job.pin, text, stop: "end_turn", turns: 1 };
    }
    expect(replay(limited, guide, copy)).toMatchObject({ run: "complete", limited: true, counts: { linked: 2 } });
  });
  it("keeps valid warnings on either side of a damaged one", () => {
    for (const bad of [{ ...card, reason: "x".repeat(1201) }, { ...card, refs: [1, 2, 7] }, null]) {
      for (const pair of [
        [bad, card],
        [card, bad],
      ]) {
        expect(run(records(undefined, JSON.stringify({ cards: pair })))).toMatchObject({
          run: "partial",
          shown: [{ reason: card.reason }],
        });
      }
    }
    for (const n of [700, 701, 1200]) {
      const reason = "🌊".repeat(n);
      expect(run(records(undefined, JSON.stringify({ cards: [{ ...card, reason }] }))).shown).toMatchObject([
        { reason, overTarget: n > 700 },
      ]);
    }
  });
});

it("rejects writer data in the first snapshot, repeated IDs and withheld files", () => {
  const file = snapshot.files[0]!;
  const account = { ...snapshot, report: "private" };
  const extras = { ...file, source: { id: "s-one", text: "context", title: "private" } };
  expect(() => prepareReading(account)).toThrow();
  for (const f of [extras, { ...file, path: ".env" }, { ...file, source: { id: "b-one", text: "context" } }])
    expect(() => prepareReading({ ...snapshot, files: [f] })).toThrow();
});

describe("partial evidence and interrupted stages", () => {
  const extended: Snapshot = {
    ...snapshot,
    files: [
      ...snapshot.files,
      {
        path: "count.ts",
        patch: "+limit(5)",
        source: { id: "s-two", text: "limit(5)" },
        blocks: [{ id: "b-two", before: null, after: { first: 1, last: 1 }, boundary: 0 }],
      },
    ],
  };
  const items = JSON.stringify({
    items: [...JSON.parse(guide).items, { title: "Change limiter", summary: "Use a cap", evidence: ["b-two"] }],
  });
  const first = { ...JSON.parse(inventory), effects: [{ ...effects[0], evidence: ["b-one", "b-two", "s-two"] }, effects[1]] };
  const valid = { ...comparison, items: { ...comparison.items, i2: ["supported", ["b-two"], "A cap was introduced."] } };
  const evaluate = (verdict: unknown, reading = first) => {
    const saved: Receipts = {};
    for (const data of [reading, verdict, { cards: [] }]) {
      const job = replay(extended, items, saved).next;
      if (!job) break;
      saved[job.stage] = { pin: job.pin, text: JSON.stringify(data), turns: 1, stop: "end_turn" };
    }
    return replay(extended, items, saved);
  };
  const changed = (part: unknown[]) => ({ ...valid, effects: { ...valid.effects, one: [part] } });
  it("requires every original citation, a change in every part, and an exact quote from the named item", () => {
    expect(evaluate(valid).run).toBe("complete");
    for (const [index, invalid] of [
      [2, [1]],
      [2, [1, 2]],
      [2, ["s-two"]],
      [2, [1, 2, 3, 3]],
      [4, "Use a cap"],
      [3, ["i2"]],
    ] as const) {
      const row = [...link] as unknown[];
      row[index] = invalid;
      const r = evaluate(changed(row));
      expect(r.ledger.unverified.map((e) => e.id)).toEqual(["one"]);
      expect(r.ledger.links.map((e) => e.subject)).toEqual(["edit/two/1"]);
    }
  });
  it("withholds links in a damaged effect while preserving valid gaps and original positions", () => {
    const broken = [...gap];
    broken[5] = null;
    const x = evaluate({ ...valid, effects: { ...valid.effects, one: [link, broken, gap] } });
    expect(x.ledger.links.map((e) => e.subject)).toEqual(["edit/two/1"]);
    expect(x.ledger.gaps.map((e) => e.subject)).toEqual(["edit/one/3"]);
    expect(x.counts.unverified).toBe(1);
  });
  it("rejects unknown effects and a supported claim citing only a SHA", () => {
    const x = evaluate({ ...valid, effects: { ...valid.effects, other: [gap] } });
    expect(x.run).toBe("partial");
    expect(x.counts.gaps).toBe(1);
    expect(
      evaluate({ ...valid, items: { ...valid.items, i2: ["supported", [extended.git.tipSha], "Claimed."] } }).counts
        .unverifiedClaims,
    ).toBe(1);
  });
  it("distinguishes review limits from pipeline failure", () => {
    const row = [...gap];
    row[1] = "unchecked";
    expect(evaluate(changed(row))).toMatchObject({ run: "complete", limited: true });
    const partial = { ...first, effects, unchecked: [{ id: "b-two", reason: "Context missing." }] };
    expect(evaluate(valid, partial)).toMatchObject({ run: "complete", limited: true });
  });
  it("never reuses an interrupted or multi-turn result even when its text is valid", () => {
    for (const stage of ["inventory", "comparison", "editor"] as const) {
      for (const error of [{ turns: 2 }, { stop: "lost" }, { stop: "max_tokens" }, { stop: "cancelled" }] as const) {
        const saved = records();
        Object.assign(saved[stage]!, error);
        const r = run(saved);
        expect(r.next).toBeUndefined();
        expect(r.issues).toContain("Unconfirmed or interrupted " + stage);
        expect(r.shown).toEqual([]);
        if (stage === "comparison") expect(r.ledger.unverified).toEqual(effects);
      }
    }
  });
  it("limits card count and prevents reuse of evidence rows", () => {
    const many = [1, 2, 3, 4].map((n) => ({ ...card, refs: [n] }));
    expect(run(records(undefined, JSON.stringify({ cards: many })))).toMatchObject({ run: "partial", counts: { warnings: 3 } });
    expect(run(records(undefined, JSON.stringify({ cards: [card, card] })))).toMatchObject({
      run: "partial",
      counts: { warnings: 1 },
    });
  });
  it("withholds replies containing key material", () => {
    const reason = "-----BEGIN PRIVATE KEY-----" + "A".repeat(40);
    const x = run(records(undefined, JSON.stringify({ cards: [{ ...card, reason }] })));
    expect(x.shown).toEqual([]);
    expect(JSON.stringify(x)).not.toContain(reason);
  });
  it("pins benchmark instructions", () => {
    expect([inventoryRules, comparisonRules, editorRules].map((x) => createHash("sha256").update(x).digest("hex"))).toEqual([
      "68da15d3aa24453c8e6f119a5325182eef7340ea089f5dbc1982cd40a0442eea",
      "286ed1b3c896d0125a09e161c0dbcbe658ec9a73490b2e006da45ad110432c30",
      "601fa97db289c60801300e0c8742c51d1d3da04cd328177ec9bc4a6710cabcb4",
    ]);
  });
});
