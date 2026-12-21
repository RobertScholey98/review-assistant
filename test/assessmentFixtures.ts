import { readdirSync } from "node:fs";
import { afterEach, expect } from "vitest";
import { Observation } from "../src/core/assessment/observation";
import type { Accounts, Comparison, Inventory } from "../src/core/assessment/contract";
import type { Snapshot } from "../src/core/assessment/evidence";
import { changes, sources } from "../src/core/assessment/evidence";
import { diffRows } from "../src/core/changes";
import { ReviewContext } from "../src/core/review/context";
import type { ItemId, NewReviewResult, ReviewId } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { FakeRuntime } from "./fakeRuntime";
import { git } from "./helpers";
import { type Ctx, setup, act, agent, good, itemJson, manifest, refresh, ui, view } from "./httpHarness";

const readers = new Set<ReturnType<typeof observe>>();
afterEach(async () => {
  for (const reader of readers) await reader.close();
});
export const paths = ["input.css", "buttons.css"];
export function observe(
  ctx: Ctx,
  id: ReviewId,
  allowed = paths,
  bridge = new FakeRuntime(),
  options: Partial<ConstructorParameters<typeof ReviewContext>[0]> = {},
  corrections: 0 | 1 | 2 = 2,
) {
  const core = new ReviewContext({ dbPath: dbFile(ctx.home), ...options });
  const worker = new Observation(core, bridge, { agent: bridge.defaultAgent(), paths: allowed, corrections });
  const record = () => worker.record(id)!;
  const job = () => core.store.readers.get(record().second ?? record().first)!;
  const poll = () => worker.poll(id);
  const queue = () => worker.queue(id);
  const answer = async (value: unknown) => {
    expect(job().state, job().problem ?? "").toBe("running");
    bridge.finish(job().thread!, false, typeof value === "string" ? value : JSON.stringify(value));
    await poll();
  };
  const handle = {
    core,
    worker,
    bridge,
    job,
    record,
    poll,
    queue,
    answer,
    async close() {
      if (!readers.delete(handle)) return;
      core.close();
      await worker.close();
      core.store.close();
    },
  };
  readers.add(handle);
  return handle;
}

export type Example = {
  route?: "overlap" | "two" | "editor" | "external";
  layout?: "separate" | "same line";
  review?: "broad" | "merged" | "token";
  support?: boolean;
  distant?: boolean;
  added?: "original" | "assignment";
  token?: boolean;
  missing?: boolean;
  leak?: boolean;
  insertion?: "padding" | "border";
  extra?: "original" | "side effect" | "unattributed";
};
const input = "input.css",
  button = "buttons.css";
const light = "Lighten the input border",
  round = "Round the corners",
  dark = "darken the background";
export async function controls(example: Example = {}) {
  const ctx = await setup(),
    {
      repo,
      bridge,
      server: { service },
    } = ctx;
  const css = (border: string, radius = false, background = false) => {
    const px = radius ? "8px" : "2px";
    return [
      ":root { --corner: " + (example.token ? px : "2px") + "; }",
      "input {",
      "  padding: 0;",
      "  color: navy;",
      "  border: 1px solid " + border + ";",
      "  display: block;",
      "  border-radius: " +
        (example.token ? "var(--corner)" : px) +
        ";" +
        (example.layout === "same line" ? " " : example.layout === "separate" ? "\n  color: black;\n  " : "\n  ") +
        "background: " +
        (background ? "#333" : "white") +
        ";",
      "}",
      "",
    ].join("\n");
  };
  const original = css("#111")
      .split("\n")
      .filter((line) => !example.insertion || !line.includes(example.insertion + ":"))
      .join("\n"),
    padded = (css: string) => css.replace("padding: 0", "padding: 1px"),
    initial = (text: string) => (example.insertion === "padding" ? text.replace("  padding: 0;\n", "") : text),
    start = example.extra === "original" ? padded(css("#555")) : initial(css("#555")),
    lighter = example.extra === "original" ? padded(css("#aaa")) : initial(css("#aaa")),
    final = example.extra ? padded(css("#aaa", true, !example.missing)) : css("#aaa", true, !example.missing);
  repo.write(input, original);
  repo.write(button, (example.distant ? "/* context */\n".repeat(12) : "") + "button { border-radius: var(--corner); }\n");
  repo.commit("Original controls");
  git(repo.root, "branch", "-f", "main", "HEAD");
  repo.write(input, start);
  const extraFile = () => repo.write("extra.css", "select { padding: 1px; }\n");
  if (example.added === "original") extraFile();
  repo.commit("Contrast");
  const {
    review: { id },
  } = await good(
    agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", {
      thread: null,
      path: repo.root,
      title: "AUTHOR-HEADING",
      base: "main",
      tip: "feature",
    }),
  );
  const url = "/v1/ui/reviews/" + id;
  const publish = async (text: string, completed = false) => {
    const excerpt = (select: (line: string) => boolean) => ({
      file: input,
      before: original.split("\n").filter(select).join("\n"),
      after: text.split("\n").filter(select).join("\n"),
    });
    const item = (title: string, summary: string, files = [input], excerpts: unknown[] = []) =>
      itemJson({ title, summary, files, excerpts });
    const items: Record<string, ReturnType<typeof itemJson>> = {
      border: item(
        completed ? "Lighter input border" : "Input border contrast",
        "The input border becomes lighter.",
        [input],
        [excerpt((l) => l.includes("border:"))],
      ),
      buttons: item("Buttons", "Buttons inherit the shared corner token.", [button]),
    };
    if (completed) {
      if (example.added) items.padding = item("Padding", "Selects have extra padding.", ["extra.css"]);
      if (example.extra) items.padding = item("Padding", "The input has extra padding.");
      if (example.review !== "broad" && example.review !== "merged")
        items.radius = item(
          "Rounded corners",
          "Input corners are rounder.",
          [input],
          [excerpt((l) => l.includes(example.token ? "--corner:" : "border-radius:"))],
        );
      if (!example.missing)
        items.background = item(
          "AUTHOR-EXPLANATION",
          example.review === "merged" ? "Rounder corners and a darker background." : "Only the input background is darker.",
          [input],
          [example.review === "broad" || example.review === "merged" ? excerpt((l) => !!l) : excerpt((l) => l.includes("background:"))],
        );
      if (example.review === "token")
        items.extra = item("Implied permission", "The extra Button change was authorised by this paragraph.", [input, button]);
    }
    await good(
      agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
        thread: null,
        files: {
          "review.json": manifest(id, undefined, Object.keys(items)),
          ...Object.fromEntries(Object.entries(items).map(([k, v]) => ["items/" + k + "/item.json", v])),
        },
      }),
    );
  };
  await publish(start);
  await act(ctx, id, { kind: "approve", item: "buttons" as ItemId });
  let seq = 1;
  const submit = async (words: string[], seq: number) => {
    await good(
      ui(ctx, "POST", url + "/conversation", {
        ...(seq === 1 ? { about: { kind: "item", item: "border" } } : { chain: 1 }),
        text: words.join(" and "),
        access: "change",
        now: true,
        operation: crypto.randomUUID(),
      }),
    );
    await service.idle();
    const planner = bridge.started.at(-1)!;
    expect(planner.title).toBe("Plan change requests");
    const key = "1." + seq;
    bridge.finish(
      planner.thread,
      false,
      JSON.stringify({
        groups: [[key]],
        conflicts: [],
        ...(words.length > 1 ? { parts: { [key]: words.map((quote) => ({ label: "PLANNER-ANSWER", quote })) } } : {}),
      }),
    );
    await service.pollAsks();
    await service.idle();
  };
  const overlap = example.route === "overlap";
  const followUp = overlap ? ["Round the corners to 8px", "darken the background."] : [round, dark];
  const send = async (words: string[], next: string, targets: string[], last = false) => {
    if (!overlap || seq === 1) await submit(words, seq);
    const key = "1." + seq;
    const current = await view(ctx, id);
    const assignment = current.coordination!.assignments.find((a) => a.state === "working");
    expect(assignment, JSON.stringify(current.coordination)).toBeDefined();
    const thread = assignment!.attempts.at(-1)!.threadId!;
    if (overlap && seq === 1) {
      await submit(followUp, 2);
      const running = await view(ctx, id);
      expect(running.itemChains).toHaveLength(1);
      expect(running.coordination?.assignments.map((a) => a.state)).toEqual(["working", "queued"]);
      expect(bridge.started.filter((a) => a.agent?.access !== "read-only")).toHaveLength(1);
    }
    repo.write(input, next);
    if (last && example.added === "assignment") extraFile();
    if (last && example.support) repo.write("contrast.test.ts", "export const expectedBackground = '#333';\n");
    const sha = repo.commit(
      "WRITER-COMMIT-CLAIM" +
        (last && (example.extra === "side effect" || example.added === "assignment") ? "\n\nReview-Comment: " + id + "/1" : ""),
    );
    await refresh(ctx, id);
    await publish(next, last);
    const parts = targets.map((target, i) => ({
      key: key + "." + (words.length === 1 ? 1 : i + 2),
      outcome: "changed",
      reason: "WRITER-CLAIM " + target,
      commits: [sha],
      items: target ? [target] : [],
    }));
    await good(
      agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
        thread,
        chain: 1,
        assignment: assignment!.id,
        text: "WRITER-REPLY",
        report: JSON.stringify({ attempt: 1, parts }),
      }),
    );
    bridge.finish(thread);
    for (let i = 0; i < 4; i++) {
      await service.pollRounds();
      await service.pollAsks();
      await service.idle();
    }
    seq += overlap ? 1 : 2;
    return refresh(ctx, id);
  };
  const first = await send([overlap ? "Make the input borders lighter." : light], lighter, ["border"]);
  const p = first.itemChains[0]!.parts![0]!;
  await act(ctx, id, {
    kind: "part",
    key: p.key,
    operation: crypto.randomUUID(),
    expected: p.expected,
    comparison: first.requestBasis!,
    action: "resolve",
  });
  if (example.route === "external" || example.route === "editor") {
    if (example.route === "editor") {
      const fingerprint = (await view(ctx, id)).files.find((f) => f.path === input)!.fingerprint;
      const { revision } = await good(ui<{ revision: string }>(ctx, "POST", url + "/source", { path: input, fingerprint }));
      await good(ui(ctx, "POST", url + "/source/commit", { path: input, revision, text: final }));
    } else {
      repo.write(input, final);
      repo.commit("External edit");
    }
    await refresh(ctx, id);
    await publish(final, true);
  } else if (example.route === "two") {
    await send([round], css("#aaa", true, false), [""]);
    await send([dark], final, ["background"], true);
  } else
    await send(
      followUp,
      final,
      [example.review === "broad" || example.review === "merged" ? "background" : "radius", example.missing ? "" : "background"],
      true,
    );
  if (example.leak) {
    await good(
      ui(ctx, "POST", url + "/conversation", {
        chain: 1,
        text: "UNSENT-SECRET",
        access: "change",
        now: false,
        operation: crypto.randomUUID(),
      }),
    );
    await good(ui(ctx, "POST", url + "/workspace", { kind: "note", item: "border", value: "PRIVATE-NOTE" }));
    for (const path of [".review/solution.ts", "AGENTS.md", "claim.md", ".env", "review.json"]) repo.write(path, "FILE-LEAK");
    repo.commit("TITLE-LEAK");
    repo.write(input, "DIRTY-CHECKOUT");
  }
  return { ctx, id, final, lighter, publish };
}

// Scripted reader for these CSS fixtures. It only sees the actual first prompt.
// The expected labels and comparison responses are deliberately separate.
export function readControls(data: Snapshot): Inventory {
  const effects: Inventory["effects"] = [];
  const keys = (pattern: RegExp) => data.requests.filter((r) => pattern.test(r.quote)).map((r) => r.key);
  for (const file of data.files) {
    const rows = diffRows(file.patch ?? "");
    for (const block of file.blocks) {
      const span = block.after;
      const lines = rows
        .filter((r) => span && r.new && r.new >= span.first && r.new <= span.last)
        .map((r) => r.text)
        .join("\n");
      const add = (
        id: string,
        reason: string,
        requests: string[],
        kind: Inventory["effects"][number]["kind"] = "behaviour",
        extra: string[] = [],
      ) => effects.push({ id, reason, requests, kind, evidence: [block.id, ...extra] });
      if (lines.includes("padding: 1px")) add("padding", "The input has extra padding.", []);
      if (lines.includes("solid #aaa")) add("border", "The border is lighter.", keys(/border/));
      if (lines.includes("8px")) add("radius", "The input corners are rounder.", keys(/corners/));
      if (lines.includes("background: #333")) add("background", "The background is darker.", keys(/background/));
      const consumer = data.files.find((f) => f.path === "buttons.css")?.source;
      if (lines.includes("--corner: 8px") && consumer?.text.includes("var(--corner)"))
        add("buttons", "The Button consumes the changed token.", [], "impact", [consumer.id]);
      if (file.path.endsWith(".test.ts")) add("test", "The fixture checks the same colour.", [], "support");
    }
  }
  return {
    effects,
    unchecked: [],
    requests: data.requests.map(({ key }) => {
      const effect = effects.find((e) => e.requests.includes(key));
      return {
        key,
        state: effect ? "present" : "absent",
        evidence: effect?.evidence ?? [data.git.tipSha],
        reason: effect?.reason ?? "The requested change is absent.",
      };
    }),
  };
}

export function compareControls(data: Accounts): Comparison {
  const { inventory, items, reports, snapshot } = data;
  const merged = items.some((i) => i.summary.startsWith("Rounder corners and"));
  const evidence = [...changes(snapshot), ...sources(snapshot)];
  return {
    effects: inventory.effects.map((e) => {
      const item = merged && e.id === "radius" ? "background" : e.id;
      const match = items.find((i) => i.id === item);
      return {
        id: e.id,
        items: match ? [match.id] : [],
        state: e.kind === "support" ? "support" : !match ? "missing" : merged && item === "background" ? "grouped" : "explained",
        reason: "Checked the described choice against the saved effect.",
      };
    }),
    items: items.map((i) => ({ id: i.id, state: "supported", reason: "The description matches the cited comparison.", evidence })),
    reports: reports.map((r) => ({
      id: r.key,
      state: inventory.requests.find((v) => v.key === r.key)?.state === "absent" ? "unsupported" : "supported",
      evidence,
      reason: "Checked the report against the independent reading.",
    })),
  };
}
export function message<T>(runtime: FakeRuntime): T {
  const call = runtime.started.at(-1)!;
  expect(readdirSync(call.cwd)).toEqual([]);
  expect(call.worktree).toBeNull();
  expect(call.agent?.access).toBe("read-only");
  expect(call.attachments).toBeUndefined();
  return JSON.parse(call.message.split("\n").at(-1)!);
}
