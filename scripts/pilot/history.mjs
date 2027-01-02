import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { hash } from "./ledger.mjs";

// Deliberate sample, fixed before drafting. Single-parent revdoc commits
// with multiple reviewable choices, 1–7 changed source files, 350–12000
// patch characters. The first four are the blind human subset.
const ceiling = "a5b1f3427ed183785f06a34c24f9ff1334bc6e34";
const selected = [
  "741d5c42709baad1b528583fe90bde713e3b9bb0",
  "8fed48c9e586f8f4ac84e76af4b801307b574421",
  "4c513174566ef088ac9c199d651a41fde7916bca",
  "474acfe2e2f4e014ed3f04740b39672a3b002959",
  "5a89bca0e8dbf3d664ad55765ac926fa1a20613d",
  "6ecb7095391254f842ceec518a979baf922f7c45",
  "940c56aad1ec6c4386816c16db9ccea70150477c",
  "8cf3dfb903d3b4ca4ac38553ea26e307b6c0bff3",
  "73a591d36eb3b6aa634bc6c54783878b78a4c7cf",
  "26ba41bbe059438ad1553ecd4f5a209a9378b1c2",
  "99285a965b511cbdee527b7c95ed82c909507ead",
  "8764abe355f487dee6f9fd098a16906c4ef94466",
];
export async function history(core) {
  core.isolateCaseGit(process.env);
  process.env.GIT_NO_REPLACE_OBJECTS = "1";
  const repo = resolve(import.meta.dirname, "../..");
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  if (git("rev-parse", "--show-toplevel") !== repo) throw Error("Expected the revdoc project");
  const reader = new core.Git();
  const cases = [];
  for (const tip of selected) {
    const [sha, parent, ...others] = git("rev-list", "--parents", "-n1", tip).split(" ");
    if (sha !== tip || !parent || others.length) throw Error("Expected a single parent");
    git("merge-base", "--is-ancestor", tip, ceiling);
    const pinned = await reader.state(repo, parent, tip);
    if (pinned.kind !== "ok" || pinned.mergeBase !== parent || pinned.baseSha !== parent || pinned.tipSha !== tip)
      throw Error("Comparison changed");
    const diff = await reader.changes(repo, parent, tip);
    if (
      !diff.length ||
      diff.length > 7 ||
      diff.some((f) => f.from || f.binary || !/^(src|test|scripts)\/[a-zA-Z0-9.\-/]+\.(?:[mc]?[tj]sx?|css)$/.test(f.path))
    )
      throw Error("Unexpected files at " + tip);
    const snapshot = await core.snapshot(
      reader,
      repo,
      pinned,
      diff.map((f) => f.path),
      [],
      "windows",
    );
    const { files, limitations } = snapshot.data;
    if (
      files.length !== diff.length ||
      files.some((f) => !f.patch || !f.blocks.length) ||
      limitations.some((l) => !l.includes("only local context"))
    )
      throw Error("Incomplete patch at " + tip + " " + limitations.join(" "));
    const name = "H" + String(cases.length + 1).padStart(2, "0");
    // Unchanged context includes a project URL and a fake thread link.
    // Neither is part of a patch. Keep repository/account names out of the input.
    for (const file of files) if (file.source) file.source.text = file.source.text.replace(/https?:\/\/[^"'\x60\s]+/g, "[URL withheld]");
    const text = JSON.stringify(snapshot.data);
    if (
      core.holdsKey(Buffer.from(text)) ||
      /\/users\/|\/home\/|https?:\/\/|[\w.-]+@[\w.-]+\.[a-z]+|api[_-]?key|password|private key|bearer |access[_-]?token|secret/i.test(text)
    )
      throw Error("Sensitive historical input at " + name);
    cases.push({ name, ...snapshot });
  }
  if (hash(cases) !== "39e2686305cda237c65006cc0f39cd3cf1afc8883bc9bfe1fb6b69a5f17832f8")
    throw Error("Historical evidence changed since screening");
  return cases;
}
