import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, vi } from "vitest";
import type { Notice } from "../../src/renderer/notice";

type Props = Record<string, unknown>;

/** The props of the first element in what a component drew that `is` the one looked for. */
export function propsOf(node: ReactNode, is: (props: Props) => boolean): Props | undefined {
  if (Array.isArray(node)) return node.map((child) => propsOf(child as ReactNode, is)).find(Boolean);
  const props = (node as ReactElement<Props> | null)?.props;
  if (!props || typeof props !== "object") return undefined;
  return is(props) ? props : propsOf(props["children"] as ReactNode, is);
}

/**
 * Draws a part without a DOM. Its state and refs last from one drawing to the next, effects run at once and only the
 * first time, and `leave` is what React does as the part unmounts. `find` returns what the test wants of the drawing,
 * such as what the user then presses, or nothing while it isn't there yet. `send` is what it found first, and `again`
 * draws the part as it is now and finds anew.
 *
 * With `follow`, an effect that names what it depends on runs again in the drawing where one of those has changed, after
 * what it gave back the time before. That is for a part whose effect is what the test is about, such as a read that a
 * changed key has to start again.
 */
export async function drawn<T, F>(load: () => Promise<T>, find: (part: T, showNotice: (notice: Notice) => void) => F | undefined, { follow = false } = {}) {
  vi.resetModules();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { document: new EventTarget() }));
  const leaves: (() => void)[] = [];
  const cells: unknown[] = [];
  let at = 0;
  let first = true;
  const cell = <V>(initial: () => V): [V, number] => {
    const n = at++;
    if (!(n in cells)) cells[n] = initial();
    return [cells[n] as V, n];
  };
  vi.doMock("react", async (load) => {
    const run = (effect: () => void | (() => void), needs?: readonly unknown[]) => {
      if (!follow || needs === undefined) {
        const stop = first && effect();
        if (stop) leaves.push(stop);
        return;
      }
      const [kept] = cell(() => {
        const kept: { needs?: readonly unknown[]; stop?: () => void } = {};
        leaves.push(() => kept.stop?.());
        return kept;
      });
      if (kept.needs?.length === needs.length && kept.needs.every((need, i) => Object.is(need, needs[i]))) return;
      kept.stop?.();
      kept.needs = needs;
      kept.stop = effect() || undefined;
    };
    return {
      ...(await load<typeof import("react")>()), useEffect: run, useLayoutEffect: run,
      useRef: (value: unknown) => cell(() => ({ current: value }))[0],
      useState: (value: unknown) => {
        const [now, n] = cell(() => (typeof value === "function" ? (value as () => unknown)() : value));
        return [now, (next: unknown) => { cells[n] = typeof next === "function" ? (next as (old: unknown) => unknown)(cells[n]) : next; }];
      },
      // A store is read as it is at each drawing. Without a DOM nothing would hear it change.
      useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
    };
  });
  const part = await load();
  const showNotice = vi.fn<(notice: Notice) => void>();
  let found: F | undefined;
  const Draw = () => {
    found = find(part, showNotice);
    return null;
  };
  const again = () => {
    at = 0;
    renderToStaticMarkup(createElement(Draw));
    return found;
  };
  await vi.waitFor(() => {
    again();
    first = false;
    expect(found).toBeDefined();
  });
  return { send: found!, again, showNotice, leave: () => { for (const leave of leaves) leave(); } };
}

/** Undoes what `drawn` set up, after each test. */
export function undrawn() {
  vi.doUnmock("react");
  vi.unstubAllGlobals();
  vi.resetModules();
}
