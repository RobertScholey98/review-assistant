import { expect, it } from "vitest";
import type { ChainN, CommitResult, NewReviewResult } from "../src/core/types";
import { git } from "./helpers";
import { act, agent, good, itemJson, manifest, refresh, setup, ui, view } from "./httpHarness";

// Human labels. The token affects buttons too. The supporting test is unrelated.
// The input's adjacent declarations share one block. Textarea edits are separated.
const path = "controls.css";
const css = (colour: string, radius: number, width: number) =>
  [
    ":root {",
    "  --surface: " + colour + ";",
    "}",
    "button { background: var(--surface); }",
    "input {",
    "  background: " + colour + ";",
    "  border-radius: " + radius + "px;",
    "}",
    "textarea {",
    "  background-color: " + colour + ";",
    "  display: block;",
    "  border-radius: " + radius + "px 0;",
    "  border-width: " + width + "px;",
    "}",
    "",
  ].join("\n");
const original = css("white", 2, 1),
  tip = css("white", 2, 3),
  final = css("grey", 8, 3);

it.each(["one send", "two sends", "editor", "external"])("keeps the same choices and evidence gaps after %s", async (route) => {
  const ctx = await setup(),
    {
      repo,
      bridge,
      server: { service },
    } = ctx;
  repo.write(path, original);
  repo.commit("Existing controls");
  git(repo.root, "branch", "-f", "main", "HEAD");
  repo.write(path, tip);
  repo.write("unrelated.test.ts", "export const retryLimit = 3;\n");
  repo.commit("Change width and add an unrelated retry test");
  const {
    review: { id },
  } = await good(
    agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", {
      path: repo.root,
      title: "Controls",
      thread: null,
      base: "main",
      tip: "feature",
    }),
  );
  const root = "/v1/ui/reviews/" + id;
  const send = async (text: string, next: string) => {
    const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", root + "/chains", { about: { kind: "review" }, text }));
    await act(ctx, id, { kind: "send_round", operation: crypto.randomUUID(), batchToken: (await view(ctx, id)).batchToken });
    await service.idle();
    const planner = bridge.started.at(-1)!.thread;
    bridge.finish(planner, false, JSON.stringify({ groups: [[chain + ".1"]], conflicts: [] }));
    await service.pollAsks();
    await service.idle();
    const writer = (await view(ctx, id)).coordination!.assignments.find((a) => a.state === "working")!.attempts.at(-1)!.threadId!;
    repo.write(path, next);
    repo.commit(text + "\n\nReview-Comment: " + id + "/" + chain);
    await good(
      agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", { thread: writer, chain, text: "Updated controls.", outcome: "changed" }),
    );
    bridge.finish(writer);
    for (let n = 0; n < 4; n++) {
      await service.pollRounds();
      await service.pollAsks();
      await service.idle();
    }
  };
  if (route === "editor") {
    const fingerprint = (await view(ctx, id)).files.find((f) => f.path === path)!.fingerprint;
    const { revision } = await good(ui<{ revision: string }>(ctx, "POST", root + "/source", { path, fingerprint }));
    await good(ui(ctx, "POST", root + "/source/commit", { path, revision, text: final }));
  } else if (route === "external") {
    repo.write(path, final);
    repo.commit("Colour and radius");
  } else if (route === "one send") await send("Change colour and radius", final);
  else {
    await send("Change colour", css("grey", 2, 3));
    await send("Round corners", final);
  }
  await refresh(ctx, id);
  expect(git(repo.root, "show", "HEAD:" + path).trim()).toBe(final.trim());
  const excerpt = (start: number, end = start + 1) => {
    const quote = (source: string) => source.split("\n").slice(start, end).join("\n");
    return { file: path, before: quote(original), after: quote(final) };
  };
  const item = (title: string, ...excerpts: ReturnType<typeof excerpt>[]) => itemJson({ title, files: [path], excerpts });
  const result = await good(
    agent<CommitResult>(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
      thread: null,
      files: {
        "review.json": manifest(id, undefined, ["input", "radius", "colour"]),
        "items/input/item.json": item("Input appearance", excerpt(4, 8)),
        "items/radius/item.json": item("Corners", excerpt(6), excerpt(11)),
        "items/colour/item.json": item("Colour", excerpt(5), excerpt(9)),
      },
    }),
  );
  // A narrow quote cannot take credit for the adjacent declaration or the width.
  expect(result.warnings.filter((w) => w.code === "context_only")).toHaveLength(3);
  const current = await view(ctx, id);
  expect(current.items.map((i) => [i.id, i.approval.state])).toEqual([
    ["input", "none"],
    ["radius", "none"],
    ["colour", "none"],
  ]);
  expect(current.files.find((f) => f.path === path)?.coverage).toMatchObject({
    matches: [
      { item: "input", blocks: [1] },
      { item: "colour", blocks: [2] },
    ],
    gaps: [0, 3],
    approved: false,
  });
  expect(current.files.find((f) => f.path === "unrelated.test.ts")?.coverage).toMatchObject({ unmapped: true, approved: false });
});

it.each([true, false])("D2 · a distant excerpt on the linked target covers the writer's block=%s", async (linked) => {
  const ctx = await setup(),
    {
      repo,
      bridge,
      server: { service },
    } = ctx;
  const middle = Array.from({ length: 12 }, (_, i) => "/* " + i + " */").join("\n");
  const text = (a: number, b: number) => ".first { width: " + a + "px; }\n" + middle + "\n.last { width: " + b + "px; }\n";
  repo.write(path, text(1, 1));
  repo.commit("Initial sizes");
  git(repo.root, "branch", "-f", "main", "HEAD");
  repo.write(path, text(2, 1));
  repo.commit("Earlier first width");
  const {
    review: { id },
  } = await good(
    agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", {
      path: repo.root,
      title: "Sizes",
      thread: null,
      base: "main",
      tip: "feature",
    }),
  );
  const publish = async () => {
    const item = (title: string, line: number) =>
      itemJson({
        title,
        files: [path],
        excerpts: [{ file: path, before: text(1, 1).split("\n")[line], after: text(2, 2).split("\n")[line] }],
      });
    await good(
      agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
        thread: null,
        files: {
          "review.json": manifest(id, undefined, ["first", "last"]),
          "items/first/item.json": item("First width", 0),
          "items/last/item.json": item("Last width", 13),
        },
      }),
    );
  };
  const root = "/v1/ui/reviews/" + id;
  await good(ui(ctx, "POST", root + "/chains", { about: { kind: "review" }, text: "Change the last width" }));
  await act(ctx, id, { kind: "send_round", operation: crypto.randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await service.idle();
  bridge.finish(bridge.started.at(-1)!.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
  await service.pollAsks();
  await service.idle();
  const thread = bridge.started.at(-1)!.thread;
  repo.write(path, text(2, 2));
  repo.commit("Last width");
  const sha = repo.sha("feature");
  await refresh(ctx, id);
  await publish();
  const part = { key: "1.1.1", outcome: "changed", reason: "Last width", commits: [sha], items: [linked ? "last" : "first"] };
  await good(
    agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
      thread,
      assignment: 1,
      chain: 1,
      text: "Updated.",
      report: JSON.stringify({ attempt: 1, parts: [part] }),
    }),
  );
  bridge.finish(thread);
  for (let i = 0; i < 4; i++) {
    await service.pollRounds();
    await service.idle();
  }
  const file = (await refresh(ctx, id)).files.find((f) => f.path === path)!;
  expect(file.coverage).toMatchObject({
    gaps: [],
    matches: [
      { item: "first", blocks: [0] },
      { item: "last", blocks: [1] },
    ],
  });
  if (linked) expect(file.gap).toBeUndefined();
  else expect(file.gap).toMatchObject({ category: "scope", parts: ["1.1.1"], blocks: [1] });
});
