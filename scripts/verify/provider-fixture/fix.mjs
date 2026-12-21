// Copied into the disposable palette repository. Called by the installed client after
// an explicit grant. Refuse any other checkout, application, starting revision or edit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const config = JSON.parse(readFileSync(new URL("fixture.json", import.meta.url), "utf8"));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const [name, review, chain, assignment, parent] = process.argv.slice(2);
assert.equal(process.cwd(), config.repo);
assert.equal(process.env.REVIEW_HOME, config.home);
assert.ok(process.env.T3CODE_THREAD_ID);
assert.equal(git("branch", "--show-current"), "feature");
assert.equal(git("status", "--porcelain"), "");
assert.ok(name === "palette" || name === "contrast");
const first = name === "palette";
assert.equal(git("rev-parse", first ? "HEAD" : "HEAD^"), parent);
assert.equal(git("show", "HEAD:palette.ts"), first ? 'export const colour = "blue";' : 'export const colour = "green";');
const context = "// Contrast for the green palette.\n";
assert.equal(git("show", "HEAD:contrast.ts"), (first ? "" : context) + "export const contrast = 4;");

// The first assignment also documents the colour in a file the waiting writer needs.
if (first) writeFileSync("palette.ts", 'export const colour = "green";\n');
writeFileSync("contrast.ts", context + "export const contrast = " + (first ? 4 : 7) + ";\n");
git("add", "--", ...(first ? ["palette.ts"] : []), "contrast.ts");
git("commit", "-qm", (first ? "Choose green" : "Increase contrast") + "\n\nReview-Comment: " + review + "/" + chain);
if (!first) {
  const result = execFileSync(process.execPath, [
    config.cli, "reply", "--json", review, chain, "--assignment", assignment,
    "--report", JSON.stringify({attempt:1,parts:[{key:chain+".1.1",outcome:"changed",items:["contrast"],
      reason:"The new contrast value is 7.",commits:[git("rev-parse","HEAD")]}]}),
    "--", "Raised contrast to 7 while keeping the new green.",
  ], { encoding: "utf8", timeout: 15_000 });
  assert.ok(JSON.parse(result).ok);
}
console.log("Committed " + name);
