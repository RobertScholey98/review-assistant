import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/commands";
import { parsePairLink, type PairReply } from "../src/core/devices/protocol";
import type { DevicesView } from "../src/core/devices/types";
import { testPhone } from "./deviceClient";
import { DEVICE_HOST, deviceSetup, LOGIN, pairPhone, send, signIn, type DeviceCtx } from "./deviceHarness";
import { disposeTemps } from "./helpers";

/**
 * `review device` against a real host in this process, with a stand-in for Tailscale. No test may start a host of its
 * own, so the step that spawns one refuses.
 */
vi.mock("../src/server/hostClient", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/server/hostClient")>();
  return {
    ...original,
    connectHost: (options: import("../src/server/hostClient").ConnectOptions = {}) =>
      original.connectWith(() => {
        throw new Error("this test starts no host");
      }, options, { startMs: 2000, exitGraceMs: 100, pollMs: 10 }),
  };
});

afterAll(disposeTemps);

let saved: NodeJS.ProcessEnv = {};
let ctx: DeviceCtx;

beforeEach(async () => {
  saved = { ...process.env };
  // This run may itself be inside a shell that revdoc manages, and the command reads these.
  for (const name of ["REVIEW_APP", "REVIEW_RUNTIME", "REVIEW_MANAGED", "REVIEW_WRITER_TOKEN", "T3CODE_THREAD_ID", "NO_COLOR"]) delete process.env[name];
  ctx = await deviceSetup();
  process.env.REVIEW_HOME = ctx.home;
});

afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value;
});

type Run = { readonly code: number; readonly out: string; readonly err: string };

async function run(...argv: string[]): Promise<Run> {
  let out = "";
  let err = "";
  const keep = (to: (text: string) => void) =>
    ((chunk: string | Uint8Array): boolean => {
      to(String(chunk));
      return true;
    }) as typeof process.stdout.write;
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(keep((text) => (out += text)));
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(keep((text) => (err += text)));
  try {
    return { code: await runCli(["device", ...argv]), out, err };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

const json = async <T>(...argv: string[]): Promise<T> => {
  const ran = await run(...argv, "--json");
  const result = JSON.parse(ran.out) as { ok: boolean; data: T };
  if (!result.ok) throw new Error(ran.out);
  return result.data;
};

describe("review device", () => {
  it("turns phone access on and off, and says how it stands", async () => {
    expect(await run("status")).toEqual({ code: 0, out: "Phone access is off. Run review device on to turn it on.\n", err: "" });
    expect(await run("on")).toEqual({ code: 0, out: `Phone access is on at https://${DEVICE_HOST}. No phone is paired, so nothing is listening yet.\n`, err: "" });
    expect(ctx.tailscale.serve().Web).toHaveProperty([DEVICE_HOST]);
    expect((await run("off")).out).toBe("Phone access is off. Run review device on to turn it on.\n");
    expect(ctx.tailscale.serve().Web).toEqual({});
  });

  it("says what to run when a phone is to be paired and phone access is off", async () => {
    expect(await run("pair")).toEqual({ code: 1, out: "", err: "error invalid_action: Phone access is off. Run review device on first.\n" });
  });

  it("pairs a phone: shows a code to scan, then the six digits to compare, and pairs on allow", async () => {
    await run("on");
    const shown = await run("pair");
    expect(shown.code).toBe(0);
    const linkLine = shown.out.split("\n").find((line) => line.startsWith("revdoc://pair?"))!;
    const link = parsePairLink(linkLine)!;
    expect(link).toMatchObject({ url: `https://${DEVICE_HOST}` });
    // The code is drawn in blocks above the link, with no colour codes when the output is not a terminal.
    expect(shown.out).toMatch(/[█▀▄]/);
    expect(shown.out).not.toContain("\u001b[");

    const phone = testPhone("Sam’s iPhone");
    const reply = await send<PairReply>(ctx, "/v1/device/pair", { body: phone.pairRequest(link) });
    const { code, device } = (reply.result as { data: PairReply }).data;

    const waiting = await run("status");
    expect(waiting.out).toContain(`"Sam’s iPhone" (ios, ${LOGIN}) is waiting to be paired. Its code is ${code}.`);
    expect(waiting.out).toContain(`run review device allow ${code}`);
    // Only the command that asked for the link prints it.
    expect(waiting.out).not.toContain(link.secret);
    const status = await json<DevicesView>("status");
    expect(status.pairing).toMatchObject({ candidate: { code } });
    expect(JSON.stringify(status)).not.toContain(link.secret);

    const wrong = code === "000000" ? "000001" : "000000";
    const refused = await run("allow", wrong);
    expect(refused).toMatchObject({ code: 1, out: "" });
    expect(refused.err).toContain("not the code");
    expect(ctx.server.devices.view().devices).toEqual([]);

    const allowed = await run("allow", code);
    expect(allowed.code).toBe(0);
    expect(allowed.out).toMatch(/^Paired\.\n/);
    expect(allowed.out).toContain(`${device}  "Sam’s iPhone" (ios, ${LOGIN}): may read, decide and direct the writer`);
    expect((await signIn(ctx, phone, link.host, device)).result).toMatchObject({ ok: true, data: { state: "ready" } });
  });

  it("gives the link to a program that asks for JSON, and pairs for less when told to", async () => {
    await run("on");
    const all = await json<DevicesView>("pair");
    expect(parsePairLink(all.pairing!.link)).not.toBeNull();
    expect(all.pairing!.capabilities).toEqual(["read", "review", "direct"]);
    expect((await json<DevicesView>("pair", "--read-only")).pairing!.capabilities).toEqual(["read"]);
    expect((await json<DevicesView>("pair", "--no-direct")).pairing!.capabilities).toEqual(["read", "review"]);
    expect((await run("cancel")).out).toMatch(/^The pairing code is withdrawn\.\n/);
    expect(ctx.server.devices.view().pairing).toBeNull();
  });

  it("denies a phone that shows another code, and revokes one that was paired", async () => {
    const paired = await pairPhone(ctx);
    const link = parsePairLink((await json<DevicesView>("pair")).pairing!.link)!;
    const other = testPhone("Someone’s phone");
    const reply = await send<PairReply>(ctx, "/v1/device/pair", { body: other.pairRequest(link) });
    const { code } = (reply.result as { data: PairReply }).data;
    const denied = await run("deny", code);
    expect(denied.out).toMatch(/^Refused\. The phone was not paired\.\n/);
    expect(ctx.server.devices.view().devices.map((device) => device.id)).toEqual([paired.device]);

    const revoked = await run("revoke", paired.device);
    expect(revoked.code).toBe(0);
    expect(revoked.out).toMatch(/^Revoked\. The phone's sessions have ended, and it can't sign in again\.\n/);
    expect(revoked.out).toContain("Revoked:\n");
    // It was the only phone, so nothing listens for phones now.
    expect(ctx.server.devices.view()).toMatchObject({ listening: false, devices: [{ id: paired.device, revokedAt: expect.any(String) }] });
    expect(await run("revoke", `d_${"z".repeat(22)}`)).toEqual({ code: 1, out: "", err: "error not_found: No phone with that ID is paired with this computer.\n" });
  });

  it("is closed to a writer, which is refused before any host is asked", async () => {
    for (const env of [{ REVIEW_MANAGED: "1" }, { REVIEW_WRITER_TOKEN: "the-grant-of-one-run" }]) {
      Object.assign(process.env, env);
      for (const argv of [["status"], ["on"], ["off"], ["pair"], ["cancel"], ["allow", "123456"], ["deny", "123456"], ["revoke", "d_x"]]) {
        expect(await run(...argv), argv.join(" ")).toEqual({ code: 1, out: "", err: "error invalid_action: A writer can't read or change phone access. Only the person running revdoc can.\n" });
      }
      for (const name of Object.keys(env)) delete process.env[name];
    }
    expect(ctx.tailscale.asked).toEqual([]);
    expect(ctx.server.devices.view().enabled).toBe(false);
  });

  it("refuses what it can't read, and asks the host nothing", async () => {
    for (const [argv, says] of [
      [["frob"], 'not "frob"'],
      [["allow"], "takes the six digits the phone shows"],
      [["allow", "12345"], "takes the six digits the phone shows"],
      [["deny", "abcdef"], "takes the six digits the phone shows"],
      [["revoke"], "takes the phone's ID"],
      [["status", "extra"], "takes nothing after it"],
      [["on", "--read-only"], "only apply to review device pair"],
      [[], "review device takes"],
    ] as const) {
      const ran = await run(...argv);
      expect(ran.code, argv.join(" ")).toBe(2);
      expect(ran.err, argv.join(" ")).toContain(says);
    }
    expect(ctx.tailscale.asked).toEqual([]);
  });
});
