import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STOP_INPUT } from "../../src/core/types";
import type { AppWindow } from "../../src/renderer/panes/windows";

/** A window as far as its input goes: a root that can be made inert, and one field that has the keyboard. */
function made() {
  const root = { inert: false };
  const document = { documentElement: root, activeElement: null as unknown };
  const field = {
    blur: () => { document.activeElement = null; },
    // An element inside an inert root can't take the keyboard.
    focus: () => { if (!root.inert) document.activeElement = field; },
  };
  document.activeElement = field;
  const view = Object.assign(new EventTarget(), { document });
  return { view, root, field, has: () => document.activeElement === field };
}
const key = () => new Event("keydown", { cancelable: true });

let main: ReturnType<typeof made>;
let windows: typeof import("../../src/renderer/panes/windows");
const tell = (stop: boolean) => main.view.dispatchEvent(new CustomEvent(STOP_INPUT, { detail: stop }));

beforeEach(async () => {
  vi.resetModules();
  main = made();
  vi.stubGlobal("window", main.view);
  windows = await import("../../src/renderer/panes/windows");
});
afterEach(() => { vi.unstubAllGlobals(); });

it("takes no keys or clicks while the desktop says so, and gives the keyboard back where it was", () => {
  const shortcut = vi.fn();
  main.view.addEventListener("keydown", shortcut);
  tell(true);
  tell(true);
  expect([main.root.inert, main.has()]).toEqual([true, false]);
  const stopped = key();
  main.view.dispatchEvent(stopped);
  expect([shortcut.mock.calls.length, stopped.defaultPrevented]).toEqual([0, true]);

  tell(false);
  expect([main.root.inert, main.has()]).toEqual([false, true]);
  const taken = key();
  main.view.dispatchEvent(taken);
  expect([shortcut.mock.calls.length, taken.defaultPrevented]).toEqual([1, false]);
});

it("changes nothing when it is told to go on and was never stopped", () => {
  main.field.blur();
  tell(false);
  expect([main.root.inert, main.has()]).toEqual([false, false]);
});

it("stops the windows that hold panes with the main one", () => {
  const pane = made();
  const all = [main, pane].map(({ view }, n) => ({ id: String(n), name: "", view, document: view.document }) as unknown as AppWindow);
  windows.stopInput(true, all);
  expect([main.root.inert, pane.root.inert, pane.has()]).toEqual([true, true, false]);
  windows.stopInput(false);
  expect([main.root.inert, pane.root.inert, pane.has()]).toEqual([false, false, true]);
});
