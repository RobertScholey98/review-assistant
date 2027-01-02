import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ok, type FileDiff, type ReviewView, type ThreadN } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { GapDrafts } from "../../src/renderer/inspection/gapDrafts";
import { NO_TABS, openTab } from "../../src/renderer/viewerTabs";
import { drawn, undrawn } from "./drawn";

/**
 * The diff of a file on a writer's branch, which the panel keeps so that it need not be read at every drawing. What it
 * keeps is the diff up to one commit, so it is kept by that commit. How many commits the branch is ahead of the tip
 * does not name one: a branch that is amended or rebased is as far ahead as before, at another commit.
 */
const path = "src/lock.ts";
const thread = 1 as ThreadN;
const tabs = openTab(NO_TABS, { kind: "diff", path, thread, item: null });

/** The review with its writer's branch at `head`, one commit ahead of the tip. */
const reviewAt = (head: string) => ({
  review: { id: "r_example1", settledAt: null, tip: "topic" }, files: [], items: [], chains: [], itemChains: [],
  git: { kind: "ok", baseSha: "base", mergeBase: "base", tipSha: "tip" },
  threads: [{ n: thread, work: { branch: "review/r_example1/lock-1", state: "ahead", ahead: 1, head, files: [{ path, added: 1, removed: 0, status: "modified", binary: false, from: null }] } }],
}) as unknown as ReviewView;

afterEach(undrawn);

it("reads a thread's diff again when its branch is at another commit the same number of commits ahead", async () => {
  let review = reviewAt("a".repeat(40));
  // The host answers with the branch's diff as it is when asked.
  const diff = vi.fn<Api["diff"]>(async () => ok({ path, text: `@@ -1 +1 @@\n-old\n+${review.threads[0]!.work!.head}\n`, from: "topic", to: "review/r_example1/lock-1" } as FileDiff));
  const { again } = await drawn(() => import("../../src/renderer/Viewer"), ({ Viewer }) => ({
    tree: Viewer({
      api: { diff } as unknown as Api, review, item: null, tabs, onTabs: vi.fn(), stacked: true, width: 540, onWidth: vi.fn(),
      positions: { current: new Map() }, gapDrafts: new GapDrafts(), diff: { layout: "unified", wrap: false }, onDiffPrefs: vi.fn(),
    }) as ReactNode,
  }), { follow: true });
  await vi.waitFor(() => expect(diff).toHaveBeenCalledTimes(1));
  again();

  // The writer amends its commit. The branch is one commit ahead as before, and changes the same file.
  review = reviewAt("b".repeat(40));
  again();
  await vi.waitFor(() => expect(diff).toHaveBeenCalledTimes(2));
  expect(diff).toHaveBeenLastCalledWith("r_example1", path, thread, false);

  // Nothing is read for a drawing of the same commit.
  again();
  review = reviewAt("b".repeat(40));
  again();
  expect(diff).toHaveBeenCalledTimes(2);
});
