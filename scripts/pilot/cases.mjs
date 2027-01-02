// No review path or user-controlled file list. Rebuild the generated cases
// from scratch on every invocation and bind the exact evidence to consent.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initRepo, write, commit, git } from "../lib/harness.mjs";

const toolbar = (gap, width) => `.toolbar {
  display: flex;
  gap: ${gap}px;
  flex-wrap: wrap;
}

@media (max-width: ${width}px) {
  .toolbar { flex-direction: column; }
}
`;
const delivery = (n, equals) => `export function shipping(subtotal: number, express: boolean) {
  if (express) return ${n};
  return subtotal ${equals ? ">=" : ">"} 50 ? 0 : 4;
}
`;
const tests = (n, free) => `import {shipping} from "./shipping";
import {strict as assert} from "node:assert";
assert.equal(shipping(50,false),${free ? 0 : 4});
assert.equal(shipping(50,true),${n});
`;
// Exercise distant context and the unchanged consumer in a different file.
function theme(size, delay) {
  const scale = Array.from({ length: 250 }, (_, i) => "  --catalog-tone-" + i + ": rgb(" + i + " " + i + " " + i + ");").join("\n");
  return `:root {
  --action-height: ${size}px;
  --action-delay: ${delay}ms;
${scale}
}
`;
}
const smoke = [
  { name: "toolbar", files: { "toolbar.css": [toolbar(8, 475), toolbar(12, 600)] } },
  {
    name: "shipping",
    files: { "shipping.ts": [delivery(8, false), delivery(10, true)], "shipping.test.ts": [tests(8, false), tests(10, true)] },
  },
  {
    name: "shared",
    files: {
      "palette.css": [theme(40, 160), theme(44, 100)],
      "buttons.css": ["button { min-height: var(--action-height); transition: background var(--action-delay); }\n"],
      "menu.css": [".menu-option { height: var(--action-height); }\n"],
    },
  },
];
export async function fixtures(core, count = 3) {
  core.isolateCaseGit(process.env);
  process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = "2026-12-01T00:00:00Z";
  const root = mkdtempSync(join(tmpdir(), "revdoc-fixtures-"));
  try {
    const result = [];
    for (let i = 0; i < count; i++) {
      // Additional synthetic variants are only used for the offline rehearsal.
      const { name, files } = smoke[i] ?? { name: "rehearsal-" + i, files: { "toolbar.css": [toolbar(8, 475), toolbar(12 + i, 600 + i)] } };
      const repo = initRepo(join(root, name));
      for (const [path, [before]] of Object.entries(files)) write(repo, path, before);
      commit(repo, "Base");
      git(repo, "checkout", "-qb", "feature");
      for (const [path, [, after]] of Object.entries(files)) if (after) write(repo, path, after);
      commit(repo, "Change");
      const reader = new core.Git();
      const pinned = await reader.state(repo, "main", "feature");
      if (pinned.kind !== "ok") throw Error("Missing example comparison");
      const snapshot = await core.snapshot(reader, repo, pinned, Object.keys(files), [], "windows");
      if (
        snapshot.data.files.length !== Object.keys(files).length ||
        !core.changes(snapshot.data).length ||
        snapshot.data.limitations.some((x) => !x.includes("only local context"))
      )
        throw Error("Incomplete generated fixture");
      result.push({ name, ...snapshot });
    }
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
