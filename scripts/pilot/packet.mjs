// Build the human reading material exclusively from the frozen evidence.
// Never join a draft, planted edit, arm name or result into these files.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assignments } from "./blind.mjs";
import { privateDirectory } from "./ledger.mjs";

const block = (type, text) => ["", "~~~~~~" + type, text.trimEnd(), "~~~~~~", ""].join("\n");
export function packet(db, root) {
  const tasks = assignments(db);
  if (tasks.length !== 4) throw Error("Expected four blind readings");
  const main = [
    "# Four revdoc patches",
    "",
    "Read H01 to H04 independently. Each patch compares one commit with its parent. The optional context file contains the same bounded source excerpts the assessors received. Distant consumers may be missing.",
    "",
    "For each patch, reply in chat with a few bullets under its ID.",
    "",
    "- What changed that you would want to decide on separately? Mark cosmetic changes if relevant.",
    "- What concerns or regressions do you see, if any? Flag anything critical.",
    "- Mention any uncertainty or context you needed beyond the packet.",
    "",
    "There is no target number of points. Leave out implementation details that merely support a decision. Please avoid looking up the commit descriptions or generated guides until all four readings are recorded.",
    "",
  ];
  const context = [
    "# Optional source context",
    "",
    "These excerpts are from the end of each patch. Bracketed line ranges mark separate windows. Unrelated URLs are withheld.",
    "",
  ];
  for (const { name, snapshot } of tasks) {
    main.push("## " + name, block("diff", snapshot.files.map((f) => f.patch).join("\n")));
    context.push("## " + name, "");
    for (const f of snapshot.files) if (f.source) context.push("### " + f.path, block("ts", f.source.text));
  }
  const folder = join(privateDirectory(root), "blind-" + tasks[0].pin.slice(0, 12));
  mkdirSync(folder, { mode: 0o700 });
  const files = [];
  for (const [name, lines] of [
    ["Readings.md", main],
    ["Context.md", context],
  ]) {
    const path = join(folder, name);
    writeFileSync(path, lines.join("\n"), { mode: 0o600, flag: "wx" });
    files.push(path);
  }
  return files;
}
