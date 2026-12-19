import { describe, expect, it } from "vitest";
import { SETTLED_REFUSAL } from "../src/core/conversation";
import { seeded, setup, TestGit } from "./httpHarness";

describe("review dispatch and view consistency", () => {
  it("refuses inherited property names passed directly to the service", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    for (const kind of ["constructor", "toString", "__proto__"]) {
      // @ts-expect-error Exercise an untyped in-process caller outside the HTTP parser.
      const result = await ctx.server.service.act(id, { kind });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    }
  });

  it("allows a check past a blocked write while a later rename waits its turn", async () => {
    const git = new TestGit();
    const ctx = await setup(git);
    const id = await seeded(ctx);
    const service = ctx.server.service;
    const held = git.holdNext();
    const changing = service.act(id, { kind: "set_refs", base: "main", tip: "feature" });
    await held.asked;
    const rename = service.act(id, { kind: "rename", title: "After the comparison" });
    try {
      expect(await service.act(id, { kind: "check" })).toMatchObject({
        ok: true, data: { review: { title: "Feature work" } },
      });
    } finally {
      held.letGo();
    }
    expect(await changing).toMatchObject({ ok: true });
    expect(await rename).toEqual(await service.view(id));
    expect(await service.view(id)).toMatchObject({ data: { review: { title: "After the comparison" } } });
  });

  it("rechecks the settlement guard when a readiness check overlaps an archive", async () => {
    const git = new TestGit();
    const ctx = await setup(git);
    const id = await seeded(ctx);
    const service = ctx.server.service;
    const held = git.holdNext();
    const checking = service.verify(id);
    await held.asked;
    try {
      expect(await service.act(id, { kind: "settle", settled: true })).toMatchObject({ ok: true });
    } finally {
      held.letGo();
    }
    expect(await checking).toEqual({ ok: false, error: { code: "invalid_action", message: SETTLED_REFUSAL } });
  });
});
