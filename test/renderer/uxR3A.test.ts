import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Api } from "../../src/renderer/api";
import { writer } from "../../src/renderer/planning/choices";
import { pickerHeight } from "../../src/renderer/planning/modelCatalog";
import { WriterFields } from "../../src/renderer/planning/WriterFields";

describe("Opening the model list", () => {
  it("reserves the custom actions on small catalogues and caps long ones at eight rows", () => {
    expect(pickerHeight(1, 28, 150, 410)).toBe(234);
    expect(pickerHeight(3, 28, 150, 410)).toBe(234);
    expect(pickerHeight(5, 28, 150, 410)).toBe(290);
    expect(pickerHeight(100, 28, 150, 600)).toBe(374);
  });

  it("fits whole rows between the header and trigger at large text", () => {
    expect(pickerHeight(12, 32.5, 150, 400)).toBe(378);
    expect(pickerHeight(3, 32.5, 150, 219)).toBe(215);
  });
});

function controls(ownership: "peer" | "mine", access: "ask" | "write") {
  return renderToStaticMarkup(createElement(WriterFields, {
    api: {} as Api, scope: "plan", ownership, agent: { ...writer("codex"), access }, choose: () => {},
  }));
}

it("explains why peer access is fixed even if the previous writer had full access", () => {
  const html = controls("peer", "write");
  expect(html).toContain("Ask first");
  expect(html).toContain("commands and edits require approval");
  expect(html).not.toContain("data-plan-access");
  expect(html).not.toContain("without asking");
});

it("keeps effort next to the model and describes the chosen access before starting", () => {
  const html = controls("mine", "write");
  expect(html.indexOf("data-plan-writer")).toBeGreaterThan(0);
  expect(html.indexOf("data-plan-effort")).toBeGreaterThan(html.indexOf("data-plan-writer"));
  expect(html.indexOf("data-plan-access")).toBeGreaterThan(html.indexOf("data-plan-effort"));
  expect(html).toContain("run commands and edit files without asking");
  expect(controls("mine", "ask")).toContain("asks before running commands or editing files");
});
