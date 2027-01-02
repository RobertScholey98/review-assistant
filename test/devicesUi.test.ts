import { afterAll, describe, expect, it } from "vitest";
import { parsePairLink, type PairReply } from "../src/core/devices/protocol";
import type { DeviceCommand, DevicesView } from "../src/core/devices/types";
import { readApi } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { testPhone } from "./deviceClient";
import { DEVICE_HOST, deviceSetup, deviceStream, LOGIN, pairPhone, send, signIn, type DeviceCtx } from "./deviceHarness";
import { disposeTemps, until } from "./helpers";
import { agent, bad, good, ui } from "./httpHarness";

/**
 * Phone access as the computer's user reaches it: the routes the Phones page of Settings calls, the event that has it
 * read again, and the signed local route behind `review device`. What a phone itself calls is in
 * `deviceListener.test.ts`.
 */
afterAll(disposeTemps);

const read = (ctx: DeviceCtx) => good(ui<DevicesView>(ctx, "GET", "/v1/ui/devices"));
const ask = (ctx: DeviceCtx, command: DeviceCommand) => good(ui<DevicesView>(ctx, "POST", "/v1/ui/devices", command));

/** The window's event stream: the names and the data of what it has heard. */
async function windowStream(ctx: DeviceCtx) {
  const ends = new AbortController();
  const res = await fetch(`${ctx.url}/v1/ui/events`, { headers: { authorization: `Bearer ${ctx.server.uiToken}` }, signal: ends.signal });
  expect(res.status).toBe(200);
  let text = "";
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of res.body!) text += decoder.decode(chunk as Uint8Array, { stream: true });
  })().catch(() => {});
  await until(() => text.length > 0, "the window's stream to open");
  const heard = () => [...text.matchAll(/^event: (\w+)\n(?:id: .*\n)?data: (.*)$/gm)].map(([, event, data]) => ({ event: event!, data: data! }));
  return {
    text: () => text,
    devices: () => heard().filter(({ event }) => event === "devices").map(({ data }) => data),
    close: () => ends.abort(),
  };
}

describe("phone access from the window", () => {
  it("is turned on, pairs a phone, revokes it and is turned off, and each answer says how things stand", async () => {
    const ctx = await deviceSetup();
    expect(await read(ctx)).toEqual({ enabled: false, host: null, listening: false, problem: null, devices: [], pairing: null });
    expect(await ask(ctx, { kind: "enable" })).toMatchObject({ enabled: true, host: DEVICE_HOST, listening: false, pairing: null });

    const shown = await ask(ctx, { kind: "pair", capabilities: ["read", "review"] });
    expect(shown).toMatchObject({ listening: true, pairing: { capabilities: ["read", "review"], candidate: null } });
    const link = parsePairLink(shown.pairing!.link)!;
    const phone = testPhone("Rover");
    const paired = await send<PairReply>(ctx, "/v1/device/pair", { body: phone.pairRequest(link) });
    if (!paired.result.ok) throw new Error(paired.result.error.message);
    const { code, device } = paired.result.data;
    expect((await read(ctx)).pairing!.candidate).toEqual({ name: "Rover", platform: "ios", login: LOGIN, code });

    const allowed = await ask(ctx, { kind: "answer", allow: true, code });
    expect(allowed).toMatchObject({ pairing: null, devices: [{ id: device, name: "Rover", login: LOGIN, capabilities: ["read", "review"], revokedAt: null }] });
    expect((await signIn(ctx, phone, link.host, device)).result).toMatchObject({ ok: true, data: { state: "ready" } });

    const revoked = await ask(ctx, { kind: "revoke", device });
    expect(revoked.devices[0]!.revokedAt).not.toBeNull();
    expect(revoked.listening).toBe(false);
    expect(await ask(ctx, { kind: "disable" })).toMatchObject({ enabled: false, listening: false });
  });

  it("shows no key, token or push token of a phone", async () => {
    const ctx = await deviceSetup();
    const phone = await pairPhone(ctx);
    await phone.post("/v1/device/push-token", { token: "push-token-of-the-phone" });
    const text = JSON.stringify(await read(ctx));
    expect(text).toContain(phone.device);
    for (const secret of [phone.token, phone.phone.key, "push-token-of-the-phone", phone.link.secret]) expect(text).not.toContain(secret);
  });

  it("refuses the wrong code and a command it does not know, and changes nothing", async () => {
    const ctx = await deviceSetup();
    expect(await bad(ui(ctx, "POST", "/v1/ui/devices", { kind: "pair" }))).toMatchObject({ code: "invalid_action", message: "Turn phone access on first." });
    await ask(ctx, { kind: "enable" });
    const link = parsePairLink((await ask(ctx, { kind: "pair" })).pairing!.link)!;
    const paired = await send<PairReply>(ctx, "/v1/device/pair", { body: testPhone("Rover").pairRequest(link) });
    if (!paired.result.ok) throw new Error(paired.result.error.message);
    const wrong = paired.result.data.code === "000000" ? "000001" : "000000";
    expect((await bad(ui(ctx, "POST", "/v1/ui/devices", { kind: "answer", allow: true, code: wrong }))).code).toBe("invalid_action");
    for (const body of [
      {}, { kind: "status" }, { kind: "allow" }, { kind: "answer", allow: true }, { kind: "answer", allow: true, code: "12345" }, { kind: "answer", code: paired.result.data.code },
      { kind: "pair", capabilities: ["write"] }, { kind: "revoke", device: "desktop" }, { kind: "enable", host: "elsewhere.example:7443" },
    ]) expect(await bad(ui(ctx, "POST", "/v1/ui/devices", body)), JSON.stringify(body)).toMatchObject({ status: 400, code: "usage" });
    const after = await read(ctx);
    expect(after.devices).toEqual([]);
    expect(after.pairing!.candidate!.code).toBe(paired.result.data.code);
  });

  it("has the window read again each time it changes, and the event itself says nothing", async () => {
    const ctx = await deviceSetup();
    const window = await windowStream(ctx);
    const grows = async (what: string, step: () => Promise<unknown>) => {
      const before = window.devices().length;
      await step();
      await until(() => window.devices().length > before, `an event after ${what}`);
    };
    await grows("turning it on", () => ask(ctx, { kind: "enable" }));
    let link = "";
    await grows("showing a code", async () => (link = (await ask(ctx, { kind: "pair" })).pairing!.link));
    const phone = testPhone("Rover");
    const parsed = parsePairLink(link)!;
    let reply: PairReply | null = null;
    await grows("a phone scanning it", async () => {
      const paired = await send<PairReply>(ctx, "/v1/device/pair", { body: phone.pairRequest(parsed) });
      if (paired.result.ok) reply = paired.result.data;
    });
    await grows("allowing it", () => ask(ctx, { kind: "answer", allow: true, code: reply!.code }));
    await grows("revoking it", () => ask(ctx, { kind: "revoke", device: reply!.device }));
    await grows("turning it off", () => ask(ctx, { kind: "disable" }));
    expect(new Set(window.devices())).toEqual(new Set(["{}"]));
    expect(window.text()).not.toContain(parsed.secret);
    window.close();
  });

  it("writes a pairing to the log and never its link", async () => {
    const ctx = await deviceSetup();
    const phone = await pairPhone(ctx, undefined, "Rover");
    await ask(ctx, { kind: "revoke", device: phone.device });
    const log = ctx.logged.join("\n");
    expect(log).toContain("a pairing code was shown");
    expect(log).toContain(`pairing allowed: "Rover" (ios), ${LOGIN}`);
    expect(log).toContain(`device revoked: ${phone.device}`);
    for (const secret of [phone.link.secret, phone.token, "revdoc://"]) expect(log).not.toContain(secret);
  });
});

describe("who can turn phone access on and pair", () => {
  it("is not an agent, a phone, or a caller with no proof", async () => {
    const ctx = await deviceSetup();
    const phone = await pairPhone(ctx);
    const stream = await deviceStream(ctx, phone.token);
    for (const command of [{ kind: "pair" }, { kind: "disable" }, { kind: "revoke", device: phone.device }]) {
      expect((await bad(agent(ctx, "POST", "/v1/ui/devices", command))).status, command.kind).toBe(401);
      const withPhone = await fetch(`${ctx.url}/v1/ui/devices`, { method: "POST", headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" }, body: JSON.stringify(command) });
      expect(withPhone.status, command.kind).toBe(401);
      const none = await fetch(`${ctx.url}/v1/ui/devices`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command) });
      expect(none.status, command.kind).toBe(401);
    }
    expect((await bad(agent(ctx, "GET", "/v1/ui/devices"))).status).toBe(401);
    expect(await read(ctx)).toMatchObject({ enabled: true, pairing: null, devices: [{ id: phone.device, revokedAt: null }] });
    expect(stream.ended()).toBe(false);
  });

  it("is a local command only with the home's own signature over what it asks, and only for the host it means", async () => {
    const ctx = await deviceSetup();
    const api = readApi(ctx.home)!;
    const host = { pid: api.pid, startedAt: api.startedAt };
    const path = "/v1/local/devices";
    const post = async (body: unknown, grant: string | null) => {
      const res = await fetch(`${ctx.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(grant !== null && { "x-review-grant": grant }) }, body: JSON.stringify(body) });
      return { status: res.status, result: await res.json() as { ok: boolean; data?: DevicesView; error?: { code: string } } };
    };
    const enable = { ...host, command: { kind: "enable" } };
    for (const grant of [null, "", ctx.server.uiToken, localSignature(ctx.home, path, { ...host, command: { kind: "status" } }), localSignature(ctx.home, "/v1/local/attach", enable)])
      expect((await post(enable, grant)).status, String(grant)).toBe(401);
    const elsewhere = { ...host, pid: host.pid + 1, command: { kind: "enable" } };
    expect((await post(elsewhere, localSignature(ctx.home, path, elsewhere))).result.error!.code).toBe("not_found");
    expect((await read(ctx)).enabled).toBe(false);

    const grant = localSignature(ctx.home, path, enable);
    expect((await post(enable, grant)).result).toMatchObject({ ok: true, data: { enabled: true, host: DEVICE_HOST } });
    // A signature is good once, so a copy of it turns nothing on again.
    await ask(ctx, { kind: "disable" });
    expect((await post(enable, grant)).status).toBe(401);
    expect((await read(ctx)).enabled).toBe(false);
  });
});
