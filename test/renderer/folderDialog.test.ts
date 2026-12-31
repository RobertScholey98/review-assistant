import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../src/renderer/api";

const click = { type: "click" };
/** A button hands its click to whatever it is given as a handler. */
const press = (handler: (event: typeof click) => Promise<unknown>) => handler(click);

function server() {
  const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: false, error: { code: "unavailable", message: "This server has no window." } }));
  vi.stubGlobal("fetch", send);
  return send;
}

afterEach(() => vi.unstubAllGlobals());

it("answers the folder chosen in the desktop app's dialog, and null when it was cancelled", async () => {
  const send = server();
  const pickFolder = vi.fn<(...given: unknown[]) => Promise<string | null>>().mockResolvedValueOnce("/work/project").mockResolvedValueOnce(null);
  // The bridge is found when the folder is asked for, not when the client is made.
  const api = createApi(() => "window");
  vi.stubGlobal("reviewDesktop", { pickFolder });
  expect(await press(api.pickFolder)).toEqual({ ok: true, data: { path: "/work/project" } });
  expect(await press(api.pickFolder)).toEqual({ ok: true, data: { path: null } });
  expect(pickFolder.mock.calls).toEqual([[], []]);
  expect(send).not.toHaveBeenCalled();
});

it("says to paste the path when the desktop app's dialog fails", async () => {
  const send = server();
  vi.stubGlobal("reviewDesktop", { pickFolder: () => Promise.reject(new Error("No handler registered for 'desktop:pick-folder'")) });
  expect(await createApi(() => "window").pickFolder()).toEqual({
    ok: false,
    error: { code: "unavailable", message: "The folder dialog couldn't be opened. Paste the folder's path instead." },
  });
  expect(send).not.toHaveBeenCalled();
});

it("asks the server for the folder where there is no desktop app", async () => {
  const send = server();
  expect(await press(createApi(() => "window").pickFolder)).toEqual({ ok: false, error: { code: "unavailable", message: "This server has no window." } });
  expect(send.mock.calls.map(([path, init]) => [init.method, path, init.body])).toEqual([["POST", "/v1/ui/pick-folder", undefined]]);
});
