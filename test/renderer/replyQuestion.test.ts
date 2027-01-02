import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { fail, ok, type ChainN, type Result, type ReviewId, type ReviewView } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { NO_ANSWER } from "../../src/renderer/closing";
import { drawn, propsOf, undrawn } from "./drawn";

/**
 * The question asked about one reply of a conversation. It names an operation ID that it keeps with its words, so the
 * same question asked again after a lost answer is the question the host already has, and not a second one.
 */
const review = "r_example1" as ReviewId;
const view = { review: { id: review, settledAt: null }, agent: null, chains: [], itemChains: [] } as unknown as ReviewView;
const said = ok({ chain: 4 as ChainN, route: { kind: "investigate" } }) as Awaited<ReturnType<Api["converse"]>>;
const refused = fail("invalid_action", "This conversation is resolved.") as Awaited<ReturnType<Api["converse"]>>;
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
