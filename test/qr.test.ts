import jsQR from "jsqr";
import { describe, expect, it } from "vitest";
import { pairLink } from "../src/core/devices/protocol";
import { qrCode, qrLines, qrPath } from "../src/core/qr";

/** Draws a code as a picture, four pixels to a module with a light border, and reads it back with a decoder that shares no code with the encoder. */
function read(modules: readonly (readonly boolean[])[]): string | null {
  const scale = 4;
  const quiet = 4;
  const size = (modules.length + quiet * 2) * scale;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  modules.forEach((line, row) => line.forEach((dark, column) => {
    if (!dark) return;
    for (let y = 0; y < scale; y += 1) {
      for (let x = 0; x < scale; x += 1) {
        const at = (((row + quiet) * scale + y) * size + (column + quiet) * scale + x) * 4;
        pixels[at] = pixels[at + 1] = pixels[at + 2] = 0;
      }
    }
  }));
  return jsQR(pixels, size, size)?.data ?? null;
}

describe("a QR code", () => {
  it("reads back as the text it was made from, at every size it is made in", () => {
    // One text for each version from 1 to 20, and the longest each of those holds.
    const lengths = [1, 14, 15, 26, 27, 42, 62, 84, 106, 122, 152, 180, 213, 214, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666];
    const sizes = new Set<number>();
    for (const length of lengths) {
      const text = Array.from({ length }, (_, i) => String.fromCharCode(33 + ((i * 7) % 90))).join("");
      const modules = qrCode(text);
      sizes.add(modules.length);
      expect(modules.length % 4, `length ${length}`).toBe(1);
      expect(modules.every((line) => line.length === modules.length)).toBe(true);
      expect(read(modules), `length ${length}`).toBe(text);
    }
    expect(Math.min(...sizes)).toBe(21);
    expect(Math.max(...sizes)).toBe(97);
    expect(sizes.size).toBe(20);
  });

  it("holds a pairing link, and text outside ASCII as UTF-8", () => {
    const link = pairLink({ url: "https://host.example.ts.net:7443", host: `h_${"a".repeat(22)}`, hostKey: "K".repeat(43), secret: "S".repeat(43) });
    expect(read(qrCode(link))).toBe(link);
    expect(read(qrCode("Sam’s iPhone ✓"))).toBe("Sam’s iPhone ✓");
  });

  it("refuses a text too long for the sizes it makes", () => {
    expect(() => qrCode("a".repeat(667))).toThrow("too long");
  });

  it("is drawn for a terminal two rows to a line with a border, and for the window as one path", () => {
    const modules = qrCode("revdoc");
    const lines = qrLines(modules);
    expect(lines).toHaveLength(Math.ceil((modules.length + 4) / 2));
    expect(lines.every((line) => line.length === modules.length + 4)).toBe(true);
    // The border is light.
    expect(lines[0]!.trim()).toBe("");
    expect(lines.every((line) => line.startsWith("  ") && line.endsWith("  "))).toBe(true);
    const dark = modules.flat().filter(Boolean).length;
    const drawn = [...lines.join("")].reduce((sum, mark) => sum + (mark === "█" ? 2 : mark === "▀" || mark === "▄" ? 1 : 0), 0);
    expect(drawn).toBe(dark);
    // Each run of dark modules in a row is one rectangle, and together they cover every dark module once.
    const covered = [...qrPath(modules).matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)].reduce((sum, run) => sum + Number(run[3]), 0);
    expect(covered).toBe(dark);
  });
});
