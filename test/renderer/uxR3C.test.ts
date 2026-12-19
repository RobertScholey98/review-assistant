import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChangeHistory } from "../../src/core/history/types";
import { Revisions } from "../../src/renderer/history/Revisions";
import { CommitDetails } from "../../src/renderer/inspection/CommitDetails";

const parent = "a".repeat(40);
const selected = "b".repeat(40);
const current = "c".repeat(40);

function render(reverse: boolean, head: string) {
  const history: ChangeHistory = {
    path: "delay.ts", base: parent, head, selected, reverse, from: reverse ? selected : parent, to: reverse ? parent : selected,
    points: [], files: [], diff: null,
    commits: [{ subject: "Adjust the interval", sha: selected, origin: "editor", author: "Example", chains: [], paths: ["delay.ts"] }],
  };
  const html = renderToStaticMarkup(createElement(Revisions, { history, onCompare: vi.fn(), disabled: false }));
  const [summary, details] = html.split("</summary>");
  return { summary: summary!.replace(/<[^>]+>/g, ""), details: details! };
}

describe("revision labels", () => {
  it("separates an earlier change from current code and retains the full commit IDs", () => {
    const { summary, details } = render(false, current);
    expect(summary).toMatch(/Parent.*Selected.*Excludes current commit/);
    expect(summary).not.toContain(selected.slice(0, 8));
    expect(details).toContain("Adjust the interval");
    for (const sha of [parent, selected, current]) expect(details).toContain(sha);
  });

  it("marks the selected endpoint of the inverse when it is the current commit", () => {
    const { summary, details } = render(true, selected);
    expect(summary).toMatch(/Selected \(current\).*Parent/);
    expect(details.split(selected)).toHaveLength(2);
    expect(details).toContain(parent);
  });

  it("never substitutes another revision when the displayed code is unverified", () => {
    const html = renderToStaticMarkup(createElement(CommitDetails, {
      label: "Unverified revision", entries: [["Cited commit", parent], ["Displayed code", undefined]],
    }));
    expect(html).toContain("Unverified revision");
    expect(html).toContain("Cited commit " + parent.slice(0, 8));
    expect(html).not.toContain("Displayed code");
  });
});
