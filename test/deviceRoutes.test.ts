import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { agent, health } from "../src/core/http/agent";
import { capabilityFor, device, deviceDoor, deviceEvents, type DeviceRoute } from "../src/core/http/device";
import { local } from "../src/core/http/local";
import { matcher, type Route, type SegmentName } from "../src/core/http/route";
import { ui, uiEvents } from "../src/core/http/ui";
import type { BlobHash, ReviewId } from "../src/core/types";
import { deviceSetup, operationId, pairPhone, send } from "./deviceHarness";
import { disposeTemps } from "./helpers";

afterAll(disposeTemps);

const review = "r_example1" as ReviewId;
const hash = "a".repeat(64) as BlobHash;
const samples = {
  review, item: "some-item", hash, uploadHash: hash, chatFile: "f".repeat(36), learn: "12",
  thread: "7", session: hash, control: "7", setup: "b".repeat(32),
} satisfies Record<SegmentName, string>;

const devices: Route[] = [...Object.values(deviceDoor), ...Object.values(device), deviceEvents];
const others: Route[] = [...Object.values(agent), ...Object.values(ui), ...Object.values(local), health, uiEvents];

const pathOf = (route: Route): string => route.template.split("/").map((part) => (part.startsWith(":") ? samples[part.slice(1) as SegmentName] : part)).join("/");

describe("the routes of the listener for phones", () => {
  it("are the ones listed, so a phone can be given nothing more without the list changing", () => {
    const expected = readFileSync(new URL("./fixtures/deviceRoutes.txt", import.meta.url), "utf8");
    const actual = devices.map((route) => {
      const path = matcher(route).source.slice(1, -1).replaceAll("\\/", "/").replace(/\(\?<\w+>/g, "(");
      return [route.method, route.auth, route.format, path].join(" ");
    });
    expect(actual.sort()).toEqual(expected.trimEnd().split(/\r?\n/));
  });

  it("are all under /v1/device, are all the device's own, and none is a route of the window, the agent or the local commands", () => {
    for (const route of devices) {
      expect(route.auth, route.template).toBe("device");
      expect(route.template, route.template).toMatch(/^\/v1\/device\//);
      const path = pathOf(route);
      expect(devices.filter((other) => other.method === route.method && matcher(other).test(path)).map((other) => other.template), path).toEqual([route.template]);
      expect(others.filter((other) => matcher(other).test(path)).map((other) => other.template), path).toEqual([]);
    }
    for (const route of others) {
      expect(route.auth, route.template).not.toBe("device");
      expect(devices.filter((other) => matcher(other).test(pathOf(route))).map((other) => other.template), route.template).toEqual([]);
    }
  });

  it("says what each route needs of a phone, and leaves nothing that changes a review to a phone that only reads", () => {
    const needs = Object.fromEntries((Object.keys(device) as DeviceRoute[]).map((name) => [name, capabilityFor(name, name === "topics" ? { kind: "list" } : name === "act" ? { kind: "approve" } : name === "verify" ? { kind: "run_tests" } : {})]));
    expect(needs).toEqual({
      about: "read", pushToken: "read", list: "read", view: "read", item: "read", diff: "read", history: "read", workspace: "read", topics: "read",
      session: "read", fixPreview: "read", blob: "read", positions: "read", savePosition: "read",
      mark: "review", converse: "review", reassess: "review", act: "review",
      verify: "direct", control: "direct", finish: "direct",
    });
    // The only POST routes a reader may call read, or say where the reader is.
    const readerPosts = (Object.keys(device) as DeviceRoute[]).filter((name) => device[name].method === "POST" && needs[name] === "read");
    expect(readerPosts.sort()).toEqual(["fixPreview", "history", "pushToken", "savePosition", "topics"]);
  });

  it("are each refused without a session, with either of the window's tokens, and on the window's own listener", async () => {
    // Every refusal draws on the caller's allowance, which this test is not about.
    const ctx = await deviceSetup({ limits: { door: { burst: 1000, perMinute: 1000 }, device: { burst: 1000, perMinute: 1000 } } });
    const phone = await pairPhone(ctx);
    for (const route of [...Object.values(device), deviceEvents] as Route[]) {
      const path = pathOf(route);
      const body = route.method === "POST" ? { body: {}, operation: operationId() } : {};
      for (const token of [undefined, ctx.server.uiToken, ctx.agentToken]) {
        const answer = await send(ctx, path, { method: route.method as "GET" | "POST", ...body, ...(token !== undefined && { token }) });
        expect({ status: answer.status, ok: answer.result.ok }, `${route.method} ${path}`).toEqual({ status: 401, ok: false });
      }
      const window = await fetch(`${ctx.url}${path}`, { method: route.method, headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" }, ...(route.method === "POST" && { body: "{}" }) });
      expect([400, 401], `${route.method} ${path} on the window's listener`).toContain(window.status);
    }
    // The way in takes no token at all, and answers nothing to a request that proves nothing.
    for (const route of Object.values(deviceDoor) as Route[]) {
      const answer = await send(ctx, pathOf(route), { body: {} });
      expect(answer.result.ok, route.template).toBe(false);
      expect([400, 401], route.template).toContain(answer.status);
    }
  });
});
