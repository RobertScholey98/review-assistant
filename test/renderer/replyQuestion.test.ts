import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { fail, ok, type ChainN, type Result, type ReviewId, type ReviewView } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { NO_ANSWER } from "../../src/renderer/closing";
import { opinionFor, opinionKey, requestOpinion } from "../../src/renderer/feedback/opinion";
import { drawn, propsOf, undrawn } from "./drawn";

/**
 * The question asked about one reply of a conversation. It names an operation ID that it keeps with its words, so the
 * same question asked again after a lost answer is the question the host already has, and not a second one.
 */
const review = "r_example1" as ReviewId;
const view = { review: { id: review, settledAt: null }, agent: null, chains: [], itemChains: [] } as unknown as ReviewView;
const said = ok({ chain: 4 as ChainN, route: { kind: "investigate" } }) as Awaited<ReturnType<Api["converse"]>>;
const refused = fail("invalid_action", "This conversation is resolved.") as Awaited<ReturnType<Api["converse"]>>;
const applied = fail("applied", "This was done, but the review couldn't be read afterwards. Read the review again to see how it stands.");
const MADE = "Done, but the review couldn't be read again";
/** The button the box opens from, as far as the box looks at it. */
const trigger = { ownerDocument: { defaultView: { getSelection: () => null } }, closest: () => null, focus: () => {} };

type Props = Record<string, unknown>;

/** The box open on a reply, with `answers` given to its sends in turn. */
async function asking(answers: Awaited<ReturnType<Api["converse"]>>[]) {
  const converse = vi.fn<Api["converse"]>(async () => answers.shift() ?? said);
  const refresh = vi.fn();
  const part = await drawn(() => import("../../src/renderer/document/ReplyQuestion"), ({ ReplyQuestion }, showNotice) =>
    ReplyQuestion({ api: { converse } as unknown as Api, review: view, chain: 4 as ChainN, entry: 2, identity: "c4.2", quote: "One lock is enough.", refresh, showNotice }) as ReactNode);
  const find = (is: (props: Props) => boolean) => propsOf(part.again(), is);
  (find((props) => "data-ask-reply" in props)!["onClick"] as (event: unknown) => void)({ currentTarget: trigger });
  const write = (words: string) => (find((props) => props["aria-label"] === "Question")!["onChange"] as (event: unknown) => void)({ target: { value: words } });
  const ask = () => (find((props) => props["variant"] === "accent")!["onClick"] as () => void)();
  const operations = () => converse.mock.calls.map(([, words]) => (words as { operation?: string }).operation);
  return { ...part, converse, refresh, find, write, ask, operations, alert: () => find((props) => props["role"] === "alert")?.["children"] };
}

afterEach(undrawn);

it("asks the same question again under the ID it had, when the first had no answer", async () => {
  const { write, ask, operations, alert, find, converse } = await asking([NO_ANSWER as Result<never>, said]);
  write("Why one lock?");
  ask();
  await vi.waitFor(() => expect(alert()).toBe(NO_ANSWER.error.message));
  ask();
  // The box closes over a question that was taken.
  await vi.waitFor(() => expect(find((props) => props["aria-label"] === "Question")).toBeUndefined());
  const [first, second] = operations();
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  expect(second).toBe(first);
  expect(converse.mock.calls[1]![1]).toEqual(converse.mock.calls[0]![1]);
});

it("asks other words as another question, under another ID", async () => {
  const { write, ask, operations, alert } = await asking([NO_ANSWER as Result<never>, said]);
  write("Why one lock?");
  ask();
  await vi.waitFor(() => expect(alert()).toBe(NO_ANSWER.error.message));
  write("Why one lock, and not two?");
  ask();
  await vi.waitFor(() => expect(operations()).toHaveLength(2));
  expect(operations()[1]).not.toBe(operations()[0]);
});

it("asks a question the host refused as it stands under a new ID, since the refusal answered the first", async () => {
  const { write, ask, operations, alert } = await asking([refused, said]);
  write("Why one lock?");
  ask();
  await vi.waitFor(() => expect(alert()).toBe("This conversation is resolved."));
  ask();
  await vi.waitFor(() => expect(operations()).toHaveLength(2));
  expect(operations()[1]).not.toBe(operations()[0]);
});

it("closes over a question the host took and could not answer with, says so for the review, and reads it again", async () => {
  const { write, ask, find, alert, refresh, showNotice } = await asking([applied as Awaited<ReturnType<Api["converse"]>>]);
  write("Why one lock?");
  ask();
  await vi.waitFor(() => expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, title: MADE, detail: applied.error.message, tone: "info" }));
  expect(find((props) => props["aria-label"] === "Question")).toBeUndefined();
  expect(alert()).toBeUndefined();
  expect(refresh).toHaveBeenCalledTimes(1);
  // The words were taken, so the box is empty when it opens again.
  (find((props) => "data-ask-reply" in props)!["onClick"] as (event: unknown) => void)({ currentTarget: trigger });
  expect(find((props) => props["aria-label"] === "Question")!["value"]).toBe("");
});

it("keeps a second opinion the host started and could not answer with as asked, and neither calls it failed nor asks again", async () => {
  const advice = vi.fn(async () => applied);
  const key = opinionKey(review, 4 as ChainN, 2, "applied");
  const asked = { quote: "One lock is enough.", question: "Is it?", agent: { provider: "claudeAgent", model: "sonnet", effort: "medium", access: "read-only" } } as const;
  await requestOpinion({ advice } as unknown as Pick<Api, "advice">, review, key, asked);
  // The answer would have brought the key the opinion is read by, so there is nothing to read it with.
  expect(opinionFor(key)).toEqual({ ...asked, state: "unread", note: `${MADE}. ${applied.error.message}` });
  expect(advice).toHaveBeenCalledTimes(1);
  // Asked again, it starts no second reader.
  await requestOpinion({ advice } as unknown as Pick<Api, "advice">, review, key, asked);
  expect(advice).toHaveBeenCalledTimes(1);
});

it("shows such an opinion as asked, with what the host said and no failure, and offers no second try", async () => {
  const key = opinionKey(review, 4 as ChainN, 2, "drawn");
  const advice = vi.fn(async () => applied);
  const part = await drawn(async () => {
    const opinions = await import("../../src/renderer/feedback/opinion");
    await opinions.requestOpinion({ advice } as unknown as Pick<Api, "advice">, review, key, { quote: "One lock is enough.", question: "Is it?", agent: { provider: "claudeAgent", model: "sonnet", effort: "medium", access: "read-only" } });
    return import("../../src/renderer/document/ReplyQuestion");
  }, ({ ReplyQuestion }) =>
    ReplyQuestion({ api: { advice } as unknown as Api, review: view, chain: 4 as ChainN, entry: 2, identity: key, quote: "One lock is enough.", refresh: vi.fn() }) as ReactNode);
  const find = (is: (props: Props) => boolean) => propsOf(part.again(), is);
  const saved = find((props) => "data-view-opinion" in props)!;
  expect(saved["aria-label"]).toMatch(/^Opinion asked/);
  (saved["onClick"] as (event: unknown) => void)({ currentTarget: trigger });
  expect(find((props) => props["role"] === "status" && props["children"] === `${MADE}. ${applied.error.message}`)).toBeDefined();
  expect(find((props) => props["role"] === "alert")).toBeUndefined();
  expect(find((props) => props["children"] === "Edit question")).toBeUndefined();
  expect(find((props) => props["children"] === "Ask in original conversation")).toBeUndefined();
});
