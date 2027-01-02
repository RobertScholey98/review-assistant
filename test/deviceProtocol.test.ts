import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";
import {
  pairCode, pairLink, parseDeviceName, parseHostUrl, parsePairLink, parseSignatureHeader, pairText, requestText, signatureHeader,
} from "../src/core/devices/protocol";
import { parseModule } from "../src/core/history/imports";

const link = { url: "https://host.example.ts.net:7443", host: `h_${"a".repeat(22)}`, hostKey: "k".repeat(43), secret: "s".repeat(43) };

describe("the pairing link", () => {
  it("reads back what it was made from", () => {
    expect(parsePairLink(pairLink(link))).toEqual(link);
  });

  it("is refused with another version, a missing or an extra field, or a value of the wrong form", () => {
    const made = pairLink(link);
    expect(parsePairLink(made.replace("v=1", "v=2"))).toBeNull();
    expect(parsePairLink(`${made}&extra=1`)).toBeNull();
    expect(parsePairLink(made.replace(/&secret=[^&]+/, ""))).toBeNull();
    expect(parsePairLink(made.replace("revdoc://pair", "https://pair"))).toBeNull();
    expect(parsePairLink(pairLink({ ...link, secret: "short" }))).toBeNull();
    expect(parsePairLink(pairLink({ ...link, host: "someone" }))).toBeNull();
  });

  it("names a host by HTTPS, a name and a port, and nothing else", () => {
    expect(parseHostUrl("https://host.example.ts.net:7443")).toBe("https://host.example.ts.net:7443");
    for (const bad of [
      "http://host.example.ts.net:7443", "https://host.example.ts.net:7443/", "https://host.example.ts.net:7443/path",
      "https://user@host.example.ts.net:7443", "https://host.example.ts.net:70000", "https://host.example.ts.net:7443?x=1",
      "https://Host.example.ts.net", "https://host..net", "https://", 7443,
    ]) expect(parseHostUrl(bad), String(bad)).toBeNull();
  });
});

describe("a device's name", () => {
  it("is trimmed and kept", () => {
    expect(parseDeviceName("  Sam’s iPhone ")).toBe("Sam’s iPhone");
  });

  it("is refused when empty, over 64 characters, or holding a control, a format or a line character", () => {
    expect(parseDeviceName("   ")).toBeNull();
    expect(parseDeviceName("a".repeat(65))).toBeNull();
    expect(parseDeviceName("a".repeat(64))).toBe("a".repeat(64));
    // A right-to-left override would let a name read as something else where it is shown.
    for (const bad of ["a\nb", "a\u0000b", "a\u202eb", "a\u2028b", "a\u200bb", 7, null]) expect(parseDeviceName(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("a text that is signed", () => {
  const request = { host: link.host, device: `d_${"b".repeat(22)}`, method: "POST", path: "/v1/device/reviews/r_1/actions", body: "0".repeat(64), operation: "op-12345678", time: 1_800_000_000_000 };

  it("differs when any one of its fields does", () => {
    const base = requestText(request);
    expect(requestText({ ...request, method: "DELETE" })).not.toBe(base);
    expect(requestText({ ...request, path: `${request.path}?x=1` })).not.toBe(base);
    expect(requestText({ ...request, body: "1".repeat(64) })).not.toBe(base);
    expect(requestText({ ...request, operation: "op-12345679" })).not.toBe(base);
    expect(requestText({ ...request, time: request.time + 1 })).not.toBe(base);
    expect(requestText({ ...request, device: `d_${"c".repeat(22)}` })).not.toBe(base);
    expect(requestText({ ...request, host: `h_${"c".repeat(22)}` })).not.toBe(base);
  });

  it("can't be made to read as another by a line break in a field", () => {
    expect(() => requestText({ ...request, path: "/a\nPOST" })).toThrow();
    expect(() => requestText({ ...request, operation: "a\rb" })).toThrow();
    // A name is free text, and goes in as JSON, which holds no line break.
    const named = pairText({ host: link.host, hostKey: link.hostKey, secret: link.secret, deviceKey: "d".repeat(43), name: "a\nb", platform: "ios" });
    expect(named.split("\n")).toHaveLength(7);
  });

  it("says what it is for in its first line, so a signature for one purpose is none for another", () => {
    expect(requestText(request).split("\n")[0]).toBe("revdoc-device-v1 request");
    expect(pairText({ host: link.host, hostKey: link.hostKey, secret: link.secret, deviceKey: "d".repeat(43), name: "n", platform: "ios" }).split("\n")[0]).toBe("revdoc-device-v1 pair");
  });
});

describe("the signature header", () => {
  it("reads back its time and signature", () => {
    const signature = "s".repeat(86);
    expect(parseSignatureHeader(signatureHeader(1_800_000_000_000, signature))).toEqual({ time: 1_800_000_000_000, signature });
  });

  it("is refused in another version or form", () => {
    const signature = "s".repeat(86);
    for (const bad of [`v2.1800000000000.${signature}`, `v1.18.${signature}`, `v1.1800000000000.${signature}x`, `1800000000000.${signature}`, "", undefined, ["a"]])
      expect(parseSignatureHeader(bad), String(bad)).toBeNull();
  });
});

describe("the pairing code", () => {
  it("is six digits from the first four bytes of a digest", () => {
    expect(pairCode(Uint8Array.from([0, 0, 0, 7, 9, 9]))).toBe("000007");
    expect(pairCode(Uint8Array.from([0xff, 0xff, 0xff, 0xff]))).toBe(String(0xffffffff % 1_000_000).padStart(6, "0"));
    expect(() => pairCode(Uint8Array.from([1, 2, 3]))).toThrow();
  });
});

describe("what the phone app imports", () => {
  const root = join(import.meta.dirname, "..");
  /** Every module a file reaches through imports that survive the build. */
  function reached(file: string, seen = new Set<string>()): Set<string> {
    if (seen.has(file)) return seen;
    seen.add(file);
    const parsed = parseModule(file, readFileSync(join(root, file), "utf8"));
    if (!parsed) throw new Error(`${file} could not be parsed`);
    for (const { specifier, type } of parsed.uses) {
      if (type) continue;
      if (!specifier.startsWith(".")) {
        seen.add(specifier);
        continue;
      }
      reached(`${posix.join(posix.dirname(file), specifier)}.ts`, seen);
    }
    return seen;
  }

  it("uses nothing of Node, in the exchange's texts and in the device routes", () => {
    for (const entry of ["src/core/devices/protocol.ts", "src/core/devices/types.ts"]) {
      const builtins = [...reached(entry)].filter((module) => isBuiltin(module));
      expect(builtins, entry).toEqual([]);
    }
  });
});
