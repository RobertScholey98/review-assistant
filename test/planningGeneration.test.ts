/**
 * A whole migration, from the plan to a committed review: 300 screens moved to a shared form, with one exception nobody
 * explains, one a commit explains, one screen whose behaviour changes, and one change with no reason given. The writer is a script here.
 * It stands where the model would, reads the same message and git, and commits through the service's own checks.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { diffRows } from "../src/core/changes";
import { contextLines } from "../src/cli/lines";
import { messageLabel, PLAN_INTRO } from "../src/core/handoff";
import { checkChoice, generationMessage, inspectPlan, type Plan, type ReviewGuide } from "../src/core/planning";
import { contentHash, emitWorkingCopy, guideIssues, itemChecks, parseWorkingCopy } from "../src/core/workingCopy";
import type { Excerpt, ItemId, PathGroup, Result, ReviewId, WireFiles } from "../src/core/types";
import { startServer, type RunningServer } from "../src/server/index";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, git, makeRepo, makeReviewedRepo, tempDir, until, type TestRepo } from "./helpers";

const open: RunningServer[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
});
afterAll(disposeTemps);
const data = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
};

const AREAS = ["assets", "drivers", "fuel", "journeys", "alerts", "reports", "telematics", "users", "vehicles", "workshop"];
const SCREENS = AREAS.flatMap((area) => Array.from({ length: 30 }, (_, i) => ({ area, name: `${area[0]!.toUpperCase()}${area.slice(1)}Screen${String(i).padStart(2, "0")}`, path: "" }))).map((s) => ({ ...s, path: `src/screens/${s.area}/${s.name}.tsx` }));
const UNEXPLAINED_EXCEPTION = "src/screens/reports/ReportsScreen07.tsx";
const EXPLAINED_EXCEPTION = "src/screens/workshop/WorkshopScreen03.tsx";
const BEHAVIOUR = "src/screens/telematics/TelematicsScreen00.tsx";
const UNRELATED = "src/billing/taxRate.ts";
const FORM = "src/shared/form/useSettingsForm.ts";
const LEGACY = "src/legacy/formStore.ts";
const LAYOUT = "src/shared/layout/ConfigLayout.tsx";

const legacy = (name: string) => `import { formStore } from "../../legacy/formStore";\nimport { ConfigLayout } from "@/shared/layout/ConfigLayout";\n\nexport function ${name}() {\n  const fields = formStore("${name}");\n  return <ConfigLayout keepMounted>{fields.label}</ConfigLayout>;\n}\n`;
const migrated = (name: string) => legacy(name).replace(`import { formStore } from "../../legacy/formStore"`, `import { useSettingsForm } from "@/shared/form/useSettingsForm"`).replace(`formStore("${name}")`, `useSettingsForm("${name}")`);

let repo: TestRepo;
let plan: Plan;
beforeAll(async () => {
  repo = makeRepo();
  for (const s of SCREENS) repo.write(s.path, legacy(s.name));
  repo.write(LEGACY, "export const formStore = (name: string) => ({ label: name });\n");
  repo.write(LAYOUT, "export const ConfigLayout = (props: object) => props;\nexport const sideSlot = 1;\n");
  repo.write(UNRELATED, "export const taxRate = 0.2;\n");
  repo.write("package.json", "{}\n");
  repo.commit("Base");
  git(repo.root, "checkout", "-q", "-b", "migrate/settings-forms");
  for (const s of SCREENS) repo.write(s.path, s.path === UNEXPLAINED_EXCEPTION || s.path === EXPLAINED_EXCEPTION ? legacy(s.name).replace("fields.label}", "fields.label.trim()}") : migrated(s.name));
  repo.write(BEHAVIOUR, migrated("TelematicsScreen00").replace(" keepMounted", ""));
  repo.write(FORM, "export const useSettingsForm = (name: string) => ({ label: name });\n");
  repo.write(LAYOUT, "export const ConfigLayout = (props: object) => ({ ...props, tabs: true });\n");
  repo.write("src/shared/form/useSettingsForm.test.ts", 'import { useSettingsForm } from "./useSettingsForm";\nuseSettingsForm("x");\n');
  repo.write("package.json", '{ "name": "fleet" }\n');
  repo.commit("Move settings screens to one form\n\nWorkshopScreen03 stays on the old store until its offline drafts are moved.\n\nCo-authored-by: Someone <s@example.invalid>");
  repo.write(UNRELATED, "export const taxRate = 0.21;\n");
  repo.commit("wip");
  plan = data(await inspectPlan({ path: repo.root, base: "main" }));
});

describe("planning a migration of 300 screens", () => {
  it("keeps every changed file in one chapter, each small enough to read, with shared code first", () => {
    expect(plan.files).toHaveLength(305);
    expect(plan.chapters.flatMap((c) => c.files).sort()).toEqual(plan.files.map((f) => f.path));
    expect(Math.max(...plan.chapters.map((c) => c.files.length))).toBeLessThanOrEqual(40);
    expect(plan.chapters[0]).toMatchObject({ kind: "shared", files: ["src/shared/form/useSettingsForm.test.ts", FORM, LAYOUT] });
    expect(plan.chapters.filter((c) => c.kind === "area").map((c) => c.title)).toEqual(expect.arrayContaining(["Assets", "Telematics", "Workshop"]));
    expect(plan.chapters.find((c) => c.title === "Telematics")?.uses).toEqual([LAYOUT, FORM]);
    expect(plan.chapters.at(-1)).toMatchObject({ kind: "build", files: ["package.json"] });
  });

  it("states the shared code and the move between them, each with the files that show it", () => {
    expect(plan.shared.map((d) => [d.path, d.state, d.consumers.length])).toEqual([
      [LAYOUT, "modified", 300],
      [FORM, "introduced", 298],
    ]);
    const move = plan.facts.find((f) => f.id === `left:${LEGACY}`);
    expect(move?.text).toBe(`298 changed files no longer import ${LEGACY}, and most now import ${FORM}.`);
    expect(move?.evidence).toMatchObject({ sha: plan.tip.sha, total: 298 });
    for (const path of move?.evidence.paths ?? []) expect(git(repo.root, "show", `${plan.tip.sha}:${path}`)).not.toContain("formStore");
  });

  it("finds the one screen whose edit does more than the others, and names the file to read first", () => {
    expect(plan.sameEdits?.map((same) => [same.files.length, same.files.includes(BEHAVIOUR)])).toEqual([[297, false]]);
    expect(plan.facts.find((f) => f.id.startsWith("edit-differs:"))?.evidence).toEqual({ sha: plan.tip.sha, paths: [BEHAVIOUR], total: 1 });
    const message = generationMessage(plan, { kind: "skip" });
    expect(message).toContain("Read the shared code and src/screens/alerts/AlertsScreen00.tsx first");
    for (const path of [BEHAVIOUR, UNEXPLAINED_EXCEPTION, EXPLAINED_EXCEPTION]) expect(message).toContain(`29 make the edit in src/screens/alerts/AlertsScreen00.tsx. Of the files listed together, not ${path}\n`);
  });

  it("asks only what the evidence leaves open, and not what a commit explains", () => {
    expect(plan.questions.map((q) => [q.id, q.paths])).toEqual([
      [`exception:${FORM}`, [UNEXPLAINED_EXCEPTION]],
      [`exports:${LAYOUT}`, [LAYOUT]],
      ["unrelated", [UNRELATED]],
    ]);
    expect(plan.questions[0]?.why).toContain("298 of 300");
    expect(plan.questions[1]?.text).toContain("sideSlot");
    expect(plan.claims.find((c) => c.text.includes("WorkshopScreen03"))).toMatchObject({ from: "commit", who: "Test" });
    expect(JSON.stringify(plan.claims)).not.toContain("example.invalid");
  });

  it("tells one writer the plan, the answers, the open questions and the claims, each under its own heading", () => {
    const choice = { kind: "revise", chapters: plan.chapters.map((c) => ({ key: c.key, title: c.title })), answers: { [`exception:${FORM}`]: "Missed. It should move too.", unrelated: " " } } as const;
    expect(checkChoice(plan, choice).ok).toBe(true);
    const message = generationMessage(plan, choice);
    expect(message.startsWith(PLAN_INTRO)).toBe(true);
    expect(messageLabel(message)).toBe("review plan");
    expect(messageLabel(message.replace("in revdoc.", "in Review Assistant."))).toBe("review plan");
    for (const sha of [plan.base.sha, plan.tip.sha, plan.mergeBase]) expect(message).toContain(sha);
    const source = plan.claims.find(c => c.text.includes("WorkshopScreen03"))?.sha;
    expect(source).toBeDefined();
    expect(message).toContain(`Commit ${source} by "Test"`);
    expect(message).toContain("whyCommit");
    expect(message).toContain("  Answer: Missed. It should move too.");
    const left = message.slice(message.indexOf("Left open by the evidence"), message.indexOf("Other people's words"));
    expect(left).toContain("sideSlot");
    expect(left).toContain(UNRELATED);
    expect(left).not.toContain("ReportsScreen07");
    expect(message).toContain("> WorkshopScreen03 stays on the old store until its offline drafts are moved.");
    expect(message).toContain("src/screens/telematics/ (all 30 changed files)");
    expect(message).toContain("Explaining the pattern covers none of the files that use it.");
    expect(message).toContain("start no subagent, delegate or background agent");
    expect(message).not.toMatch(/\b(?:spawn|fan out|in parallel|use subagents?)\b/i);
    expect(message.length).toBeLessThan(12_000);
  });
});

// ---- the scripted writer ----

/** One excerpt for each edit, as the skill asks: whole lines of both sides, with a line around a side that has none. */
function excerptsOf(path: string, only?: (edit: number) => boolean): Excerpt[] {
  const text = git(repo.root, "diff", "-M", "--unified=100000", plan.mergeBase, plan.tip.sha, "--", path);
  const rows = diffRows(`${text}\n`).filter((row) => row.kind !== "hunk" && row.kind !== "meta");
  const edits: Excerpt[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i]?.kind === "ctx") continue;
    let end = i;
    while (rows[end] !== undefined && rows[end]?.kind !== "ctx") end += 1;
    const of = (kind: "del" | "add") => {
      const side = rows.slice(i, end).filter((row) => row.kind === kind).map((row) => row.text);
      return side.length === 0 ? null : side.join("\n");
    };
    edits.push({ file: path, caption: "The edit, whole.", before: of("del"), after: of("add") });
    i = end;
  }
  return edits.filter((_, i) => only?.(i) ?? true);
}

const idOf = (path: string): string => (path.split("/").at(-1) ?? "").replace(/\..*$/, "").replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

function write(review: string, from: Plan, leaveOut: readonly string[] = []): WireFiles {
  const files: Record<string, { text: string }> = {};
  const order: string[] = [];
  const path: PathGroup[] = [];
  const item = (id: string, chapter: number, fields: object): void => {
    order.push(id);
    files[`items/${id}/item.json`] = { text: JSON.stringify({ chapter, ...fields }) };
  };
  from.chapters.forEach((chapter, i) => {
    const start = order.length;
    for (const file of chapter.files) {
      if (leaveOut.includes(file)) continue;
      const base = { title: `${idOf(file)} reads its settings from the shared form`, files: [file], excerpts: excerptsOf(file) };
      const said: Record<string, object> = {
        [BEHAVIOUR]: { title: "Telematics drops unsaved edits when you switch tab", summary: "The layout no longer keeps hidden tabs mounted on this screen. On the base it did.", why: "Nothing states a reason. I infer it was left out by mistake, though it could be meant to clear stale edits.", open: ["Should telematics keep unsaved edits when you switch tab, as before?"], route: "/settings/telematics?tab=tracking" },
        [UNEXPLAINED_EXCEPTION]: { title: "Reports 07 stays on the old form store", summary: "This screen still uses `formStore`. Every other settings screen but one has moved.", open: ["Should this screen move to the shared form too?"] },
        [EXPLAINED_EXCEPTION]: { title: "Workshop 03 stays on the old form store", summary: "This screen still uses `formStore`.", why: "The commit that moved the others says its offline drafts have to move first." },
        [UNRELATED]: { title: "The tax rate goes from 0.2 to 0.21", summary: "The rate changes in the same branch. Nothing written about the change mentions it.", open: ["Does the tax rate belong in this change?"] },
      };
      item(idOf(file) + (file.endsWith(".test.ts") ? "-test" : ""), i + 1, { ...base, summary: "The screen asks the shared form for its fields.", ...said[file] });
    }
    if (order.length > start) path.push({ why: "One area together", items: order.slice(start) as ItemId[] });
  });
  const guide: ReviewGuide = {
    purpose: "Settings screens read and save through one form. The commit that moves them says so.",
    attention: "Two screens stay on the old store, and only one of them has a stated reason.",
    explainers: from.shared.map((dep) => ({ id: idOf(dep.path), title: dep.path, summary: `It is ${dep.state} here.`, body: "Every screen calls it with its own name.", files: [dep.path], items: order.filter((id) => dep.consumers.some((c) => idOf(c) === id)) as ItemId[] })),
  };
  files["review.json"] = { text: JSON.stringify({ format: 1, review, chapters: from.chapters.map((c, i) => ({ n: i + 1, title: c.title, blurb: "" })), items: order, path, guide, pr: { title: "Move settings screens to one form", body: "Settings screens use one form." } }) };
  return files;
}

describe("a migration review from plan to commit", () => {
  it("covers all 305 files with evidence the app can match, and shows the gap while one is left out", async () => {
    const bridge = new FakeRuntime();
    const server = await startServer({ home: tempDir("review-home-"), bridge, trackerMs: 0, log: () => {} });
    open.push(server);
    const { service } = server;
    const { review } = data(await service.createReview({ path: plan.project.path, title: plan.title, base: plan.base.ref, tip: plan.tip.ref, instructions: generationMessage(plan, { kind: "skip" }) }));
    await until(() => bridge.started.length === 1, "the writer to start");
    expect(bridge.started).toHaveLength(1);
    const thread = bridge.started[0]!.thread;
    const commit = async (files: WireFiles) => data(await service.commit(review as ReviewId, { thread, basis: data(await service.pull(review as ReviewId, [])).basis, files, note: null }, bridge.grant(thread)));
    const context = async () => data(await service.context(review as ReviewId, { thread, item: null }));
    expect(contextLines(await context()).some((line) => line.startsWith("  review plan: "))).toBe(true);

    const first = await commit(write(review, plan, [UNRELATED]));
    expect(first.created).toHaveLength(304);
    expect(first.warnings.filter((w) => w.severity === "error" || w.code === "file_not_in_diff")).toEqual([]);
    expect((await context()).uncovered).toEqual([UNRELATED]);

    await commit(write(review, plan));
    expect((await context()).uncovered).toEqual([]);
    const view = data(await service.view(review as ReviewId));
    expect(view.files).toHaveLength(305);
    // Every edit in every file is tied to an item, on the revision the plan named.
    expect(view.files.filter((f) => f.coverage?.unmapped !== false || f.coverage.gaps.length > 0).map((f) => f.path)).toEqual([]);
  }, 180_000);

  it("leaves an edit uncovered when an excerpt gives one side of it, or one edit of two", async () => {
    const { Coverage } = await import("../src/core/coverage");
    const { Git } = await import("../src/core/git");
    const { verifiedBlocks } = await import("../src/core/decisions/ranges");
    const reader = new Git();
    const state = await reader.state(repo.root, "main", "migrate/settings-forms");
    if (state.kind !== "ok") throw new Error(state.reason);
    const live = { git: state, files: plan.files, baseBlobs: await reader.blobs(repo.root, state.mergeBase), tipBlobs: await reader.blobs(repo.root, state.tipSha) };
    const proof = await new Coverage(reader, null as never).proof(repo.root, live, plan.files.find((f) => f.path === BEHAVIOUR)!);
    const edits = excerptsOf(BEHAVIOUR);
    expect(proof.map.blocks).toHaveLength(2);
    expect(edits.flatMap((x) => verifiedBlocks(proof.map, x))).toEqual([0, 1]);
    expect(verifiedBlocks(proof.map, edits[0]!)).toEqual([0]);
    expect(verifiedBlocks(proof.map, { ...edits[0]!, before: null })).toEqual([]);
    expect(verifiedBlocks(proof.map, { ...edits[0]!, after: "import { useSettingsForm }" })).toEqual([]);
  });

  it("writes 300 screens with every item's evidence, reasons owned and links to what they share", () => {
    const parsed = parseWorkingCopy(write("r_8f2k3a", plan), "r_8f2k3a" as ReviewId);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues.slice(0, 3)));
    const { items, guide } = parsed.value;
    expect(items.flatMap((i) => itemChecks(i.content, i.id, true))).toEqual([]);
    expect(guideIssues(guide!, new Set(items.map((i) => i.id)), new Set(plan.files.map((f) => f.path)))).toEqual([]);
    expect(guide?.explainers?.map((e) => e.items.length)).toEqual([300, 298]);
    expect(items.every((i) => i.content.pros.length === 0 && i.content.cons.length === 0)).toBe(true);
    const telematics = items.find((i) => i.content.files[0] === BEHAVIOUR)!;
    expect(telematics.content).toMatchObject({ route: "/settings/telematics?tab=tracking", why: expect.stringContaining("I infer") });
  });

  it("plans a tiny change as one chapter, with nothing to ask", async () => {
    const small = data(await inspectPlan({ path: makeReviewedRepo().root }));
    expect(small.chapters).toHaveLength(1);
    expect(small.questions).toEqual([]);
    expect(small.shared).toEqual([]);
  });
});

describe("the guide and the route in a working copy", () => {
  const ID = "r_8f2k3a" as ReviewId;
  const copy = (manifest: object, item: object = {}): WireFiles => ({
    "review.json": { text: JSON.stringify({ format: 1, review: ID, chapters: [{ n: 1, title: "One" }], items: ["a-item"], ...manifest }) },
    "items/a-item/item.json": { text: JSON.stringify({ chapter: 1, title: "A", summary: "It does.", files: ["a.ts"], noEvidence: "Nothing can.", ...item }) },
  });
  const parse = (manifest: object, item?: object) => parseWorkingCopy(copy(manifest, item), ID);
  it("accepts only full object ids alongside reasons attributed to commits", () => {
    const why = "Keep offline drafts available.";
    for (const whyCommit of ["HEAD", "-p", "a".repeat(12), "a".repeat(41), "a".repeat(40) + "\n"]) {
      expect(parse({}, { why, whySource: "commit", whyCommit }).ok).toBe(false);
    }
    expect(parse({}, { why, whySource: "reviewer", whyCommit: "a".repeat(40) }).ok).toBe(false);
    expect(parse({}, { why, whySource: "commit", whyCommit: "a".repeat(64) }).ok).toBe(true);
    expect(parse({}, { why, whySource: "commit" }).ok).toBe(true);
  });

  it("only shows the original Git message when the citation belongs to the displayed comparison", async () => {
    const project = makeReviewedRepo();
    const other = project.sha("feature");
    const message = "Leave offline drafts in place\n\nMoving the drafts first avoids losing a local edit.";
    project.write("a.ts", "export const offline = true;\n");
    const sha = project.commit(message);
    project.write("b.ts", "export const next = 1;\n");
    project.commit("Another change");
    const bridge = new FakeRuntime();
    const server = await startServer({ home: tempDir("review-reasons-"), bridge, trackerMs: 0, log: () => {} });
    open.push(server);
    const { service } = server;
    const review = data(await service.createReview({ path: project.root, title: "Drafts", base: "main", tip: "feature", instructions: "" })).review as ReviewId;
    await until(() => bridge.started.length === 1, "the independent writer");
    const basis = data(await service.pull(review, [])).basis;
    const grant = bridge.grant(bridge.started[0]!.thread);
    const input = (whyCommit: string) => ({
      basis,
      thread: bridge.started[0]!.thread, note: null,
      files: copy({ review }, { why: "Keep edits safe.", whySource: "commit", whyCommit }),
    });
    for (const id of [project.sha("main"), "0".repeat(40)]) {
      for (const result of [await service.validate(review, input(id), grant), await service.commit(review, input(id), grant)]) {
        expect(result).toMatchObject({ ok: false, error: { code: "validation_failed", issues: [{ pointer: "/whyCommit" }] } });
      }
    }
    data(await service.commit(review, input(sha), grant));
    const item = () => service.item(review, "a-item" as ItemId).then(data);
    expect((await item()).reasonSource).toEqual({ sha, message, truncated: false });
    git(project.root, "checkout", "-q", "--detach", other);
    git(project.root, "branch", "-f", "feature", other);
    await service.tick();
    const historical = await item();
    expect(historical.content.whyCommit).toBe(sha);
    expect(historical.reasonSource).toBeNull();
    expect((await service.commit(review, input(sha), grant)).ok).toBe(false);
    const current = data(await service.pull(review, [])).basis;
    expect((await service.commit(review, { ...input(sha), basis: current }, grant)).ok).toBe(false);
    expect(data(await service.commit(review, { ...input(sha), thread: null, basis: current }, { thread: null })).unchanged).toBe(1);
  });
  const value = (manifest: object, item?: object) => {
    const parsed = parse(manifest, item);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    return parsed.value;
  };
  const review = { id: ID, projectId: "p_000000000000", title: "T", base: "main", tip: "x", createdAt: "", settledAt: null } as never;

  it("round-trips the source of a reason and checks links from overview cautions", () => {
    const guide = { purpose: "Keep drafts.", attention: "One screen differs.", attentionItems: ["a-item", "a-item"] };
    const first = value({ guide }, { why: "A reviewer requested this.", whySource: "reviewer" });
    expect(first.guide?.attentionItems).toEqual(["a-item"]);
    expect(guideIssues(first.guide!, new Set(), new Set())).toMatchObject([{ pointer: "/guide/attentionItems/0", severity: "error" }]);
    const pulled = emitWorkingCopy({ review, chapters: first.chapters, order: first.order, path: null, pr: null, guide: first.guide, items: first.items });
    const result = parseWorkingCopy(pulled, ID);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.value.items[0]?.content.whySource).toBe("reviewer");
    expect(result.value.items[0]?.hash).toBe(first.items[0]?.hash);
    expect(parse({}, { whySource: "reviewer" }).ok).toBe(false);
    expect(parse({}, { why: "Uncertain.", whySource: "guaranteed" }).ok).toBe(false);
  });

  it("leaves an item with no route, and a review with no guide, exactly as they were", () => {
    const plain = value({});
    expect(plain.guide).toBeNull();
    expect(plain.items[0]?.content).not.toHaveProperty("route");
    expect(value({}, { route: null }).items[0]?.hash).toBe(plain.items[0]?.hash);
    expect(value({}, { route: "/a" }).items[0]?.hash).not.toBe(plain.items[0]?.hash);
    // The hash of these words as the parent commit computed it.
    expect(contentHash(plain.items[0]!.content)).toBe("6e129f695751a59fc28de05b48935af0e39ab9c13b1ea726d4e27e7256fc62b2");
    const pulled = emitWorkingCopy({ review, chapters: plain.chapters, order: plain.order, path: null, pr: null, items: plain.items });
    const json = (path: string) => JSON.parse((pulled[path] as { text: string }).text) as object;
    expect(json("review.json")).not.toHaveProperty("guide");
    expect(json("items/a-item/item.json")).not.toHaveProperty("route");
  });

  it("carries a guide and a route through a pull and back, and drops a link to an item that went", () => {
    const guide = { purpose: "Why it exists.", explainers: [{ id: "form", title: "The form", summary: "One form.", body: "It holds `fields`.", files: ["src/form.ts"], items: ["a-item", "gone"] }] };
    const first = value({ guide }, { route: "/vehicles/:id/settings?tab=tracking#top" });
    expect(guideIssues(first.guide!, new Set(["a-item" as ItemId]), new Set()).map((i) => [i.code, i.severity, i.pointer])).toEqual([["invalid_manifest", "error", "/guide/explainers/0/items/1"], ["file_not_in_diff", "warning", "/guide/explainers/0/files/0"]]);
    const pulled = emitWorkingCopy({ review, chapters: first.chapters, order: first.order, path: null, pr: null, guide: first.guide, items: first.items });
    const again = parseWorkingCopy(pulled, ID);
    if (!again.ok) throw new Error(JSON.stringify(again.issues));
    expect(again.value.guide).toEqual({ ...first.guide, explainers: [{ ...first.guide!.explainers![0], items: ["a-item"] }] });
    expect(again.value.items[0]?.hash).toBe(first.items[0]?.hash);
  });

  it("needs only a purpose, and refuses a guide that breaks its shape", () => {
    expect(value({ guide: { purpose: "Why." } }).guide).toEqual({ purpose: "Why." });
    const e = { id: "x", title: "X", summary: "S.", body: "B." };
    for (const [guide, pointer] of [[{}, "/guide/purpose"], [{ purpose: " " }, "/guide/purpose"], [{ purpose: "p", extra: 1 }, "/guide"], [{ purpose: "p", explainers: [e, e] }, "/guide/explainers/1/id"], [{ purpose: "p", explainers: [{ ...e, id: "Bad Id" }] }, "/guide/explainers/0/id"], [{ purpose: "p", explainers: [{ ...e, files: ["../x"] }] }, "/guide/explainers/0/files/0"], [{ purpose: "p", explainers: [{ ...e, items: ["NO"] }] }, "/guide/explainers/0/items/0"]] as const) {
      const parsed = parse({ guide });
      expect(parsed.ok ? null : parsed.issues.map((i) => [i.code, i.pointer])).toEqual([["invalid_manifest", pointer]]);
    }
    expect(value({ guide: { purpose: "It will leverage this." } }).warnings).toEqual([expect.objectContaining({ code: "style", pointer: "/guide/purpose" })]);
  });

  it("takes only a route that stays in the app", () => {
    for (const route of ["/", "/a/b?x=1#y", "/vehicles/:id", "/a/[slug]", "/a..b/c", "/search?next=../x"]) expect(value({}, { route }).items[0]?.content).toMatchObject({ route });
    for (const route of ["settings", "//evil.test", "/\\evil.test", "https://evil.test/a", "javascript:alert(1)", "/a/../b", "/a/%2e%2e/b", "/a b", "/a\nb", "/a%5cb", `/${"a".repeat(600)}`]) {
      const parsed = parse({}, { route });
      expect(parsed.ok ? route : parsed.issues.map((i) => i.pointer)).toEqual(["/route"]);
    }
  });
});
