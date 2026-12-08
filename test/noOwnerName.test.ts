import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The code calls the person who reviews "the user", never the owner by name. The name is spelled in pieces so this
// file passes its own check.
const name = ["R", "o", "b"].join("");
const whole = new RegExp(`\\b${name}\\b`, "i");
// "\nName" in a string and "waitsOnName" in an identifier have no word boundary before the name.
const inWord = new RegExp(`${name}(?![a-z])`);
const names = (text: string): boolean => whole.test(text) || inWord.test(text);

const root = join(import.meta.dirname, "..");

describe("the owner's name", () => {
  it("is caught whole in any case and inside an identifier, and words that merely hold the letters pass", () => {
    const caught = [name, name.toUpperCase(), name.toLowerCase(), `${name}'s`, `${name}Action`, `waitsOn${name}`, `"\\n${name} settled"`, `C:\\Users\\${name.toLowerCase()}`];
    const passed = ["robust", "problem", "Problems", `${name}ertScholey98`];
    expect(caught.filter(names)).toEqual(caught);
    expect(passed.filter(names)).toEqual([]);
  });

  it("appears in no tracked text file", () => {
    // npm writes package-lock.json, and one of its base64 hashes holds the name's letters by chance.
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
      .split("\0")
      .filter((path) => path !== "" && path !== "package-lock.json");
    const offenders = tracked.filter((path) => {
      const bytes = readFileSync(join(root, path));
      return !bytes.includes(0) && names(bytes.toString("utf8"));
    });
    expect(offenders).toEqual([]);
  });
});
