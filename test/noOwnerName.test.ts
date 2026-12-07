import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The code calls the person who reviews "the user", never the owner by name. The name is spelled in pieces so this
// file passes its own check.
const name = ["R", "o", "b"].join("");
const whole = new RegExp(`\\b${name}\\b`, "i");
// "\nName" in a string and "waitsOnName" in an identifier have no word boundary before the name.
const inWord = new RegExp(`${name}(?![a-z])`);
const names = (text: string): boolean => whole.test(text) || inWord.test(text);

const root = join(import.meta.dirname, "..");

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

describe("the owner's name", () => {
  it("is caught whole in any case and inside an identifier, and words that merely hold the letters pass", () => {
    const caught = [name, name.toUpperCase(), name.toLowerCase(), `${name}'s`, `${name}Action`, `waitsOn${name}`, `"\\n${name} settled"`, `C:\\Users\\${name.toLowerCase()}`];
    const passed = ["robust", "problem", "Problems", `${name}ertScholey98`];
    expect(caught.filter(names)).toEqual(caught);
    expect(passed.filter(names)).toEqual([]);
  });

  it("appears in no text file under src, test, scripts or bin", () => {
    const offenders = ["src", "test", "scripts", "bin"]
      .flatMap((dir) => [...files(join(root, dir))])
      .filter((path) => {
        const bytes = readFileSync(path);
        return !bytes.includes(0) && names(bytes.toString("utf8"));
      })
      .map((path) => relative(root, path).replaceAll("\\", "/"));
    expect(offenders).toEqual([]);
  });
});
