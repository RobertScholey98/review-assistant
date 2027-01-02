import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceCommand, DevicesView } from "../../src/core/devices/types";
import { fail, ok, type Result } from "../../src/core/types";
import { createApi } from "../../src/renderer/api";
import { phoneAccess } from "../../src/renderer/phones/access";

const HOST = "host.example.ts.net:7443";
const off: DevicesView = { enabled: false, host: null, listening: false, problem: null, devices: [], pairing: null };
const on: DevicesView = { ...off, enabled: true, host: HOST };
const pairing: DevicesView = {
  ...on, listening: true,
  pairing: { link: `revdoc://pair?v=1&url=https://${HOST}&host=h_example&key=k&secret=s`, expiresAt: "2027-01-02T10:05:00.000Z", capabilities: ["read", "review", "direct"], candidate: null },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Resolves when the test says so, so that answers can be given out of the order they were asked in. */
function held<T>() {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { answer = resolve; });
  return { promise, answer };
}

/** A host whose answers the test gives. Each call waits in `reads` or `commands` until it is answered. */
function host() {
  const reads: { answer(result: Result<DevicesView>): Promise<void> }[] = [];
  const commands: { command: DeviceCommand; answer(result: Result<DevicesView>): Promise<void> }[] = [];
  const turn = () => new Promise<void>((done) => setTimeout(done, 0));
  const waiting = () => {
    const { promise, answer } = held<Result<DevicesView>>();
    return { promise, answer: (result: Result<DevicesView>) => (answer(result), turn()) };
  };
  return {
    reads, commands,
    devices: vi.fn(() => {
      const { promise, answer } = waiting();
      reads.push({ answer });
      return promise;
    }),
    deviceCommand: vi.fn((command: DeviceCommand) => {
      const { promise, answer } = waiting();
      commands.push({ command, answer });
      return promise;
    }),
  };
}

describe("what the window knows of phone access", () => {
  it("asks the host nothing until someone looks, then reads once", async () => {
    const from = host();
    const phones = phoneAccess(from);
    phones.heard();
    expect(from.devices).not.toHaveBeenCalled();
    expect(phones.read()).toEqual({ view: null, busy: null, refusal: null });

    const told = vi.fn();
    phones.subscribe(told);
    phones.watch();
    expect(from.devices).toHaveBeenCalledTimes(1);
    await from.reads[0]!.answer(ok(on));
    expect(phones.read().view).toEqual(on);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("reads again each time it hears that phone access may have changed, and never by itself", async () => {
    vi.useFakeTimers();
    const from = host();
    const phones = phoneAccess(from);
    phones.watch();
    from.reads[0]!.answer(ok(on));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(from.devices).toHaveBeenCalledTimes(1);

    phones.heard();
    expect(from.devices).toHaveBeenCalledTimes(2);
    from.reads[1]!.answer(ok(pairing));
    await vi.advanceTimersByTimeAsync(0);
    expect(phones.read().view).toEqual(pairing);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(from.devices).toHaveBeenCalledTimes(2);
  });

  it("reads once more for whatever it heard while a read was on its way", async () => {
    const from = host();
    const phones = phoneAccess(from);
    phones.watch();
    phones.heard();
    phones.heard();
    phones.heard();
    expect(from.devices).toHaveBeenCalledTimes(1);
    await from.reads[0]!.answer(ok(on));
    expect(from.devices).toHaveBeenCalledTimes(2);
    await from.reads[1]!.answer(ok(pairing));
    expect(from.devices).toHaveBeenCalledTimes(2);
    expect(phones.read().view).toEqual(pairing);
  });

  it("forgets what it read once nobody looks, the pairing link with it, and reads afresh for the next to look", async () => {
    const from = host();
    const phones = phoneAccess(from);
    const leave = phones.watch();
    await from.reads[0]!.answer(ok(pairing));
    leave();
    expect(phones.read().view).toBeNull();
    phones.heard();
    expect(from.devices).toHaveBeenCalledTimes(1);

    phones.watch();
    expect(phones.read().view).toBeNull();
    await from.reads[1]!.answer(ok(on));
    expect(phones.read().view).toEqual(on);
  });

  it("drops an answer that comes once nobody looks", async () => {
    const from = host();
    const phones = phoneAccess(from);
    const leave = phones.watch();
    await from.reads[0]!.answer(ok(on));
    void phones.send({ kind: "pair" });
    phones.heard();
    leave();
    await from.commands[0]!.answer(ok(pairing));
    await from.reads[1]!.answer(ok(pairing));
    expect(phones.read()).toEqual({ view: null, busy: null, refusal: null });
  });

  it("says why when the first read fails, and keeps what it has when a later one does", async () => {
    const from = host();
    const phones = phoneAccess(from);
    phones.watch();
    await from.reads[0]!.answer(fail("internal", "The device table could not be read."));
    expect(phones.read()).toEqual({ view: null, busy: null, refusal: { asked: "read", message: "The device table could not be read." } });

    phones.heard();
    await from.reads[1]!.answer(ok(on));
    expect(phones.read()).toEqual({ view: on, busy: null, refusal: null });

    phones.heard();
    await from.reads[2]!.answer(fail("unavailable", "revdoc is closing."));
    expect(phones.read()).toEqual({ view: on, busy: null, refusal: null });
  });
});

describe("what the user asks of phone access", () => {
  async function looking(view: DevicesView) {
    const from = host();
    const phones = phoneAccess(from);
    phones.watch();
    await from.reads[0]!.answer(ok(view));
    return { from, phones };
  }

  it("is sent as asked, is busy until the host answers, and shows the answer", async () => {
    const { from, phones } = await looking(on);
    const sent = phones.send({ kind: "pair", capabilities: ["read"] });
    expect(phones.read()).toEqual({ view: on, busy: "pair", refusal: null });
    expect(from.commands.map((c) => c.command)).toEqual([{ kind: "pair", capabilities: ["read"] }]);
    await from.commands[0]!.answer(ok(pairing));
    expect(await sent).toBe(true);
    expect(phones.read()).toEqual({ view: pairing, busy: null, refusal: null });
  });

  it("keeps a refusal in the host's own words, beside what was refused, until the next thing is asked", async () => {
    const { from, phones } = await looking(off);
    const refused = "Tailscale is not connected on this computer. Connect it and try again.";
    const sent = phones.send({ kind: "enable" });
    await from.commands[0]!.answer(fail("unavailable", refused));
    expect(await sent).toBe(false);
    expect(phones.read()).toEqual({ view: off, busy: null, refusal: { asked: "enable", message: refused } });

    void phones.send({ kind: "enable" });
    expect(phones.read()).toEqual({ view: off, busy: "enable", refusal: null });
    await from.commands[1]!.answer(ok(on));
    expect(phones.read()).toEqual({ view: on, busy: null, refusal: null });
  });

  it("asks one thing at a time", async () => {
    const { from, phones } = await looking(on);
    void phones.send({ kind: "pair" });
    expect(await phones.send({ kind: "disable" })).toBe(false);
    expect(from.commands).toHaveLength(1);
    expect(phones.read().busy).toBe("pair");
  });

  it("is not undone by a read that was asked before its answer and came after, which is read again", async () => {
    const { from, phones } = await looking(on);
    phones.heard();
    void phones.send({ kind: "pair" });
    await from.commands[0]!.answer(ok(pairing));
    // The read was asked before the pairing began, so what it answers may be from before it.
    await from.reads[1]!.answer(ok(on));
    expect(phones.read().view).toEqual(pairing);
    expect(from.devices).toHaveBeenCalledTimes(3);
    await from.reads[2]!.answer(ok(pairing));
    expect(phones.read().view).toEqual(pairing);
  });
});

describe("phone access on a page that reads the host's events", () => {
  it("is read again when the stream says `devices`, and not for any other event", async () => {
    vi.useFakeTimers();
    const views = [on, pairing];
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      asked.push(`${init.method} ${path}`);
      if (path === "/v1/ui/events") return new Response(new ReadableStream<Uint8Array>({ start: (controller) => void (stream = controller) }));
      return Response.json(ok(views.shift()));
    });
    const say = (text: string) => (stream.enqueue(new TextEncoder().encode(text)), vi.advanceTimersByTimeAsync(0));
    const api = createApi(() => "window");
    const phones = phoneAccess(api);
    const page = new AbortController();
    const nothing = () => {};
    const reading = api.events(
      { onOpen: nothing, onReset: nothing, onReview: nothing, onPosition: nothing, onReviews: nothing, onUpdate: nothing, onWorktree: nothing, onDevices: phones.heard },
      page.signal,
    );
    phones.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(phones.read().view).toEqual(on);

    await say('id: run.1\nevent: reviews\ndata: {}\n\nevent: update\ndata: {"kind":"idle"}\n\n');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked).toEqual(["GET /v1/ui/events", "GET /v1/ui/devices"]);

    await say("event: devices\ndata: {}\n\n");
    expect(asked).toEqual(["GET /v1/ui/events", "GET /v1/ui/devices", "GET /v1/ui/devices"]);
    expect(phones.read().view).toEqual(pairing);
    stream.close();
    page.abort();
    await vi.advanceTimersByTimeAsync(1000);
    await reading;
  });
});
