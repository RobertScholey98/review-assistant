import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ChatThread } from "../src/core/learning/chat";
import type { ReviewId } from "../src/core/types";
import { bad, good, rows, seeded, setup, ui, view, type Ctx } from "./httpHarness";

/**
 * The chat writes that are outside the table of operations: a message, a file, its removal and a comment made from an
 * answer. Each names what makes it one write: the message's key, the file's ID, and the answer the comment belongs to.
 * The service applies each once by that, and here each is sent again: as it was, with other content under the same
 * name, and late, after what came next.
 */

const ITEM = "app-constants";
const OTHER = "rename-helper";
const USED = { status: 409, code: "invalid_action", message: "That message key was already used for a different message, so this one was not sent." };

const chat = (ctx: Ctx, id: ReviewId, body: object) => ui(ctx, "POST", `/v1/ui/reviews/${id}/chat`, { item: ITEM, ...body });
const chats = async (ctx: Ctx, id: ReviewId): Promise<readonly ChatThread[]> => (await view(ctx, id)).chats ?? [];
const turns = async (ctx: Ctx, id: ReviewId, item: string | null = ITEM) => (await chats(ctx, id)).find((thread) => thread.item === item)?.turns ?? [];
/** The private records of one kind that the review holds, by name. */
const kept = (ctx: Ctx, namespace: string) => rows(ctx, `SELECT name FROM review_private WHERE namespace = '${namespace}' ORDER BY name`).map((row) => row.name);

/** Lets the agent's answer to the message that is waiting arrive. */
async function answered(ctx: Ctx, answer: string): Promise<void> {
  await ctx.server.service.idle();
  ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread, false, answer);
  for (let i = 0; i < 3; i++) {
    await ctx.server.service.pollAsks();
    await ctx.server.service.idle();
  }
}

const upload = (text: string, name = "report.csv") => {
  const bytes = Buffer.from(text);
  return { id: randomUUID(), name, type: "file", mimeType: "text/csv", sizeBytes: bytes.length, data: bytes.toString("base64") };
};

describe("a chat message sent again", () => {
  it("is one turn and one session when its key and its words are the same, before and after the answer", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const file = upload("count");
    await good(chat(ctx, id, { kind: "attach", file }));
    const model = { provider: "claudeAgent", model: "claude-opus-5-5", effort: "max" };
    const send = { kind: "send", key: randomUUID(), parts: [{ text: "Why is b 20?" }, { source: "diff", file: "src/app.ts", line: 3, quote: "b = 20", note: "Here." }], model, files: [file.id] };
    await good(chat(ctx, id, send));
    await good(chat(ctx, id, send));
    // The same message with its fields in another order is the same message.
    await good(chat(ctx, id, { files: [file.id], model: { effort: "max", model: "claude-opus-5-5", provider: "claudeAgent" }, parts: [{ text: "Why is b 20?" }, { note: "Here.", quote: "b = 20", line: 3, file: "src/app.ts", source: "diff" }], key: send.key, kind: "send" }));
    await answered(ctx, "Because a is 10.");
    await good(chat(ctx, id, send));
    await ctx.server.service.idle();
    expect((await turns(ctx, id)).map((turn) => [turn.key, turn.answer])).toEqual([[send.key, "Because a is 10."]]);
    expect(ctx.bridge.started).toHaveLength(1);
  });

  it("is refused when its key was already used with other words, other files or another model, and nothing is sent", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const [first, second] = [upload("count"), upload("total", "totals.csv")];
    await good(chat(ctx, id, { kind: "attach", file: first }));
    await good(chat(ctx, id, { kind: "attach", file: second }));
    const model = { provider: "claudeAgent", model: "claude-opus-5-5", effort: "max" };
    const send = { kind: "send", key: randomUUID(), parts: [{ text: "Why is b 20?" }], model, files: [first.id] };
    await good(chat(ctx, id, send));
    const others = [
      { ...send, parts: [{ text: "Why is c 30?" }] },
      { ...send, parts: [{ text: "Why is b 20?" }, { text: " And c?" }] },
      { ...send, files: [second.id] },
      { ...send, files: [first.id, second.id] },
      { ...send, files: undefined },
      { ...send, model: { ...model, effort: "low" } },
      { ...send, model: undefined },
    ];
    // While the first waits for its answer, and once it has one.
    for (const other of others) expect(await bad(chat(ctx, id, other)), JSON.stringify(other)).toEqual(USED);
    await answered(ctx, "Because a is 10.");
    for (const other of others) expect(await bad(chat(ctx, id, other)), JSON.stringify(other)).toEqual(USED);
    await ctx.server.service.idle();
    expect((await turns(ctx, id)).map((turn) => [turn.key, turn.parts, turn.answer])).toEqual([[send.key, send.parts, "Because a is 10."]]);
    expect(ctx.bridge.started).toHaveLength(1);
  });

  it("is refused when its key was used in another chat of the review, and starts nothing there", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const send = { kind: "send", key: randomUUID(), parts: [{ text: "Why is b 20?" }] };
    await good(chat(ctx, id, send));
    expect(await bad(chat(ctx, id, { ...send, item: null }))).toEqual(USED);
    expect(await bad(chat(ctx, id, { ...send, item: OTHER }))).toEqual(USED);
    await ctx.server.service.idle();
    expect((await chats(ctx, id)).map((thread) => [thread.item, thread.turns.length])).toEqual([[ITEM, 1]]);
    expect(ctx.bridge.started).toHaveLength(1);
  });
});

describe("a chat file", () => {
  it("is stored once when the same file is attached again, and the second is answered as attached", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const file = upload("count");
    await good(chat(ctx, id, { kind: "attach", file }));
    await good(chat(ctx, id, { kind: "attach", file }));
    expect([kept(ctx, "chat-file"), kept(ctx, "chat-bytes")]).toEqual([[file.id], [file.id]]);
    expect(await good(ui<string>(ctx, "GET", `/v1/ui/reviews/${id}/chat-files/${file.id}`))).toBe(file.data);
  });

  it("is refused under an ID that holds another file or belongs to another chat, and the first is kept", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const file = upload("count");
    await good(chat(ctx, id, { kind: "attach", file }));
    const other = Buffer.from("total");
    const used = { status: 409, code: "invalid_action", message: "That file ID was already used for another file. Choose the file again." };
    expect(await bad(chat(ctx, id, { kind: "attach", file: { ...file, data: other.toString("base64") } }))).toEqual(used);
    expect(await bad(chat(ctx, id, { kind: "attach", file: { ...file, name: "totals.csv" } }))).toEqual(used);
    expect(await bad(chat(ctx, id, { kind: "attach", item: null, file }))).toEqual(used);
    expect(await good(ui<string>(ctx, "GET", `/v1/ui/reviews/${id}/chat-files/${file.id}`))).toBe(file.data);
    expect(rows(ctx, "SELECT json_extract(value_json, '$.file.name') AS name, json_extract(value_json, '$.item') AS item FROM review_private WHERE namespace = 'chat-file'")).toEqual([{ name: "report.csv", item: ITEM }]);
  });

  it("is gone after it is removed, however often the removal is sent, and an attach that arrives after it brings nothing back", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const file = upload("count");
    await good(chat(ctx, id, { kind: "attach", file }));
    await good(chat(ctx, id, { kind: "detach", id: file.id }));
    await good(chat(ctx, id, { kind: "detach", id: file.id }));
    expect([kept(ctx, "chat-file"), kept(ctx, "chat-bytes")]).toEqual([[], []]);
    // The attach again, as a copy of the request that arrives late.
    expect(await bad(chat(ctx, id, { kind: "attach", file }))).toEqual({ status: 409, code: "invalid_action", message: "This file was removed from the chat. Choose it again to attach it." });
    expect([kept(ctx, "chat-file"), kept(ctx, "chat-bytes")]).toEqual([[], []]);
    expect(await bad(ui(ctx, "GET", `/v1/ui/reviews/${id}/chat-files/${file.id}`))).toMatchObject({ code: "not_found" });
    expect(await bad(chat(ctx, id, { kind: "send", key: randomUUID(), parts: [], files: [file.id] }))).toMatchObject({ code: "invalid_action" });
  });

  it("is not attached by a request that arrives after its removal did", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const file = upload("count");
    // The removal overtook the attach it follows.
    await good(chat(ctx, id, { kind: "detach", id: file.id }));
    expect(await bad(chat(ctx, id, { kind: "attach", file }))).toMatchObject({ status: 409, code: "invalid_action" });
    expect([kept(ctx, "chat-file"), kept(ctx, "chat-bytes")]).toEqual([[], []]);
  });

  it("stays when its removal is for another chat or comes after a message took it", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const file = upload("count");
    await good(chat(ctx, id, { kind: "attach", file }));
    await good(chat(ctx, id, { kind: "detach", item: null, id: file.id }));
    expect(kept(ctx, "chat-bytes")).toEqual([file.id]);
    const send = { kind: "send", key: randomUUID(), parts: [{ text: "What does this count?" }], files: [file.id] };
    await good(chat(ctx, id, send));
    await good(chat(ctx, id, { kind: "detach", id: file.id }));
    await good(chat(ctx, id, { kind: "detach", id: file.id }));
    expect([kept(ctx, "chat-file"), kept(ctx, "chat-bytes")]).toEqual([[file.id], [file.id]]);
    // The message is still the one its key names, with its file.
    await good(chat(ctx, id, send));
    expect((await turns(ctx, id)).map((turn) => turn.files?.map((one) => one.id))).toEqual([[file.id]]);
  });
});

describe("a file's attachment and its removal, sent again once the review is settled", () => {
  const SETTLED = { status: 409, code: "invalid_action" };
  const settle = (ctx: Ctx, id: ReviewId) => good(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "settle", settled: true }));

  it("are answered as made when they were, and nothing is written", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const [file, gone] = [upload("count"), upload("sum", "sum.csv")];
    await good(chat(ctx, id, { kind: "attach", file }));
    await good(chat(ctx, id, { kind: "attach", file: gone }));
    await good(chat(ctx, id, { kind: "detach", id: gone.id }));
    await settle(ctx, id);
    const before = rows(ctx, "SELECT * FROM review_private ORDER BY namespace, name");
    await good(chat(ctx, id, { kind: "attach", file }));
    await good(chat(ctx, id, { kind: "detach", id: gone.id }));
    // Another file under the ID, and one that was removed, are refused for what they are.
    expect(await bad(chat(ctx, id, { kind: "attach", file: { ...file, name: "other.csv" } }))).toMatchObject({ message: "That file ID was already used for another file. Choose the file again." });
    expect(await bad(chat(ctx, id, { kind: "attach", file: gone }))).toMatchObject({ message: "This file was removed from the chat. Choose it again to attach it." });
    expect(rows(ctx, "SELECT * FROM review_private ORDER BY namespace, name")).toEqual(before);
  });

  it("are refused when they were not made before", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const file = upload("count");
    await good(chat(ctx, id, { kind: "attach", file }));
    await settle(ctx, id);
    expect(await bad(chat(ctx, id, { kind: "attach", file: upload("sum") }))).toMatchObject(SETTLED);
    expect(await bad(chat(ctx, id, { kind: "detach", id: file.id }))).toMatchObject(SETTLED);
    expect(kept(ctx, "chat-file")).toEqual([file.id]);
  });
});

describe("a comment made from a chat answer", () => {
  async function suggested(): Promise<{ ctx: Ctx; id: ReviewId; comment: Record<string, unknown> }> {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(chat(ctx, id, { kind: "send", key: randomUUID(), parts: [{ text: "Is this tested?" }] }));
    await answered(ctx, "It is not.\nREQUEST: Add an input test.");
    const [turn] = await turns(ctx, id);
    return { ctx, id, comment: { kind: "comment", expected: turn!.promotion, turn: turn!.n, target: ITEM, revision: turn!.itemRevision, text: "Add an input test." } };
  }
  const requests = (ctx: Ctx) => rows(ctx, "SELECT chain_n, seq, text FROM chain_entry WHERE kind = 'request' ORDER BY chain_n, seq");
  const ONE = [{ chain_n: 1, seq: 1, text: "Add an input test." }];

  it("is one request when it is sent again, and other words for the same answer are refused", async () => {
    const { ctx, id, comment } = await suggested();
    await good(chat(ctx, id, comment));
    await good(chat(ctx, id, comment));
    expect(await bad(chat(ctx, id, { ...comment, text: "Add two input tests." }))).toEqual({ status: 409, code: "invalid_action", message: "That answer already has a comment." });
    expect(await bad(chat(ctx, id, { ...comment, target: OTHER }))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(requests(ctx)).toEqual(ONE);
  });

  it("is answered as made when it is sent again after the chat has gone on, and is still one request", async () => {
    const { ctx, id, comment } = await suggested();
    await good(chat(ctx, id, comment));
    await good(chat(ctx, id, { kind: "send", key: randomUUID(), parts: [{ text: "And the helper?" }] }));
    await answered(ctx, "The helper has a test.");
    // The answer the comment belongs to is no longer the latest. The comment was made, so it is answered as made.
    await good(chat(ctx, id, comment));
    expect(await bad(chat(ctx, id, { ...comment, text: "Add two input tests." }))).toEqual({ status: 409, code: "invalid_action", message: "That answer already has a comment." });
    expect(requests(ctx)).toEqual(ONE);
    expect((await turns(ctx, id)).map((turn) => turn.comment?.text)).toEqual(["Add an input test.", undefined]);
  });

  it("is not made for an answer that is no longer the latest when it was never made", async () => {
    const { ctx, id, comment } = await suggested();
    await good(chat(ctx, id, { kind: "send", key: randomUUID(), parts: [{ text: "And the helper?" }] }));
    await answered(ctx, "The helper has a test.");
    expect(await bad(chat(ctx, id, comment))).toEqual({ status: 409, code: "invalid_action", message: "Check the latest answer before adding a comment." });
    expect(requests(ctx)).toEqual([]);
  });
});
