import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceCommand, DevicesView, DeviceView, PairingView } from "../../src/core/devices/types";
import { NO_PREFS } from "../../src/core/prefs";
import { qrCode, qrPath } from "../../src/core/qr";
import { fail, ok, type Result } from "../../src/core/types";
import { phoneAccess, type PhoneState } from "../../src/renderer/phones/access";
import { SettingsDialog } from "../../src/renderer/Settings";
import { localTimestamp } from "../../src/renderer/time";
import { drawn, propsOf, undrawn } from "./drawn";

const now = Date.parse("2027-01-02T10:00:00.000Z");
vi.mock(import("../../src/renderer/time"), async (load) => ({ ...(await load()), useNow: () => now }));
// A dialog draws into a portal, and there is none without a DOM. Here it draws where it stands.
vi.mock("@/components/ui/dialog", () => {
  const plain = ({ children, heading }: { children?: ReactNode; heading?: ReactNode }) => createElement("div", null, heading, children);
  return {
    Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? children : null),
    DialogContent: plain, DialogHeader: plain, DialogBody: plain, DialogFooter: plain, DialogDescription: plain,
  };
});
afterEach(undrawn);

const HOST = "host.example.ts.net:7443";
const SECRET = "single-use-secret";
const link = `revdoc://pair?v=1&url=https://${HOST}&host=h_example&key=k&secret=${SECRET}`;
const off: DevicesView = { enabled: false, host: null, listening: false, problem: null, devices: [], pairing: null };
const on: DevicesView = { ...off, enabled: true, host: HOST };
const offer: PairingView = { link, expiresAt: "2027-01-02T10:05:00.000Z", capabilities: ["read", "review", "direct"], candidate: null };
const candidate = { name: "Test phone", platform: "ios", login: "owner@example.com", code: "042917" } as const;
const waiting: DevicesView = { ...on, pairing: { ...offer, candidate } };
const phone: DeviceView = {
  id: "d_phone", name: "Test phone", platform: "ios", login: "owner@example.com", capabilities: ["read", "review", "direct"],
  pairedAt: "2026-12-30T09:00:00.000Z", lastSeenAt: "2027-01-02T09:55:00.000Z", revokedAt: null,
};

/** Settings on its Phones page, over a host that gives these answers in turn. */
async function settings(answers: { view: Result<DevicesView>; asked?: DeviceCommand; answer?: Result<DevicesView> }) {
  const phones = phoneAccess({ devices: async () => answers.view, deviceCommand: async () => answers.answer! });
  phones.watch();
  await vi.waitFor(() => expect(phones.read()).not.toMatchObject({ view: null, refusal: null }));
  if (answers.asked) await phones.send(answers.asked);
  return renderToStaticMarkup(createElement(SettingsDialog, {
    open: true, pageId: "phones", setPageId: vi.fn(), onOpenChange: vi.fn(), prefs: NO_PREFS, save: vi.fn(), about: null, phones,
    updates: { state: null, check: vi.fn(), download: vi.fn(), install: vi.fn() } as never,
  }));
}
const shows = (view: DevicesView) => settings({ view: ok(view) });
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const state = (view: DevicesView): PhoneState => ({ view, busy: null, refusal: null });

describe("the Phones page of Settings", () => {
  it("says what phone access is while it is off, and offers only to turn it on", async () => {
    const html = await shows(off);
    expect(words(html)).toContain("A paired phone on the same tailnet can read reviews, decide and direct the writer. It needs Tailscale on this computer and on the phone.");
    expect(html).toMatch(/aria-checked="false"[^>]*data-phone-access|data-phone-access[^>]*aria-checked="false"/);
    expect(html).not.toContain("data-pair-phone");
    expect(html).not.toContain("data-paired-phones");
  });

  it("shows why the host refused to turn it on, in the host's words", async () => {
    const refused = "HTTPS certificates are off for this tailnet, so a phone could not connect.";
    const html = await settings({ view: ok(off), asked: { kind: "enable" }, answer: fail("unavailable", refused) });
    expect(html).toContain('role="alert"');
    expect(words(html)).toContain(refused);
  });

  it("says why phone access couldn't be read", async () => {
    const html = await settings({ view: fail("internal", "The device table could not be read.") });
    expect(words(html)).toContain("The device table could not be read.");
    expect(html).not.toContain("data-phone-access");
  });

  it("shows the address while it is on, and that no phone is paired", async () => {
    const html = await shows(on);
    expect(words(html)).toContain(HOST);
    expect(words(html)).toContain("No phone is paired.");
    expect(html).toContain("data-pair-phone");
    expect(html).not.toContain('data-slot="callout"');
  });

  it("shows what is wrong, on or off, with a way to try again only while it is on", async () => {
    const problem = "Port 47443 on this computer could not be opened for phones.";
    const html = await shows({ ...on, problem });
    expect(words(html)).toContain(problem);
    expect(html).toContain("data-phone-retry");
    const left = await shows({ ...off, host: HOST, problem });
    expect(words(left)).toContain(problem);
    expect(left).not.toContain("data-phone-retry");
  });

  it("lists each paired phone with what it may do, and leaves out the revoked", async () => {
    const html = await shows({ ...on, devices: [
      phone,
      { ...phone, id: "d_reader", name: "Reader", platform: "android", capabilities: ["read"], lastSeenAt: null },
      { ...phone, id: "d_gone", name: "Old phone", revokedAt: "2027-01-01T09:00:00.000Z" },
    ] });
    const text = words(html);
    expect(text).toContain("Test phone iOS · owner@example.com");
    expect(text).toContain("Can read, decide and direct the writer");
    expect(text).toContain(`Paired ${localTimestamp(phone.pairedAt)} · Last seen 5m ago`);
    expect(text).toContain("Reader Android · owner@example.com");
    expect(text).toContain("Can read only");
    expect(text).toContain("Not seen yet");
    expect(text).not.toContain("Old phone");
    expect(html.match(/data-revoke-phone/g)).toHaveLength(2);
  });

  it("draws the pairing link as a QR code, and has its text nowhere", async () => {
    const html = await shows({ ...on, pairing: offer });
    expect(html).toContain(qrPath(qrCode(link)));
    expect(html).not.toContain("revdoc://");
    expect(html).not.toContain(SECRET);
    expect(words(html)).toContain(`It runs out at ${localTimestamp(offer.expiresAt).slice(-5)}.`);
    expect(html).toContain("data-show-link");
    expect(html).toContain("data-cancel-pairing");
    expect(html).not.toContain("data-allow-phone");
  });

  it("shows the phone that scanned, its code, and Allow and Deny in the QR code's place", async () => {
    const html = await shows(waiting);
    const text = words(html);
    expect(text).toContain("Test phone iOS · owner@example.com");
    expect(text).toContain("042917");
    expect(text).toContain("Allow it only if the phone shows the same code.");
    expect(html).toContain("data-allow-phone");
    expect(html).toContain("data-deny-phone");
    expect(html).not.toContain("data-pairing-qr");
    expect(html).not.toContain("data-show-link");
    expect(html).not.toContain(SECRET);
  });

  it("shows a phone's name as the text it is, whatever is in it", async () => {
    const name = '<img src=x onerror="alert(1)"> **bold**';
    for (const view of [{ ...on, pairing: { ...offer, candidate: { ...candidate, name } } }, { ...on, devices: [{ ...phone, name }] }]) {
      const html = await shows(view);
      expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; **bold**");
      expect(html).not.toContain("<img");
    }
  });
});

describe("what a press on the Phones page does", () => {
  const load = () => import("../../src/renderer/phones/Phones");
  const press = (node: ReactNode, hook: string) => propsOf(node, (props) => hook in props)?.["onClick"] as (() => void) | undefined;

  it("answers with the code that is shown", async () => {
    for (const [hook, allow] of [["data-allow-phone", true], ["data-deny-phone", false]] as const) {
      const send = vi.fn(async () => true);
      const { send: click } = await drawn(load, ({ PairPhone }) => press(PairPhone({ state: state(waiting), send }), hook));
      click();
      expect(send.mock.calls).toEqual([[{ kind: "answer", allow, code: "042917" }]]);
      undrawn();
    }
  });

  it("pairs with everything until the user chooses less", async () => {
    const send = vi.fn(async () => true);
    const page = await drawn(load, ({ PairPhone }) => {
      const node = PairPhone({ state: state(on), send });
      return { pair: press(node, "data-pair-phone")!, choose: propsOf(node, (props) => props["itemData"] === "phone-access-level")!["onValueChange"] as (value: string) => void };
    });
    page.send.pair();
    page.send.choose("read");
    page.again()!.pair();
    page.again()!.choose("review");
    page.again()!.pair();
    expect(send.mock.calls).toEqual([
      [{ kind: "pair", capabilities: ["read", "review", "direct"] }],
      [{ kind: "pair", capabilities: ["read"] }],
      [{ kind: "pair", capabilities: ["read", "review"] }],
    ]);
  });

  it("shows the link once asked, and hides it again", async () => {
    const page = await drawn(load, ({ PairingCode }) => {
      const node = PairingCode({ pairing: offer, busy: false, send: vi.fn(async () => true) });
      return { toggle: press(node, "data-show-link")!, text: propsOf(node, (props) => "data-pairing-link" in props)?.["children"] };
    });
    expect(page.send.text).toBeUndefined();
    page.send.toggle();
    expect(page.again()!.text).toBe(link);
    page.again()!.toggle();
    expect(page.again()!.text).toBeUndefined();
  });

  it("revokes only once the user has confirmed, and the phone they chose", async () => {
    const send = vi.fn(async () => true);
    const view = { ...on, devices: [phone] };
    const page = await drawn(load, ({ PairedPhones }) => {
      const node = PairedPhones({ state: state(view), send, now });
      return { ask: press(node, "data-revoke-phone")!, confirm: press(node, "data-revoke-confirm") };
    });
    expect(page.send.confirm).toBeUndefined();
    page.send.ask();
    expect(send).not.toHaveBeenCalled();
    page.again()!.confirm!();
    expect(send.mock.calls).toEqual([[{ kind: "revoke", device: "d_phone" }]]);
    expect(page.again()!.confirm).toBeUndefined();
  });

  it("looks at the host while the page shows, and lets go as it leaves", async () => {
    const leave = vi.fn();
    const phones = { ...phoneAccess({} as never), watch: vi.fn(() => leave) };
    const shown = await drawn(load, ({ usePhones }) => usePhones(phones, true));
    expect(phones.watch).toHaveBeenCalledTimes(1);
    shown.leave();
    expect(leave).toHaveBeenCalledTimes(1);
    undrawn();
    await drawn(load, ({ usePhones }) => usePhones(phones, false));
    expect(phones.watch).toHaveBeenCalledTimes(1);
  });
});
