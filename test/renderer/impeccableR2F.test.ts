import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ReviewId } from "../../src/core/types";
import type { Completion, ServiceView } from "../../src/core/verification/types";
import type { Api } from "../../src/renderer/api";
import { Finish } from "../../src/renderer/verification/Finish";
import { RouteLink } from "../../src/renderer/verification/RouteLink";

const head = "a".repeat(40);
const other = head.slice(0, -1) + "b";
const at = "2026-12-01T12:00:00Z";

it.each([
  [head, "Checks changed"],
  [other, "Different commit"],
  [null, "Commit unknown"],
] as const)("describes the earlier decision against %s without reading private text or granting authority", (current, relation) => {
  const state: Completion = {
    head: current, ownership: "peer", token: null, draft: null, completedAt: null, verification: null,
    earlierDecision: { at, head },
    readiness: { ready: false, blockers: [{ key: "checks", code: "tests_unavailable", message: "Tests unavailable." }] },
  };
  const navigation = vi.fn();
  const html = renderToStaticMarkup(createElement(Finish, {
    api: { navigation } as unknown as Api, review: "r_private" as ReviewId, state, busy: false,
    visit: vi.fn(), finish: vi.fn(), refresh: vi.fn(), suggest: vi.fn(), recheck: vi.fn(),
  }));
  expect(html).toContain(relation);
  expect(html).toContain(at);
  expect(html).not.toMatch(/data-copy-draft|data-pr-body|data-finish-review|<details[^>]* open/);
  expect(navigation).not.toHaveBeenCalled();
});

it("keeps the complete local destination through wrapping and withdraws it when the comparison changes", () => {
  const origin = "http://127.0.0.1:8123";
  const route = "/files/long%2Fsegment//" + "x".repeat(120) + "?sort=recent#top";
  const service: ServiceView = {
    run: "run", plan: "dev", steps: [], startedAt: at, stale: [], problems: [], checks: [], log: "",
    revision: { head, folder: "/fixture", branch: "main", inputs: "clean", uncommitted: 0 },
    state: { kind: "ready", exposure: "loopback", origin, port: 8123, readyAt: at, printed: null, moved: null },
    earlierFailure: null, cause: null,
  };
  const onRun = vi.fn();
  const link = (current: string, path = route, app = service) =>
    renderToStaticMarkup(createElement(RouteLink, { head: current, route: path, service: app, onRun }));
  const html = link(head);
  expect(html).toContain('href="' + origin + route + '"');
  expect(html.replace(/<[^>]+>/g, "")).toContain(origin.slice(7) + route);
  expect(link(other)).not.toContain("href=");
  expect(link(head, route, { ...service, stale: ["files"] })).not.toContain("href=");
  expect(link(head, "//outside.example")).not.toContain("href=");
  expect(onRun).not.toHaveBeenCalled();
});
