import { afterEach, describe, expect, it, vi } from "vitest";
import type { ItemId, ReviewId, ReviewView } from "../src/core/types";
import { itemView, rows, seeded, setup, view, type Ctx } from "./httpHarness";
import { alertIn, drawnBy, elementOf, load, pageOver, press, type, type Tree } from "./pageHarness";

/**
 * A comment sent again from a box that is not the standard comment box, after the host made the first one and its
 * answer was lost. The box keeps one operation ID with its words, so the host answers the second send with the comment
 * it made: one comment, and one session where it is a question.
 */

const ITEM = "app-constants" as ItemId;
const WORDS = "Name the fourth constant.";
const FIX = "Rename the constant before it ships.";

const entries = (ctx: Ctx) => rows(ctx, "SELECT chain_n, seq, kind, text FROM chain_entry ORDER BY chain_n, seq");
const receipts = (ctx: Ctx) => rows(ctx, "SELECT operation FROM request_operation").map((row) => row.operation);
/** Every session the runtime was asked to start for a comment, by its title. */
const sessions = (ctx: Ctx) => ctx.bridge.started.map((session) => session.title).filter((title) => title.startsWith("COMM"));
/** Lets what a write set going run to its end: the work the service tracks, and one look at the sessions. */
async function settled(ctx: Ctx): Promise<void> {
  await ctx.server.service.idle();
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
}

/** What the page needs of a review to send words to it: the review as read, and the page's own requests. */
async function hostOf(ctx: Ctx, id: ReviewId) {
  const page = await pageOver(ctx);
  const review: ReviewView = await view(ctx, id);
  return { page, host: { review, api: page.api, tell: async () => null, refresh: () => {}, showNotice: () => {} } };
}

afterEach(async () => {
  (await load("drawn")).undrawn();
  vi.restoreAllMocks();
});

describe("a comment sent again from a note's preview after its answer was lost", () => {
  /** The note's dialog with words in it and their preview open, as the user has it before they choose how to send. */
  async function preview(ctx: Ctx, id: ReviewId) {
    const { page, host } = await hostOf(ctx, id);
    const { drawn } = await load("drawn");
    const drawing = await drawn(() => load("promotion"), ({ NoteDialog }) => {
      const dialog = NoteDialog({ about: { kind: "item", item: ITEM }, host, close: () => {} });
      const opened = elementOf(dialog, (props) => "draft" in props && "share" in props);
      return { dialog, preview: drawnBy(opened) };
    });
    const dialog = () => drawing.again()!.dialog;
    const shown = (): Tree => drawing.again()!.preview;
    type(elementOf(dialog(), (props) => props["aria-label"] === "Note"), WORDS);
    (elementOf(dialog(), (props) => props["note"] === true && "open" in props)!.props["open"] as () => void)();
    expect(elementOf(shown(), (props) => props["aria-label"] === "Feedback text")!.props["value"]).toBe(WORDS);
    return { page, shown, words: () => elementOf(shown(), (props) => props["aria-label"] === "Feedback text") };
  }
  const SENDS = [
    { name: "Add to pending", button: "data-add-pending", kind: "request", starts: 0 },
    { name: "Ask read-only", button: "data-promote-confirm", kind: "ask", starts: 1 },
  ] as const;

  it.each(SENDS)("keeps the one comment for $name pressed twice, and the one session", async ({ button, kind, starts }) => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { page, shown } = await preview(ctx, id);
    const send = () => press(elementOf(shown(), (props) => button in props));

    page.lose();
    send();
    await vi.waitFor(() => expect(alertIn(shown())).toMatch(/didn't answer/));
    expect(await page.last()).toMatchObject({ ok: true, data: { chain: 1 } });
    expect(await page.close()).toBe(false);

    // The same words, sent the same way. The preview closes, as it does for a comment that was taken.
    send();
    await vi.waitFor(() => expect(shown()).toBeUndefined());
    expect(await page.last()).toMatchObject({ ok: true, data: { chain: 1 } });
    await settled(ctx);
    expect(entries(ctx)).toEqual([{ chain_n: 1, seq: 1, kind, text: WORDS }]);
    expect(receipts(ctx)).toEqual([page.bodies[0]!["operation"]]);
    expect(page.bodies.map((body) => body["operation"])).toEqual([page.bodies[0]!["operation"], page.bodies[0]!["operation"]]);
    expect(sessions(ctx)).toHaveLength(starts);
    expect(await page.close()).toBe(true);
  });

  it("sends other words as another comment, under another ID", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { page, shown, words } = await preview(ctx, id);
    const send = () => press(elementOf(shown(), (props) => "data-add-pending" in props));

    page.lose();
    send();
    await vi.waitFor(() => expect(alertIn(shown())).toMatch(/didn't answer/));
    // The user reads that nothing is known of the first, and says more.
    type(words(), WORDS + " And the fifth.");
    send();
    await vi.waitFor(() => expect(shown()).toBeUndefined());
    expect(entries(ctx).map((entry) => entry["text"])).toEqual([WORDS, WORDS + " And the fifth."]);
    const [first, second] = page.bodies.map((body) => body["operation"]);
    expect(typeof first).toBe("string");
    expect(second).not.toBe(first);
  });

  it("sends the same words the other way as another comment, under another ID", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { page, shown } = await preview(ctx, id);

    page.lose();
    press(elementOf(shown(), (props) => "data-add-pending" in props));
    await vi.waitFor(() => expect(alertIn(shown())).toMatch(/didn't answer/));
    // A question is another request than a change to make, so the ID of the first would be refused for it.
    press(elementOf(shown(), (props) => "data-promote-confirm" in props));
    await vi.waitFor(() => expect(shown()).toBeUndefined());
    await settled(ctx);
    expect(entries(ctx).map((entry) => entry["kind"])).toEqual(["request", "ask"]);
  });
});

describe("a comment sent again from a suggestion in an item's story after its answer was lost", () => {
  it("keeps the one comment for Add to pending pressed twice", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { page, host } = await hostOf(ctx, id);
    const read = await itemView(ctx, id, ITEM);
    // The item as its writer could have told it, with a fix to suggest.
    const item = { ...read, content: { ...read.content, story: { blocks: [{ kind: "concern", text: "The name says three.", fix: FIX }] } } };
    const { drawn } = await load("drawn");
    const drawing = await drawn(() => load("story"), ({ StoryBlocks }) => {
      const blocks = StoryBlocks({ host: { ...host, item }, links: {} });
      const proposal = drawnBy(elementOf(blocks, (props) => props["label"] === "Apply fix"));
      // The button that adds the words is drawn by the box's own footer.
      return { proposal, footer: drawnBy(elementOf(proposal, (props) => "add" in props && "sending" in props)) };
    });
    const proposal = () => drawing.again()!.proposal;
    const send = () => press(elementOf(drawing.again()!.footer, (props) => "data-add-pending" in props));
    const open = () => elementOf(proposal(), (props) => props["aria-label"] === "Suggested comment");
    press(elementOf(proposal(), (props) => "data-propose" in props));
    expect(open()!.props["value"]).toBe(FIX);

    page.lose();
    send();
    await vi.waitFor(() => expect(alertIn(proposal())).toMatch(/didn't answer/));
    expect(await page.last()).toMatchObject({ ok: true, data: { chain: 1 } });

    send();
    await vi.waitFor(() => expect(open()).toBeUndefined());
    expect(await page.last()).toMatchObject({ ok: true, data: { chain: 1 } });
    expect(entries(ctx)).toEqual([{ chain_n: 1, seq: 1, kind: "request", text: FIX }]);
    expect(receipts(ctx)).toEqual([page.bodies[0]!["operation"]]);
    expect(await page.close()).toBe(true);
  });
});
