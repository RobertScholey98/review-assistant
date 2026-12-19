import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fingerprint, Git } from "../src/core/git";
import { nearQuotes } from "../src/core/learning/document";
import type { LearnAction, LearnDocument, LearnN, LearnStart, PassageId } from "../src/core/learning/types";
import type { ChainAnchor, DiveN, ReviewId, ThreadId } from "../src/core/types";
import { disposeTemps } from "./helpers";
import { ITEM, NOTE, rig, type Rig } from "./learningHarness";

afterAll(disposeTemps);

const ABOUT: ChainAnchor = { kind: "diff", item: ITEM, diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 2 } }, quote: "export const b = 20;" };
const B = { file: "src/app.ts", caption: "b at the tip", code: "export const b = 20;" };
const good = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const open = async (r: Rig, from: LearnStart = { about: ABOUT }): Promise<LearnN> => {
  const { learn } = good(await r.learn.open(r.review(), r.project, from));
  await r.idle();
  return learn;
};
const act = async (r: Rig, n: LearnN, action: LearnAction) => {
  good(r.learn.act(r.review(), n, action));
  await r.idle();
};
const view = async (r: Rig, n: LearnN) => r.learn.view(r.review(), n, await r.tip())!;
const answer = async (r: Rig, value: unknown) => {
  r.provider.say(r.provider.session().thread, typeof value === "string" ? value : JSON.stringify(value));
  await r.polls();
};
const passages = async (r: Rig, n: LearnN) => (await view(r, n)).current?.document.passages.map((p) => `${p.id} ${p.text}`);
const FIRST = { title: "The b constant", passages: [{ heading: "What it is", text: "b is 20.", citations: [B] }, { text: "Nobody reads it yet." }] };
/** A document with two passages, written from blank words. */
const explained = async (r: Rig) => {
  const n = await open(r);
  await act(r, n, { kind: "ask", text: " " });
  await answer(r, FIRST);
  return n;
};
/** A landed dive whose code is as the tip has it. */
const landed = async (r: Rig, code = B.code): Promise<DiveN> => {
  const n = 1 as DiveN;
  r.store.insertDive({ review: r.id, n, item: ITEM, section: "summary", parent: null, quote: "b is now 20", diff: null, againOf: null, createdAt: "2026-01-01" });
  r.store.setDiveThread(r.id, n, "f0000000-0000-4000-8000-0000000000dd" as ThreadId);
  const files = ["src/app.ts"];
  r.store.landDive(r.id, n, { content: { topic: "Why b grew", answer: "It was too small.", detail: "The **detail**.", snippets: [{ ...B, code }] }, files, rev: fingerprint(files, (await r.tip()).tipBlobs!), at: "2026-01-01" });
  return n;
};

describe("opening Learn on a selection", () => {
  it("offers questions from the lightest model without holding up the user's own, and a blank one gives the explainer", async () => {
    const r = await rig();
    const n = await open(r);
    expect([r.provider.roles, (await view(r, n)).suggestions]).toEqual([["suggest"], { kind: "working" }]);
    const suggesting = r.provider.session().thread;

    await act(r, n, { kind: "ask", text: "" });
    expect([r.provider.roles, r.provider.session().agent?.access, r.provider.session().worktree]).toEqual([["suggest", "learn"], "read-only", null]);
    expect(r.provider.session().message).toContain("They asked nothing in particular.");
    await answer(r, "Here it is:\n```json\n" + JSON.stringify(FIRST) + "\n```");
    r.provider.say(suggesting, JSON.stringify({ questions: ["Who reads b?", "Who reads b?", "Why 20?"] }));
    await r.polls();

    const doc = await view(r, n);
    const sha = r.repo.sha("feature");
    expect(doc.suggestions).toEqual({ kind: "ready", questions: ["Who reads b?", "Why 20?"] });
    expect(doc.questions.map((q) => q.state)).toEqual([{ kind: "done", revision: 1 }]);
    expect(doc.current).toMatchObject({ n: 1, parent: null, tip: sha, added: ["p1", "p2"], replaced: [], document: { title: "The b constant" } });
    expect(doc.current?.document.passages[0]).toEqual({ id: "p1", heading: "What it is", text: "b is 20.", aside: false, citations: [{ ...B, lines: { from: 2, to: 2 }, revision: sha }] });
    expect([doc.stale, doc.canUndo, doc.source.origin.excerpt, doc.source.origin.tip]).toEqual([false, false, ABOUT.quote, sha]);
  });

  it("says when no questions could be offered, and takes a typed question all the same", async () => {
    const r = await rig();
    const n = await open(r);
    await answer(r, "I have no ideas");
    expect((await view(r, n)).suggestions).toEqual({ kind: "failed", error: "No questions could be read from the answer." });
    await act(r, n, { kind: "ask", text: "Who reads b?" });
    expect(r.provider.session().message).toContain("The reviewer asks:\n\nWho reads b?");
  });

  it("sends no note, machine path, name or review command in any request", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "More?" });
    for (const secret of [NOTE, r.repo.root, homedir(), "secret-project", r.id, "/private/", "review context"]) expect(r.provider.words()).not.toContain(secret);
    expect(r.bridge.started.length).toBe(3);
  });
});

describe("an answer that can't be checked yet", () => {
  it("is kept and checked again when git answers, and is given up only after it has had time to", async () => {
    const r = await rig();
    const blobs = Git.prototype.blobs;
    const n = await open(r);
    await act(r, n, { kind: "ask", text: "" });
    const broken = vi.spyOn(Git.prototype, "blobs").mockRejectedValue(new Error("index.lock"));
    try {
      r.provider.say(r.provider.session().thread, JSON.stringify(FIRST));
      await r.polls(2);
      expect(r.learn.view(r.review(), n, null)?.questions[0]?.state.kind).toBe("working");
      broken.mockImplementation(blobs);
      await r.polls();
      expect((await view(r, n)).questions[0]?.state).toEqual({ kind: "done", revision: 1 });
      const started = r.bridge.started.length;
      await act(r, n, { kind: "ask", text: "More?" });
      broken.mockRejectedValue(new Error("gone"));
      r.provider.say(r.provider.session().thread, JSON.stringify({ edits: [{ op: "append", with: { text: "More." } }] }));
      await r.polls(12);
      expect(r.learn.view(r.review(), n, null)).toMatchObject({ questions: [{}, { state: { kind: "failed" } }], current: { n: 1 } });
      expect(r.bridge.started.length).toBe(started + 1);
    } finally {
      broken.mockRestore();
    }
  });
});

describe("a document that grows", () => {
  it("revises where the question arose, from several quoted passages, and highlights only what changed", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "Is that right?", quotes: [{ passage: "p1", quote: "b is 20.", comment: "Since when?" }, { passage: "p2", quote: "Nobody", comment: "What of c?" }] });
    const { message } = r.provider.session();
    expect(message).toContain("They quote passage p1:\n\n> b is 20.\n\nOn that passage they say: Since when?");
    expect(message).toContain("They quote passage p2:\n\n> Nobody\n\nOn that passage they say: What of c?");
    await answer(r, { edits: [{ op: "replace", passage: "p1", with: { text: "b is 20 since this change." } }, { op: "append", after: "p1", with: { text: "It was 2.", aside: true } }, { op: "append", after: "p1", with: { text: "And c is 3." } }] });
    const doc = await view(r, n);
    expect(await passages(r, n)).toEqual(["p1 b is 20 since this change.", "p3 It was 2.", "p4 And c is 3.", "p2 Nobody reads it yet."]);
    expect(doc.current).toMatchObject({ n: 2, parent: 1, cause: { kind: "question", question: 2 }, replaced: ["p1"], added: ["p3", "p4"], document: { title: "The b constant" } });
  });

  it("appends behind the quoted passage when the answer names no place", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "", quotes: [{ passage: "p1", quote: "20", comment: "Units?" }] });
    await answer(r, { edits: [{ op: "append", with: { text: "It has none." } }] });
    expect(await passages(r, n)).toEqual(["p1 b is 20.", "p3 It has none.", "p2 Nobody reads it yet."]);
  });

  it("undoes to any version, keeps them all, never reuses a passage's id, and reopens as it was", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "More?" });
    await answer(r, { edits: [{ op: "append", with: { text: "More." } }] });
    await act(r, n, { kind: "undo" });
    expect([(await view(r, n)).current?.n, (await view(r, n)).canUndo]).toEqual([1, false]);
    expect(r.learn.act(r.review(), n, { kind: "undo" })).toMatchObject({ ok: false });
    await act(r, n, { kind: "ask", text: "Something else?" });
    await answer(r, { edits: [{ op: "append", with: { text: "Else." } }] });
    expect(await passages(r, n)).toEqual(["p1 b is 20.", "p2 Nobody reads it yet.", "p4 Else."]);

    const again = await r.reopened();
    const [listed] = again.learn.list(again.review(), await again.tip());
    expect(listed).toMatchObject({ n, current: { n: 3, parent: 1 }, revisions: [{ n: 1 }, { n: 2 }, { n: 3 }], stale: false });
    await act(again, n, { kind: "restore", revision: 2 });
    expect(await passages(again, n)).toContain("p3 More.");
  });

  it("answers queued questions in order, each on the version before it", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "One?" });
    await act(r, n, { kind: "ask", text: "Two?" });
    expect((await view(r, n)).questions.map((q) => q.state.kind)).toEqual(["done", "working", "waiting"]);
    await answer(r, { edits: [{ op: "append", with: { text: "First." } }] });
    expect(r.provider.session().message).toMatch(/> First\.[\s\S]*Two\?/);
    await answer(r, { edits: [{ op: "append", with: { text: "Second." } }] });
    expect((await passages(r, n))?.slice(-2)).toEqual(["p3 First.", "p4 Second."]);
  });

  it("refuses an answer to a passage an undo took away while it was written", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "More?" });
    await answer(r, { edits: [{ op: "append", with: { text: "More." } }] });
    await act(r, n, { kind: "ask", text: "Shorter?" });
    await act(r, n, { kind: "undo" });
    await answer(r, { edits: [{ op: "replace", passage: "p3", with: { text: "Short." } }] });
    expect((await view(r, n)).questions.at(-1)?.state).toEqual({ kind: "failed", error: "The document changed while this was written. Ask again." });
    expect(await passages(r, n)).toEqual(["p1 b is 20.", "p2 Nobody reads it yet."]);
  });
});

describe("several quotes in one question", () => {
  const append = (text: string, after?: string) => ({ op: "append", ...(after === undefined ? {} : { after }), with: { text } });

  it("keeps each with the words it was made on when a question before it rewrote them", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "Shorter?" });
    await act(r, n, { kind: "ask", text: "", quotes: [{ passage: "p1", quote: "b is 20.", comment: "Units?" }, { passage: "p2", quote: "Nobody", comment: "Sure?" }] });
    await answer(r, { edits: [{ op: "replace", passage: "p1", with: { text: "Twenty." } }] });
    const { message } = r.provider.session();
    expect(message).toContain("They quote passage p1, as it read before it was rewritten:\n\n> b is 20.\n\nOn that passage they say: Units?");
    expect(message).toContain("They quote passage p2:\n\n> Nobody");
    expect(message).toContain("every edit names its own");
    await answer(r, { edits: [append("None.", "p1"), append("Sure.", "p2")] });
    expect(await passages(r, n)).toEqual(["p1 Twenty.", "p3 None.", "p2 Nobody reads it yet.", "p4 Sure."]);
  });

  it("gives the whole of a passage an undo took away, and puts the answer where it stood", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "More?" });
    await answer(r, { edits: [append("Extra words on b.", "p1")] });
    r.bridge.startMode = "fail";
    await act(r, n, { kind: "ask", text: "", quotes: [{ passage: "p3", quote: "Extra", comment: "Why?" }] });
    await act(r, n, { kind: "undo" });
    r.bridge.startMode = "deliver";
    await act(r, n, { kind: "retry", question: 3 });
    const { message } = r.provider.session();
    expect(message).toContain("They quote a passage that has since left the document:\n\n> Extra");
    expect(message).toContain("> Extra words on b.");
    // The undone question is no part of the document any more.
    expect(message.slice(message.indexOf("What the reviewer asked of it"))).not.toContain("- More?");
    await answer(r, { edits: [append("Because.")] });
    expect(await passages(r, n)).toEqual(["p1 b is 20.", "p4 Because.", "p2 Nobody reads it yet."]);
  });

  it("takes quotes made on a version that is no longer shown, and refuses any it never had", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "More?" });
    await answer(r, { edits: [append("Extra.", "p1")] });
    await act(r, n, { kind: "undo" });
    const quotes = [{ passage: "p3" as PassageId, quote: "Extra", comment: "Why?" }];
    expect(r.learn.act(r.review(), n, { kind: "ask", text: "", quotes })).toMatchObject({ ok: false });
    expect(r.learn.act(r.review(), n, { kind: "ask", text: "", quotes, on: 9 })).toMatchObject({ ok: false });
    await act(r, n, { kind: "ask", text: "", quotes, on: 2 });
    expect((await view(r, n)).questions.at(-1)).toMatchObject({ on: 2, quotes });
    expect(r.provider.session().message).toContain("that has since left the document");
  });

  it("finds the place nearest a quote that is gone", () => {
    const doc = (...ids: PassageId[]): LearnDocument => ({ title: "t", passages: ids.map((id) => ({ id, heading: null, text: id, aside: false, citations: [] })) });
    expect(nearQuotes(doc("p1", "p2", "p4"), ["p1", "p2"], null)).toBe("p2");
    expect(nearQuotes(doc("p1", "p4"), ["p3"], doc("p1", "p2", "p3", "p4"))).toBe("p1");
    expect(nearQuotes(doc("p4"), ["p3"], doc("p3", "p4"))).toBe(null);
  });
});

describe("a document while the code moves", () => {
  const to = (r: Rig, b: number): string => {
    r.repo.write("src/app.ts", `export const a = 1;\nexport const b = ${b};\n`);
    return r.repo.commit(`b is ${b}`);
  };

  it("checks and dates an answer by the files its session had, not the tip it landed on", async () => {
    const r = await rig();
    const n = await open(r);
    await act(r, n, { kind: "ask", text: "" });
    const first = r.repo.sha("feature");
    to(r, 30);
    expect(readFileSync(join(r.provider.session().cwd, "src/app.ts"), "utf8")).toContain("b = 20");
    await answer(r, FIRST);
    const doc = await view(r, n);
    expect(doc.current).toMatchObject({ n: 1, tip: first, document: { passages: [{ citations: [{ revision: first, lines: { from: 2, to: 2 } }] }, {}] } });
    expect([doc.stale, doc.questions[0]?.read]).toEqual([true, { tip: first, base: r.repo.sha("main"), partial: false }]);
  });

  it("gives a follow-up the new files, dates what it cites, and stays behind until every old passage is written again", async () => {
    const r = await rig();
    const n = await explained(r);
    const first = r.repo.sha("feature");
    const second = to(r, 30);
    await act(r, n, { kind: "ask", text: "And now?", quotes: [{ passage: "p2", quote: "Nobody", comment: "" }] });
    const { message, cwd } = r.provider.session();
    expect(readFileSync(join(cwd, "src/app.ts"), "utf8")).toContain("b = 30");
    expect(readFileSync(join(cwd, ".review-source", first.slice(0, 12), "src/app.ts"), "utf8")).toContain("b = 20");
    expect(message).toContain(`Code in src/app.ts, from commit ${first} (b at the tip):`);
    expect(message).toContain(`It was last written at commit ${first}`);
    const now = { ...B, code: "export const b = 30;" };
    await answer(r, { edits: [{ op: "append", after: "p2", with: { text: "It is 30 now.", citations: [now] } }] });
    let doc = await view(r, n);
    expect(doc.current).toMatchObject({ tip: second, behind: ["p1", "p2"], document: { passages: [{ citations: [{ revision: first }] }, {}, { citations: [{ revision: second }] }] } });
    expect(doc.stale).toBe(true);
    await act(r, n, { kind: "ask", text: "Correct the rest." });
    await answer(r, { edits: [{ op: "replace", passage: "p1", with: { text: "b is 30.", citations: [now] } }, { op: "replace", passage: "p2", with: { text: "Still nobody." } }] });
    doc = await view(r, n);
    expect([doc.stale, doc.current?.behind]).toEqual([false, undefined]);
    // Undo shows the version that was behind, and it says so again.
    await act(r, n, { kind: "undo" });
    expect((await view(r, n)).stale).toBe(true);
  });

  it("starts nothing without the committed files, for a question or for suggestions", async () => {
    const r = await rig();
    r.provider.source = async () => ({ ok: false, error: { code: "unavailable", message: "The disk is full." } });
    const n = await open(r);
    await act(r, n, { kind: "ask", text: "" });
    const doc = await view(r, n);
    expect([r.bridge.started, doc.suggestions, doc.questions[0]?.state]).toEqual([[], { kind: "failed", error: "The disk is full." }, { kind: "failed", error: "The disk is full." }]);
  });

  it("starts nothing for a question stopped while its files were prepared", async () => {
    const r = await rig();
    const n = await explained(r);
    const before = r.bridge.started.length;
    r.provider.prepared = () => good(r.learn.act(r.review(), n, { kind: "stop", question: 2 }));
    await act(r, n, { kind: "ask", text: "Long?" });
    expect([r.bridge.started.length, (await view(r, n)).questions.at(-1)?.state]).toEqual([before, { kind: "stopped" }]);
  });
});

describe("a document from a landed dive", () => {
  it("starts as the dive's words with their code placed, is found again, and leaves the dive as it was", async () => {
    const r = await rig();
    const dive = await landed(r);
    const n = await open(r, { dive });
    expect((await view(r, n)).current).toMatchObject({
      cause: { kind: "dive", dive },
      tip: r.repo.sha("feature"),
      document: { title: "Why b grew", passages: [{ id: "p1", text: "It was too small.", citations: [] }, { id: "p2", text: "The **detail**.", citations: [{ file: "src/app.ts", lines: { from: 2, to: 2 } }] }] },
    });
    expect([await open(r, { dive }), r.bridge.started.length]).toEqual([n, 0]);
    const before = JSON.stringify(r.store.dive(r.id, dive));
    await act(r, n, { kind: "ask", text: "Shorter" });
    await answer(r, { title: "b", edits: [{ op: "replace", passage: "p1", with: { text: "Small." } }] });
    expect([await passages(r, n), JSON.stringify(r.store.dive(r.id, dive))]).toEqual([["p1 Small.", "p2 The **detail**."], before]);
  });

  it("reads as behind, with no commit named, when the dive's code had moved", async () => {
    const r = await rig();
    const dive = await landed(r);
    r.repo.write("src/app.ts", "export const b = 30;\n");
    r.repo.commit("move b");
    const doc = await view(r, await open(r, { dive }));
    expect([doc.stale, doc.current?.tip, doc.current?.document.passages[1]?.citations[0]]).toMatchObject([true, null, { revision: null, lines: null, code: B.code }]);
  });
});

describe("rebuilding for newer code", () => {
  it("keeps the old document on show until the new one is checked, then keeps its passages' places", async () => {
    const r = await rig();
    const n = await explained(r);
    r.repo.write("src/app.ts", "export const a = 1;\nexport const b = 30;\n");
    r.repo.commit("b is 30");
    expect((await view(r, n)).stale).toBe(true);
    await act(r, n, { kind: "rebuild" });
    expect([(await view(r, n)).current?.n, r.provider.session().message.includes("- A general explanation")]).toEqual([1, true]);
    const now = { ...B, code: "export const b = 30;" };
    await answer(r, { title: "The b constant", passages: [{ id: "p1", heading: "What it is", text: "b is 30.", citations: [now] }, { id: "p2", text: "Nobody reads it yet." }, { text: "It was 20." }] });
    const doc = await view(r, n);
    expect(doc.current).toMatchObject({ n: 2, parent: 1, cause: { kind: "rebuilt", question: 2 }, replaced: ["p1"], added: ["p3"], tip: r.repo.sha("feature") });
    expect([doc.stale, doc.canUndo]).toEqual([false, true]);
  });
});

describe("an answer that can't be used", () => {
  it("is sent back once with what was wrong, and the second answer lands", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "Show me" });
    await answer(r, { edits: [{ op: "append", with: { text: "See this.", citations: [{ ...B, code: "export const b = 999;" }] } }] });
    const { message } = r.provider.session();
    expect([r.bridge.started.length, message.includes("An earlier answer to this couldn't be used:"), message.includes("these lines are not next to each other in src/app.ts")]).toEqual([4, true, true]);
    expect((await view(r, n)).current?.n).toBe(1);
    await answer(r, { edits: [{ op: "append", with: { text: "See this.", citations: [B] } }] });
    expect((await view(r, n)).questions.at(-1)?.state).toEqual({ kind: "done", revision: 2 });
  });

  it("fails the question after the second, keeps the document, and Retry asks afresh", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "Show me" });
    await answer(r, "Sorry, I can't.");
    await answer(r, { edits: [{ op: "replace", passage: "p1", with: { text: "x" }, shell: "rm -rf" }] });
    const doc = await view(r, n);
    expect([doc.questions.at(-1)?.state, doc.current?.n, r.bridge.started.length]).toMatchObject([{ kind: "failed", error: expect.stringContaining("couldn't be used, twice") }, 1, 4]);
    await act(r, n, { kind: "retry", question: 2 });
    expect(r.provider.session().message).not.toContain("couldn't be used");
  });

  it("keeps the document through a failed run, a lost session, a refused start and unreadable git", async () => {
    const r = await rig();
    const n = await explained(r);
    const state = async () => (await view(r, n)).questions.at(-1)?.state;
    await act(r, n, { kind: "ask", text: "A?" });
    r.provider.end(r.provider.session().thread, { kind: "failed", error: "Out of credit." });
    await r.polls();
    expect(await state()).toEqual({ kind: "failed", error: "Out of credit." });
    await act(r, n, { kind: "ask", text: "B?" });
    r.bridge.gone(r.provider.session().thread);
    await r.polls();
    expect(await state()).toMatchObject({ kind: "failed", error: expect.stringContaining("The session is gone") });
    r.bridge.startMode = "fail";
    await act(r, n, { kind: "ask", text: "C?" });
    expect(await state()).toEqual({ kind: "failed", error: "t3 did not answer within 15 s" });
    r.bridge.startMode = "deliver";
    r.store.updateReview(r.id, { tip: "no-such-branch" });
    await act(r, n, { kind: "ask", text: "D?" });
    expect(await state()).toMatchObject({ kind: "failed" });
    expect([await passages(r, n), (await view(r, n)).stale]).toEqual([["p1 b is 20.", "p2 Nobody reads it yet."], null]);
  });

  it("throws away what a stopped question's session says", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "Long one?" });
    await act(r, n, { kind: "stop", question: 2 });
    await answer(r, { edits: [{ op: "append", with: { text: "Too late." } }] });
    expect([(await view(r, n)).questions.at(-1)?.state, (await view(r, n)).current?.n]).toEqual([{ kind: "stopped" }, 1]);
  });
});

describe("across a restart and a settle", () => {
  it("keeps the last version and the question when closing during the revision lookup", async () => {
    const r = await rig();
    const n = await explained(r);
    const sessions = r.bridge.started.length;
    good(r.learn.act(r.review(), n, { kind: "ask", text: "How does it change?" }));
    // Let the lane begin its Git read. The provider has not received the question.
    await Promise.resolve();
    const again = await r.reopened();
    const saved = await view(again, n);
    expect(saved.current?.n).toBe(1);
    expect(saved.questions.at(-1)).toMatchObject({ text: "How does it change?", state: { kind: "failed", error: expect.stringContaining("closed before") } });
    expect(r.bridge.started).toHaveLength(sessions);
    expect(r.logs).toEqual([]);
  });

  it("never starts suggestions from a source copy that completed after shutdown", async () => {
    const r = await rig();
    let reopening: Promise<Rig> | undefined;
    r.provider.prepared = () => { reopening = r.reopened(); };
    const n = await open(r);
    expect(reopening).toBeDefined();
    const saved = await view(await reopening!, n);
    expect(saved.suggestions.kind).toBe("failed");
    expect(r.bridge.started).toHaveLength(0);
    expect(r.logs).toEqual([]);
  });

  it("lands what a session said while the app was closed, and fails a start nobody heard back from", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "More?" });
    const again = await r.reopened();
    await answer(again, { edits: [{ op: "append", with: { text: "More." } }] });
    expect((await view(again, n)).questions.at(-1)?.state).toEqual({ kind: "done", revision: 2 });

    again.bridge.startMode = "hang";
    good(again.learn.act(again.review(), n, { kind: "ask", text: "Again?" }));
    await expect.poll(() => again.bridge.held).toBe(1);
    const third = await again.reopened();
    expect((await view(third, n)).questions.at(-1)?.state).toMatchObject({ kind: "failed", error: expect.stringContaining("closed before") });
    expect((await view(third, n)).current?.n).toBe(2);
  });

  it("starts nothing on a settled review, still undoes, and goes on once it is brought back", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "One?" });
    await act(r, n, { kind: "ask", text: "Two?" });
    r.store.updateReview(r.id, { settledAt: "2026-01-02" });
    await answer(r, { edits: [{ op: "append", with: { text: "One." } }] });
    expect([(await view(r, n)).current?.n, r.learn.act(r.review(), n, { kind: "ask", text: "Three?" })]).toMatchObject([1, { ok: false }]);
    r.store.updateReview(r.id, { settledAt: null });
    await r.polls(2);
    expect((await view(r, n)).questions.map((q) => q.state.kind)).toEqual(["done", "done", "working"]);
  });

  it("goes with its review when the review is deleted", async () => {
    const r = await rig();
    const n = await explained(r);
    await act(r, n, { kind: "ask", text: "More?" });
    r.store.deleteReview(r.id);
    await r.polls(2);
    expect([r.store.records.all(r.id as ReviewId, "learn").size, r.store.records.all(r.id as ReviewId, "learn-revision").size, r.logs]).toEqual([0, 0, []]);
  });
});

it("refuses words it can't take", async () => {
  const r = await rig();
  const n = await explained(r);
  const refused = (action: LearnAction) => r.learn.act(r.review(), n, action).ok;
  expect([
    refused({ kind: "ask", text: " " }),
    refused({ kind: "ask", text: "x".repeat(4001) }),
    refused({ kind: "ask", text: "Hm?", quotes: [{ passage: "p9" as PassageId, quote: "x", comment: "" }] }),
    refused({ kind: "retry", question: 1 }),
    refused({ kind: "restore", revision: 9 }),
  ]).toEqual([false, false, false, false, false]);
  expect(await r.learn.open(r.review(), r.project, { dive: 7 as DiveN })).toMatchObject({ ok: false });
});
