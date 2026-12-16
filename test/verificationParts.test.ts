import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveRoute } from "../src/core/verification";
import { chooseAddress } from "../src/core/verification/listen";
import { Log, secretsOf } from "../src/core/verification/log";
import { disposeTemps, tempDir } from "./helpers";

afterEach(disposeTemps);

describe("resolveRoute", () => {
  const origin = "http://127.0.0.1:4100";

  it("joins a route to the running application", () => {
    expect(resolveRoute(origin, "/vehicle/configuration/telematics")).toEqual({ kind: "ok", url: `${origin}/vehicle/configuration/telematics` });
    expect(resolveRoute("http://[::1]:5173", "/a?tab=1#b")).toEqual({ kind: "ok", url: "http://[::1]:5173/a?tab=1#b" });
  });

  it("asks for the parameters a route needs, and keeps each to its own segment", () => {
    expect(resolveRoute(origin, "/vehicles/:id/[tab]/{unit}?from=:id")).toEqual({ kind: "needs", params: ["id", "tab", "unit"] });
    expect(resolveRoute(origin, "/vehicles/:id", { id: "../admin?x=1" })).toEqual({ kind: "ok", url: `${origin}/vehicles/..%2Fadmin%3Fx%3D1` });
    expect(resolveRoute(origin, "/vehicles/:id/edit", { id: ".." })).toEqual({ kind: "needs", params: ["id"] });
    expect(resolveRoute(origin, "/:constructor")).toEqual({ kind: "needs", params: ["constructor"] });
  });

  it("refuses a route to anywhere else, and an application that isn't on this machine", () => {
    for (const route of ["//evil.example/a", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "vehicle", "", "/\t/evil.example", "/a\nb"]) {
      expect(resolveRoute(origin, route).kind, route).toBe("refused");
    }
    for (const bad of ["http://evil.example:80", "https://127.0.0.1:4100", "http://127.0.0.1", "file:///etc", "", "http://127.0.0.1:4100/base", "http://127.0.0.1.evil.example:4100"]) {
      expect(resolveRoute(bad, "/a").kind, bad).toBe("refused");
    }
  });
});

describe("chooseAddress", () => {
  it("prefers the port it gave, then the printed one, then an only one, and guesses at nothing", () => {
    const at = (host: string, port: number) => ({ host, port });
    expect(chooseAddress([at("127.0.0.1", 9229), at("127.0.0.1", 4000)], 4000, [9229])).toEqual({ host: "127.0.0.1", port: 4000, exposure: "loopback" });
    expect(chooseAddress([at("[::1]", 5173), at("127.0.0.1", 9229)], 4000, [5173])).toEqual({ host: "[::1]", port: 5173, exposure: "loopback" });
    expect(chooseAddress([at("*", 5173)], 4000, [])).toEqual({ host: "127.0.0.1", port: 5173, exposure: "network" });
    expect(chooseAddress([at("127.0.0.1", 1), at("127.0.0.1", 2)], 4000, [])).toBeNull();
    expect(chooseAddress([at("192.168.1.4", 4000)], 4000, [])).toBeNull();
    expect(chooseAddress([], 4000, [4000])).toBeNull();
    expect(chooseAddress(null, 4000, [])).toEqual({ host: "127.0.0.1", port: 4000, exposure: "unknown" });
  });
});

describe("the log", () => {
  const read = (text: string, secrets: readonly string[] = []): string => {
    const log = new Log(secrets);
    // One byte at a time, so nothing may depend on how the output was split.
    for (const byte of Buffer.from(text)) log.write("out", Buffer.from([byte]));
    log.end();
    return log.text();
  };

  it("hides secrets by value and by shape, and leaves ordinary output alone", () => {
    const hidden = [
      "Authorization: Bearer abc.def.ghi-123",
      "postgres://admin:hunter2222@db.internal/app",
      'api_key="abcdef123456"',
      "DB_PASSWORD=correct-horse",
      "pushed with ghp_0123456789abcdefghijABCDEFGHIJ",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl",
      "found s3cr3t-value here",
    ];
    for (const line of hidden) {
      const shown = read(line, ["s3cr3t-value"]);
      expect(shown, line).toContain("[redacted]");
      expect(shown).not.toMatch(/ghi-123|hunter2222|abcdef123456|correct-horse|ghp_0|c2lnbmF0dXJl|s3cr3t/);
    }
    expect(read("a\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----\nb")).toBe("a\n[redacted private key]\nb");
    const plain = "✔ adds 2 numbers (0.4ms)\n  at http://127.0.0.1:4100/vehicle é\n\n# tests 1";
    expect(read(plain)).toBe(plain);
  });

  it("finds the values to hide in the environment and in .env files", () => {
    const folder = tempDir("review-env-");
    writeFileSync(join(folder, ".env.local"), `export SESSION_SECRET="from the file"\nNAME=ordinary-value\nSHORT_TOKEN=abc\n`);
    expect(secretsOf({ STRIPE_API_KEY: "sk_live_0123456789", GIT_AUTHOR_NAME: "A Reviewer", PATH: "/usr/bin" }, folder)).toEqual(["sk_live_0123456789", "from the file"]);
    expect(secretsOf({}, join(folder, "nowhere"))).toEqual([]);
  });

  it("drops control codes and redrawn progress, and keeps only the end of long output", () => {
    expect(read("\u001b[32mgreen\u001b[0m\u0007 \u001b]0;title\u0007ok‮\r\n")).toBe("green ok");
    expect(read("10%\r50%\r100%\n")).toBe("100%");

    const log = new Log([]);
    log.write("out", Buffer.from("x".repeat(5_000_000)));
    log.write("err", Buffer.from("between\n"));
    log.write("out", Buffer.from("\n"));
    expect(log.text()).toBe(`between\n${"x".repeat(2000)}…`);
    log.write("out", Buffer.from(Array.from({ length: 10_000 }, (_, i) => `line ${i}\n`).join("")));
    const text = log.text();
    expect(text.startsWith("… earlier output dropped\n")).toBe(true);
    expect(text.endsWith("line 9999")).toBe(true);
    expect(text.split("\n").length).toBeLessThanOrEqual(501);
    expect(log.text(100).length).toBeLessThan(140);
  });
});
