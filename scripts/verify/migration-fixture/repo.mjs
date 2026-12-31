// Everything under this Git root, including the linked checkout and both remotes, is synthetic.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commit, git, initRepo, write } from "../../lib/harness.mjs";

export const FORM = "src/shared/form/useSettingsForm.ts";
export const TEST = "src/shared/form/useSettingsForm.test.ts";
export const LAYOUT = "src/shared/layout/ConfigLayout.tsx";
export const GAP = "src/billing/taxRate.ts";
export const MISSED = "src/screens/reports/ReportsScreen07.tsx";
export const OFFLINE = "src/screens/workshop/WorkshopScreen03.tsx";
export const UNCERTAIN = "src/screens/telematics/TelematicsScreen00.tsx";
export const BRANCH = "migrate/settings";
export const GITHUB = "https://github.com/synthetic/fleet";
export const AZURE = "https://dev.azure.com/synthetic/Demo/_git/fleet";
export const dirty = /untracked-draft|DISK_ONLY/;

const areas = ["Assets", "Drivers", "Fuel", "Journeys", "Alerts", "Reports", "Telematics", "Users", "Vehicles", "Workshop"];
const screens = areas.flatMap((area) => Array.from({ length: 30 }, (_, i) => {
  const name = area + "Screen" + String(i).padStart(2, "0");
  return { name, path: `src/screens/${area.toLowerCase()}/${name}.tsx` };
}));

function screen({ name, path }, tip) {
  const hold = tip && (path === MISSED || path === OFFLINE);
  const migrate = tip && !hold;
  const hook = migrate ? "useSettingsForm" : "formStore";
  return [
    `import { ${hook} } from "../../${migrate ? "shared/form/useSettingsForm" : "legacy/formStore"}";`,
    'import { ConfigLayout } from "../../shared/layout/ConfigLayout";',
    "",
    `export function ${name}() {`,
    `  const fields = ${hook}("${name}");`,
    `  return <ConfigLayout${tip && path === UNCERTAIN ? "" : " keepMounted"}>{fields.label${hold ? ".trim()" : ""}}</ConfigLayout>;`,
    "}", "",
  ].join("\n");
}

export function prepare(temp, { clean = false } = {}) {
  const root = initRepo(join(temp, "fleet"));
  const repo = join(temp, "settings");
  for (const file of screens) write(root, file.path, screen(file, false));
  write(root, "src/legacy/formStore.ts", "export const formStore = (name: string) => ({ label: name });\n");
  write(root, LAYOUT, "export const ConfigLayout = (props: object) => props;\n");
  write(root, GAP, "export const taxRate = 0.2;\n");
  if (clean) {
    write(root, "package.json", JSON.stringify({ type: "module", scripts: { test: "node --test " + TEST } }) + "\n");
  }
  const base = commit(root, "Keep each screen on the old store");
  git(root, "worktree", "add", "-q", "-b", BRANCH, repo);
  for (const file of screens) write(repo, file.path, screen(file, true));
  write(repo, LAYOUT, "export const ConfigLayout = (props: object) => ({ ...props, tabs: true });\n");
  write(repo, FORM, "export const useSettingsForm = (name: string) => ({ label: name });\n");
  write(repo, TEST, clean
    ? 'import { test } from "node:test";\nimport { strictEqual } from "node:assert";\nimport { useSettingsForm } from "./useSettingsForm.ts";\ntest("Fuel label", () => strictEqual(useSettingsForm("Fuel").label, "Fuel"));\n'
    : 'import { useSettingsForm } from "./useSettingsForm";\nif (useSettingsForm("Fuel").label !== "Fuel") throw Error("Wrong label");\n');
  const migration = commit(repo, "Move settings screens to one form\n\nWorkshopScreen03 stays on the old store until its offline drafts are moved.");
  write(repo, GAP, "export const taxRate = 0.21;\n");
  const tip = commit(repo, "Adjust rate");
  if (clean) return { repo, base, migration, tip, unchanged: () => git(repo, "rev-parse", "HEAD") === tip && git(repo, "status", "--porcelain") === "" };
  git(root, "remote", "add", "github", GITHUB + ".git");
  git(root, "remote", "add", "azure", AZURE);
  write(repo, "notes.md", "DISK_ONLY staged\n");
  git(repo, "add", "notes.md");
  write(repo, FORM, "DISK_ONLY unstaged\n");
  write(repo, "untracked-draft", "DISK_ONLY untracked\n");
  // revdoc pins the commits a review was read at under refs/revdoc/. Every other ref is the user's and must stay as it was.
  const refs = () => git(repo, "for-each-ref").split("\n").filter((line) => !line.includes("\trefs/revdoc/")).join("\n");
  const snapshot = () => [
    refs(), git(repo, "status", "--porcelain"), git(repo, "diff"), git(repo, "diff", "--cached"),
    readFileSync(join(repo, "untracked-draft"), "utf8"),
  ].join("\n");
  const initial = snapshot();
  return { repo, base, migration, tip, unchanged: () => snapshot() === initial };
}

// The actual host tool runner resolves these executables on its isolated PATH.
// Accept only a read of this fixture. No shell command uses the arguments as code.
export function providers(bin, { base, tip }) {
  const mock = (name, args, response, more = []) => {
    const cases = [[args, response], ...more].map(([test, value]) =>
      test + ") printf '%s\\n' '" + JSON.stringify(value).replaceAll("'", "'\\''") + "' ;;").join("\n  ");
    writeFileSync(join(bin, name), `#!/bin/sh
case "$*" in
  ${cases}
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  };
  mock("gh", `"pr view ${GITHUB}/pull/12 --json "*`, {
    number: 12, url: GITHUB + "/pull/12", title: "Synthetic GitHub migration", body: "Move settings to one form.",
    state: "OPEN", baseRefName: "main", baseRefOid: base, headRefName: BRANCH, headRefOid: tip, isCrossRepository: false,
    statusCheckRollup: [{ name: "Synthetic unit check", status: "COMPLETED", conclusion: "SUCCESS" }],
    author: { login: "sam" }, closingIssuesReferences: [{ number: 7, title: "Settings forms", url: GITHUB + "/issues/7" }], comments: [],
    reviews: [{ author: { login: "kim" }, state: "CHANGES_REQUESTED", commit: { oid: base }, body: "Keep the previous offline mode." }],
  }, [['"api graphql --hostname github.com "*', { data: { repository: { pullRequest: {
    closingIssuesReferences: { nodes: [{ number: 7, title: "Settings forms", state: "OPEN", body: "Allow offline edits.", url: GITHUB + "/issues/7" }] },
    reviewThreads: { totalCount: 1, nodes: [{ id: "offline", isResolved: false, path: OFFLINE, line: 2,
      comments: { totalCount: 1, nodes: [{ author: { login: "sam" }, body: "Workshop keeps its local draft while offline." }] } }] },
  } } } }]]);
  mock("az", '"repos pr show --id 34 --organization https://dev.azure.com/synthetic --detect false --output json"', {
    pullRequestId: 34, title: "Synthetic Azure migration", description: "Move settings to one form.", status: "active", isDraft: true,
    sourceRefName: "refs/heads/" + BRANCH, targetRefName: "refs/heads/main",
    lastMergeSourceCommit: { commitId: tip }, lastMergeTargetCommit: { commitId: base },
    repository: { name: "fleet", project: { name: "Demo" } }, workItemRefs: [{ id: "88" }],
    createdBy: { id: "sam", displayName: "Sam" }, reviewers: [{ id: "kim", displayName: "Kim", vote: -5 }],
  }, [
    ['"devops invoke --area git --resource pullRequestThreads "*', { count: 1, value: [
      { id: 901, status: "active", threadContext: { filePath: "/" + OFFLINE, rightFileStart: { line: 2, offset: 1 } },
        comments: [{ id: 1, author: { id: "sam", displayName: "Sam" }, content: "Workshop keeps its local draft while offline.", commentType: "text" }] },
    ] }],
    ['"repos pr work-item list --id 34 "*', [{ id: 88, fields: { "System.Title": "Offline support", "System.Description": "<p>Allow offline edits.</p>" } }]],
    // A restricted policies endpoint must not throw away accessible comments or linked work.
  ]);
}
