import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SERVE_PORT, runTailscale, serveOff, serveOn, tailnetName, tailscaleCommand, type RunTailscale } from "../src/server/tailscale";
import { TAILNET_NAME as NAME, fakeTailscale as fake, type Serve } from "./fakeTailscale";

/** What this Mac served when the plan was written: another program on 443. */
const OTHER_ON_443: Serve = { TCP: { "443": { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3773" } } } } };

describe("turning Tailscale Serve on for phones", () => {
  it("reads what Serve does first, adds port 7443 beside what is there, and never resets", async () => {
    const tailscale = fake(OTHER_ON_443);
    expect(await serveOn(tailscale.run, NAME, 47443)).toEqual({ ok: true, data: null });
    expect(tailscale.asked).toEqual(["serve status --json", `serve --bg --https=${SERVE_PORT} http://127.0.0.1:47443`, "serve status --json"]);
    expect(tailscale.asked.join(" ")).not.toContain("reset");
    expect(tailscale.serve().Web![`${NAME}:443`]).toEqual(OTHER_ON_443.Web![`${NAME}:443`]);
    expect(tailscale.serve().TCP!["443"]).toEqual({ HTTPS: true });
  });

  it("changes nothing when the port is ours already", async () => {
    const tailscale = fake(OTHER_ON_443);
    await serveOn(tailscale.run, NAME, 47443);
    tailscale.asked.length = 0;
    expect(await serveOn(tailscale.run, NAME, 47443)).toEqual({ ok: true, data: null });
    expect(tailscale.asked).toEqual(["serve status --json"]);
  });

  it("refuses, and changes nothing, when port 7443 already does something else", async () => {
    for (const taken of [
      { TCP: { "7443": { HTTPS: true } }, Web: { [`${NAME}:7443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } },
      { TCP: { "7443": { HTTPS: true } }, Web: { [`${NAME}:7443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:47443" }, "/other": { Path: "/tmp" } } } } },
      { TCP: { "7443": { TCPForward: "127.0.0.1:47443" } } },
      { TCP: { "7443": { HTTP: true } }, Web: { [`${NAME}:7443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:47443" } } } } },
      { TCP: { "7443": { HTTPS: true } }, Web: { [`other.example.ts.net:7443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:47443" } } } } },
    ] satisfies Serve[]) {
      const tailscale = fake(taken);
      expect(await serveOn(tailscale.run, NAME, 47443)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
      expect(tailscale.asked).toEqual(["serve status --json"]);
      expect(tailscale.serve()).toEqual(taken);
    }
  });

  it("refuses a port that Funnel publishes to the internet", async () => {
    const tailscale = fake({ AllowFunnel: { [`${NAME}:7443`]: true } });
    expect(await serveOn(tailscale.run, NAME, 47443)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(tailscale.asked).toEqual(["serve status --json"]);
  });

  it("refuses a port that a serve or a funnel running in a terminal has now", async () => {
    const session = (held: object) => async (args: readonly string[]) => {
      if (args.join(" ") !== "serve status --json") throw new Error(`asked: ${args.join(" ")}`);
      return JSON.stringify({ Foreground: { "a-session": held } });
    };
    const serving = { TCP: { 7443: { HTTPS: true } }, Web: { [`${NAME}:7443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } };
    expect(await serveOn(session(serving), NAME, 47443)).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringContaining("something else") } });
    expect(await serveOn(session({ ...serving, AllowFunnel: { [`${NAME}:7443`]: true } }), NAME, 47443)).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringContaining("Funnel") } });
  });

  it("says so when Serve answered and did not take the port, or can't be read", async () => {
    const ignores: RunTailscale = async (args) => (args[1] === "status" ? "{}" : "");
    expect(await serveOn(ignores, NAME, 47443)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const garbled: RunTailscale = async () => "not json";
    expect(await serveOn(garbled, NAME, 47443)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const missing: RunTailscale = async () => { throw new Error("The tailscale command was not found."); };
    expect(await serveOn(missing, NAME, 47443)).toMatchObject({ ok: false, error: { code: "unavailable", message: expect.stringContaining("not found") } });
  });
});

describe("turning Tailscale Serve off for phones", () => {
  it("removes our port and leaves the others", async () => {
    const tailscale = fake(OTHER_ON_443);
    await serveOn(tailscale.run, NAME, 47443);
    expect(await serveOff(tailscale.run, NAME, 47443)).toEqual({ ok: true, data: null });
    expect(tailscale.serve()).toEqual(OTHER_ON_443);
    expect(tailscale.asked.at(-1)).toBe(`serve --https=${SERVE_PORT} off`);
  });

  it("leaves a port 7443 that is not ours, and does nothing when there is none", async () => {
    const theirs: Serve = { TCP: { "7443": { HTTPS: true } }, Web: { [`${NAME}:7443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } };
    const taken = fake(theirs);
    expect(await serveOff(taken.run, NAME, 47443)).toEqual({ ok: true, data: null });
    expect(taken.serve()).toEqual(theirs);
    expect(taken.asked).toEqual(["serve status --json"]);
    const empty = fake();
    expect(await serveOff(empty.run, NAME, 47443)).toEqual({ ok: true, data: null });
    expect(empty.asked).toEqual(["serve status --json"]);
  });
});

describe("this computer's name in the tailnet", () => {
  it("is its DNS name, without the closing dot", async () => {
    expect(await tailnetName(fake().run)).toEqual({ ok: true, data: NAME });
  });

  it("is refused, with what to do, when Tailscale is not connected, has no name, or has no certificate for it", async () => {
    const stopped = await tailnetName(fake({}, { BackendState: "Stopped", Self: { DNSName: `${NAME}.` }, CertDomains: [NAME] }).run);
    expect(stopped).toMatchObject({ ok: false, error: { code: "unavailable", message: expect.stringContaining("not connected") } });
    const nameless = await tailnetName(fake({}, { BackendState: "Running", Self: { DNSName: "" }, CertDomains: null }).run);
    expect(nameless).toMatchObject({ ok: false, error: { message: expect.stringContaining("MagicDNS") } });
    const uncertified = await tailnetName(fake({}, { BackendState: "Running", Self: { DNSName: `${NAME}.` }, CertDomains: null }).run);
    expect(uncertified).toMatchObject({ ok: false, error: { message: expect.stringContaining("HTTPS certificates") } });
    // A name that is no host name is never put into a command or a link.
    const odd = await tailnetName(fake({}, { BackendState: "Running", Self: { DNSName: "host name; rm -rf /." }, CertDomains: [] }).run);
    expect(odd.ok).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("the tailscale command", () => {
  it("is run with its arguments as given, and its failure is told in its own words", async () => {
    const dir = mkdtempSync(join(tmpdir(), "revdoc-tailscale-"));
    try {
      const script = join(dir, "tailscale");
      writeFileSync(script, '#!/bin/sh\nif [ "$1" = "fail" ]; then echo "serve is not enabled" >&2; exit 1; fi\nprintf "%s|" "$@"\n');
      chmodSync(script, 0o755);
      expect(tailscaleCommand({ REVIEW_TAILSCALE: script })).toBe(script);
      const run = runTailscale(script);
      expect(await run(["serve", "--bg", "--https=7443", "http://127.0.0.1:1"])).toBe("serve|--bg|--https=7443|http://127.0.0.1:1|");
      await expect(run(["fail"])).rejects.toThrow("serve is not enabled");
      await expect(runTailscale(join(dir, "absent"))(["status"])).rejects.toThrow("not found");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
