import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agent, health } from "../src/core/http/agent";
import { local } from "../src/core/http/local";
import { matcher, type Route, type SegmentName } from "../src/core/http/route";
import { ui, uiEvents } from "../src/core/http/ui";
import type { BlobHash, ReviewId, ThreadN } from "../src/core/types";
import { bad, call, setup } from "./httpHarness";

const review = "r_example1" as ReviewId;
const hash = "a".repeat(64) as BlobHash;
const samples = {
  review, item: "some-item", hash, uploadHash: hash, chatFile: "f".repeat(36), learn: "12",
  thread: "7", session: hash, control: "7", setup: "b".repeat(32),
} satisfies Record<SegmentName, string>;

const all = [...Object.values(agent), ...Object.values(ui), ...Object.values(local), health, uiEvents];

describe("the shared HTTP routes", () => {
  it("keeps the wire surface used by existing clients", () => {
    // The pre-refactor server's matchers, independent of today's request builders.
    const expected = readFileSync(new URL("./fixtures/httpRoutes.txt", import.meta.url), "utf8");
    const actual = all.map(route => {
      const path = matcher(route).source.slice(1, -1).replaceAll("\\/", "/").replace(/\(\?<\w+>/g, "(");
      return [route.method, route.auth, route.format, path].join(" ");
    });
    expect(actual.sort()).toEqual(expected.trimEnd().split(/\r?\n/));
  });

  it("builds an unambiguous path for every endpoint and rejects a token from the other client", async () => {
    const ctx = await setup();
    for (const endpoint of all) {
      const args = endpoint.template.split("/").filter(part => part.startsWith(":"))
        .map(part => samples[part.slice(1) as SegmentName]);
      // Exercise the builder with representative path segments before any body validation.
      const { path, method } = Reflect.apply(endpoint, undefined, args);
      const matches: Route[] = all.filter(route => route.method === method && matcher(route).test(path));
      expect(matches.map(route => route.template), path).toEqual([endpoint.template]);
      expect(path, endpoint.template).toMatch(/^\//);
      if (endpoint === health) {
        expect(await call(ctx, "", method, path)).toMatchObject({ status: 200, result: { ok: true } });
        continue;
      }
      if (Object.values(local).some(route => route === endpoint)) {
        expect(endpoint.auth, endpoint.template).toBe("local");
        // A local route takes a signature made with the home's key, so neither client's token opens it.
        for (const token of [ctx.server.uiToken, ctx.agentToken])
          expect(await bad(call(ctx, token, method, path)), path).toMatchObject({ status: 401, code: "unauthorized" });
        continue;
      }
      const auth = Object.values(agent).some(route => route === endpoint) ? "agent" : "ui";
      expect(endpoint.auth, endpoint.template).toBe(auth);
      const wrong = auth === "agent" ? ctx.server.uiToken : ctx.agentToken;
      expect(await bad(call(ctx, wrong, method, path)), path).toMatchObject({ status: 401, code: "unauthorized" });
    }
  });

  it("preserves repeated pull items and encodes query values exactly once", () => {
    expect(agent.pull(review, { item: ["one", "two"] }).path).toBe("/v1/agent/reviews/r_example1/pull?item=one&item=two");
    expect(agent.context(review, {}).path).toBe("/v1/agent/reviews/r_example1/context");
    expect(agent.list({ path: "/A + B/%?&" }).path).toBe("/v1/agent/reviews?path=%2FA+%2B+B%2F%25%3F%26");
    expect(ui.diff(review, { path: "a&b", thread: 3 as ThreadN, context: "file" }).path)
      .toBe("/v1/ui/reviews/r_example1/diff?path=a%26b&thread=3&context=file");
    expect(ui.chatFile(review, "a/b?#").path).toBe("/v1/ui/reviews/r_example1/chat-files/a%2Fb%3F%23");
  });

  it("keeps the session, Learn, setup and image matchers restricted to their wire formats", () => {
    const base = "/v1/ui/reviews/" + review;
    expect(matcher(ui.control).test(base + "/session/3/control")).toBe(true);
    expect(matcher(ui.control).test(base + "/session/" + hash + "/control")).toBe(true);
    expect(matcher(ui.session).test(base + "/session/3")).toBe(false);
    expect(matcher(ui.learn).test(base + "/learn/0")).toBe(false);
    expect(matcher(ui.readSetup).test("/v1/ui/projects/setup/abc")).toBe(false);
    expect(matcher(agent.upload).test("/v1/agent/blobs/missing")).toBe(false);
    expect(agent.upload(hash)).toMatchObject({ method: "POST", path: "/v1/agent/blobs/" + hash, format: "upload" });
    expect(agent.download(hash).format).toBe("bytes");
    expect(ui.blob(hash).format).toBe("bytes");
    expect(uiEvents().format).toBe("events");
  });
});
