import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Insight } from "../../src/core/reading";
import { drawn, undrawn } from "./drawn";

/**
 * The entry being corrected in Settings → Reading is found again in the list as it is read now. A save of any entry
 * brings the whole list back from the host as new objects, so an entry is known by what it says and not by being the
 * same object as before.
 */
type Props = Record<string, unknown>;
const all = (node: ReactNode, is: (props: Props) => boolean): Props[] => {
  if (Array.isArray(node)) return node.flatMap((child) => all(child as ReactNode, is));
  const props = (node as ReactElement<Props> | null)?.props;
  if (!props || typeof props !== "object") return [];
  return [...(is(props) ? [props] : []), ...all(props["children"] as ReactNode, is)];
};
const named = (tree: ReactNode, name: string) => all(tree, (props) => props["children"] === name);
const field = (tree: ReactNode) => all(tree, (props) => props["aria-label"] === "Correction")[0];
const press = (props: Props | undefined) => (props!["onClick"] as () => void)();

const short: Insight = { source: "p · Names", at: 1, text: "Prefers short summaries.", scope: "writing" };
const tests: Insight = { source: "p · Locks", at: 2, text: "Wants the test named first.", scope: "writing" };
/** The same entries as the host gives them back: other objects, saying the same. */
const readAgain = (entries: readonly Insight[]) => entries.map((entry) => ({ ...entry }));

afterEach(undrawn);

const editing = async () => {
  const held = { entries: [short, tests] as readonly Insight[] };
  const update = vi.fn<(entries: Insight[]) => void>();
  const part = await drawn(() => import("../../src/renderer/document/Preferences"), ({ Remembered }) =>
    Remembered({ entries: held.entries, update }) as ReactNode);
  // The newest entry is listed first, so the older one's Edit is the second.
  press(named(part.again(), "Edit")[1]);
  (field(part.again())!["onChange"] as (event: unknown) => void)({ target: { value: "Prefers one-line summaries." } });
  expect(field(part.again())!["value"]).toBe("Prefers one-line summaries.");
  return { ...part, held, update };
};

it("keeps the correction being written when the list is read again", async () => {
  const { again, held, update } = await editing();
  held.entries = readAgain(held.entries);
  expect(field(again())?.["value"]).toBe("Prefers one-line summaries.");
  press(named(again(), "Save")[0]);
  expect(update).toHaveBeenCalledExactlyOnceWith([{ ...short, at: expect.any(Number), text: "Prefers one-line summaries." }, tests]);
});

it("keeps it on its own entry when another entry was forgotten meanwhile", async () => {
  const { again, held, update } = await editing();
  // Forget on the other entry saves the list without it, and the host's answer is the list read again.
  press(named(again(), "Forget")[0]);
  expect(update).toHaveBeenCalledExactlyOnceWith([short]);
  held.entries = readAgain([short]);
  expect(field(again())?.["value"]).toBe("Prefers one-line summaries.");
  expect(named(again(), "Edit")).toHaveLength(0);
});

it("shows no field once the entry it was for is gone from the list", async () => {
  const { again, held } = await editing();
  held.entries = readAgain([tests]);
  expect(field(again())).toBeUndefined();
  expect(named(again(), "Edit")).toHaveLength(1);
});

it("corrects the one picked of two entries that say the same", async () => {
  const held = { entries: [short, { ...short }] as readonly Insight[] };
  const update = vi.fn<(entries: Insight[]) => void>();
  const { again } = await drawn(() => import("../../src/renderer/document/Preferences"), ({ Remembered }) =>
    Remembered({ entries: held.entries, update }) as ReactNode);
  press(named(again(), "Edit")[0]);
  held.entries = readAgain(held.entries);
  expect(all(again(), (props) => props["aria-label"] === "Correction")).toHaveLength(1);
  (field(again())!["onChange"] as (event: unknown) => void)({ target: { value: "Prefers one line." } });
  press(named(again(), "Save")[0]);
  expect(update).toHaveBeenCalledExactlyOnceWith([short, { ...short, at: expect.any(Number), text: "Prefers one line." }]);
});
