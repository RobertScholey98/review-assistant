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
 * What the first element in a drawing that `is` the one looked for draws in its turn. A part that stands in another as
 * an element was not drawn with it, so a test that is about the inner one draws it here, in the same drawing.
 */
export function partOf(node: ReactNode, is: (props: Props) => boolean): ReactNode {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = partOf(child as ReactNode, is);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const element = node as ReactElement<Props> | null;
  const props = element?.props;
  if (!props || typeof props !== "object") return undefined;
  return is(props) ? (element!.type as (props: Props) => ReactNode)(props) : partOf(props["children"] as ReactNode, is);
}

/**
 * Draws a part without a DOM. Its state and refs last from one drawing to the next, effects run at once and only the
 * first time, and `leave` is what React does as the part unmounts. `find` returns what the test wants of the drawing,
 * such as what the user then presses, or nothing while it isn't there yet. `send` is what it found first, and `again`
 * draws the part as it is now and finds anew.
 *
 * With `follow`, an effect that names what it depends on runs again in the drawing where one of those has changed, after
 * what it gave back the time before, and a value or a function that is kept by what it depends on is kept from one
 * drawing to the next. That is for a part whose effect is what the test is about, such as a read that a changed key has
 * to start again, or a part that tells by a kept value whether its read is the current one.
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
    const same = (a: readonly unknown[] | undefined, b: readonly unknown[]) => a?.length === b.length && a.every((need, i) => Object.is(need, b[i]));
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
      if (same(kept.needs, needs)) return;
      kept.stop?.();
      kept.needs = needs;
      kept.stop = effect() || undefined;
    };
    const keep = <V>(make: () => V, needs: readonly unknown[]): V => {
      const [kept] = cell<{ needs?: readonly unknown[]; value?: V }>(() => ({}));
      if (!same(kept.needs, needs)) Object.assign(kept, { needs, value: make() });
      return kept.value as V;
    };
    return {
      ...(await load<typeof import("react")>()), useEffect: run, useLayoutEffect: run,
      ...(follow && { useMemo: keep, useCallback: <V>(made: V, needs: readonly unknown[]) => keep(() => made, needs) }),
      useRef: (value: unknown) => cell(() => ({ current: value }))[0],
      useState: (value: unknown) => {
        const [now, n] = cell(() => (typeof value === "function" ? (value as () => unknown)() : value));
        return [now, (next: unknown) => { cells[n] = typeof next === "function" ? (next as (old: unknown) => unknown)(cells[n]) : next; }];
      },
      // Effects run while the part is drawn here, which is where React forbids calling such a function.
      useEffectEvent: (heard: unknown) => heard,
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
