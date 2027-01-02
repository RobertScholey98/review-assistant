import { renameSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { afterAll, describe, expect, it, vi } from "vitest";
import { OPERATION_HEADER } from "../src/core/sync/operations";
import { capabilityFor, device, DEVICE_ACTIONS, DEVICE_VERIFY, type DeviceAbout, type DeviceListing } from "../src/core/http/device";
import { SIGNATURE_WINDOW_MS, type PairReply } from "../src/core/devices/protocol";
import type { ReadingPosition } from "../src/core/sync/place";
import type { ChangeHistory } from "../src/core/history/types";
import type { FileDiff, ItemView, ReviewId, ReviewView, SessionActivity, WorkspaceMark } from "../src/core/types";
import { isOperation } from "../src/server/operations";
import { phoneRandom, testPhone } from "./deviceClient";
import { command, DEVICE_HOST, deviceSetup, deviceStream, LOGIN, operationId, pairPhone, send, showCode, signIn, type DeviceCtx, type PairedPhone } from "./deviceHarness";
import { TAILNET_NAME } from "./fakeTailscale";
import { disposeTemps, git, until } from "./helpers";
import { good, rows, seeded, ui, view } from "./httpHarness";

afterAll(disposeTemps);

/** A host with a seeded review and one paired phone that may do everything. */
async function paired(capabilities?: Parameters<typeof pairPhone>[1]): Promise<{ ctx: DeviceCtx; phone: PairedPhone; id: string }> {
  const ctx = await deviceSetup();
  const id = await seeded(ctx);
  await ctx.server.service.idle();
  const phone = await pairPhone(ctx, capabilities);
  return { ctx, phone, id };
}

const refused = (answer: { status: number; result: { ok: boolean; error?: { code: string; message: string } } }) => {
  if (answer.result.ok) throw new Error("expected the request to be refused");
  return { status: answer.status, code: answer.result.error!.code, message: answer.result.error!.message };
};

describe("the device listener", () => {
  it("answers a paired phone what the window is answered, without the folders in the list", async () => {
    const { ctx, phone, id } = await paired();
    const about = await phone.get<DeviceAbout>("/v1/device/about");
    expect(about.result).toMatchObject({ ok: true, data: { host: { id: phone.host, version: expect.any(String) }, device: { id: phone.device, name: "Test phone", capabilities: ["read", "review", "direct"] } } });

    const list = await phone.get<DeviceListing[]>("/v1/device/reviews");
    const desktop = await good(ui<Record<string, unknown>[]>(ctx, "GET", "/v1/ui/reviews"));
    expect(desktop[0]).toHaveProperty("checkoutPath");
    expect(list.result.ok && list.result.data.map((review) => review.id)).toEqual([id]);
    expect(list.result.ok && list.result.data[0]).not.toHaveProperty("checkoutPath");
    expect(JSON.stringify(list.result)).not.toContain(ctx.repo.root);

    const seen = await phone.get<ReviewView>(`/v1/device/reviews/${id}`);
    expect(seen.result.ok && seen.result.data.items.map((item) => item.id)).toEqual((await view(ctx, id as never)).items.map((item) => item.id));
    const item = await phone.get<ItemView>(`/v1/device/reviews/${id}/items/app-constants`);
    expect(item.result).toMatchObject({ ok: true });
    expect((await phone.get(`/v1/device/reviews/${id}/workspace`)).result).toEqual({ ok: true, data: [] });
    expect((await phone.get(`/v1/device/reviews/${id}/diff?path=src%2Fapp.ts`)).result).toMatchObject({ ok: true, data: { path: "src/app.ts", fingerprint: expect.any(String) } });
    expect((await phone.get(`/v1/device/reviews/${id}/diff?path=src%2Fapp.ts&context=file`)).result).toMatchObject({ ok: true });
    // The window can open any other file of the commit beside the review. A phone reads the review's own files.
    const beside = git(ctx.repo.root, "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n").find((path) => !git(ctx.repo.root, "diff", "--name-only", "main...HEAD").includes(path))!;
    expect(await good(ui(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent(beside)}&context=file`))).toMatchObject({ plain: { text: expect.any(String) } });
    expect(refused(await phone.get(`/v1/device/reviews/${id}/diff?path=${encodeURIComponent(beside)}&context=file`))).toMatchObject({ status: 404, code: "not_found" });
    expect((await phone.post(`/v1/device/reviews/${id}/topics`, { kind: "list" }, { operation: undefined })).result).toMatchObject({ ok: true });
  });

  it("refuses a request whose Host is not the machine's tailnet name and port, exactly, whatever else it carries", async () => {
    const { ctx, phone, id } = await paired();
    const port = new URL(ctx.deviceUrl()).port;
    const forged = [
      `127.0.0.1:${port}`, `localhost:${port}`, TAILNET_NAME, `${TAILNET_NAME}:443`, `${TAILNET_NAME}:${port}`, `${TAILNET_NAME.toUpperCase()}:7443`,
      `${TAILNET_NAME}.:7443`, `evil.example.com:7443`, `x${DEVICE_HOST}`, `${DEVICE_HOST}.evil.example.com`, `${DEVICE_HOST},${DEVICE_HOST}`, "",
    ];
    for (const host of forged) {
      for (const [path, sent] of [
        [`/v1/device/reviews/${id}`, { token: phone.token }],
        ["/v1/device/about", { token: phone.token }],
        ["/v1/device/session/challenge", { body: { device: phone.device, random: phoneRandom() } }],
        ["/v1/device/pair", { body: {} }],
        ["/v1/device/events", { token: phone.token }],
      ] as const) {
        const answer = await send(ctx, path, { ...sent, host });
        expect(refused(answer), `${JSON.stringify(host)} ${path}`).toEqual({ status: 401, code: "unauthorized", message: "unexpected Host header" });
      }
    }
    // A request with no Host at all is refused by Node before the listener sees it.
    expect((await send(ctx, "/v1/device/about", { token: phone.token, host: null })).status).toBe(400);
    // The header Serve adds with the name the caller asked for is not looked at.
    expect(refused(await send(ctx, "/v1/device/about", { token: phone.token, host: `127.0.0.1:${port}`, headers: { "x-forwarded-host": DEVICE_HOST } })).status).toBe(401);
    // And the right one is taken.
    expect((await phone.get("/v1/device/about")).status).toBe(200);
  });

  it("refuses a request with two `Host` headers, the right one first", async () => {
    const { ctx, phone } = await paired();
    const answer = await new Promise<string>((done, failed) => {
      const socket = connect(ctx.server.devices.port, "127.0.0.1", () =>
        socket.write(`GET /v1/device/about HTTP/1.1\r\nHost: ${DEVICE_HOST}\r\nHost: other.example.ts.net\r\nTailscale-User-Login: ${LOGIN}\r\nAuthorization: Bearer ${phone.token}\r\nConnection: close\r\n\r\n`));
      let said = "";
      socket.on("data", (chunk) => (said += String(chunk)));
      socket.on("error", failed);
      socket.on("close", () => done(said));
    });
    expect(answer).toMatch(/^HTTP\/1\.1 40[01] /);
    expect(answer).not.toContain(phone.device);
  });

  it("refuses any request that carries an Origin, as a browser's does", async () => {
    const { ctx, phone, id } = await paired();
    for (const origin of [`https://${DEVICE_HOST}`, `http://${DEVICE_HOST}`, "https://evil.example.com", "null", ""]) {
      for (const [path, sent] of [
        [`/v1/device/reviews/${id}`, { token: phone.token }],
        ["/v1/device/session/challenge", { body: { device: phone.device, random: phoneRandom() } }],
        ["/v1/device/events", { token: phone.token }],
      ] as const) {
        const answer = await send(ctx, path, { ...sent, headers: { origin } });
        expect(refused(answer), `${origin} ${path}`).toMatchObject({ status: 401, code: "unauthorized" });
      }
    }
  });

  it("refuses a token that arrives under another Tailscale login, or under none", async () => {
    const { ctx, phone, id } = await paired();
    for (const login of ["other@example.com", "", null, `x${LOGIN}`, `${LOGIN}.example.com`, LOGIN.toUpperCase()]) {
      expect(refused(await send(ctx, `/v1/device/reviews/${id}`, { token: phone.token, login })), String(login)).toMatchObject({ status: 401, code: "unauthorized" });
      expect((await deviceStream(ctx, phone.token, { login })).status, String(login)).toBe(401);
    }
    // A login sent twice reads as neither.
    const twice = await send(ctx, `/v1/device/reviews/${id}`, { token: phone.token, login: null, headers: { "tailscale-user-login": `${LOGIN}, ${LOGIN}` } });
    expect(refused(twice).status).toBe(401);
    // Signing in is held to the login too: the right signature under another login gets no token.
    expect(refused(await signIn(ctx, phone.phone, phone.host, phone.device, "other@example.com"))).toMatchObject({ status: 401 });
    expect(refused(await signIn(ctx, phone.phone, phone.host, phone.device, null))).toMatchObject({ status: 401 });
  });

  it("takes neither of the window's tokens, and the window's listener takes no device token and serves no device route", async () => {
    const { ctx, phone, id } = await paired();
    for (const token of [ctx.server.uiToken, ctx.agentToken, "", "x"]) {
      expect(refused(await send(ctx, `/v1/device/reviews/${id}`, { token })), token).toMatchObject({ status: 401, code: "unauthorized" });
      expect((await deviceStream(ctx, token)).status).toBe(401);
    }
    expect(refused(await send(ctx, `/v1/device/reviews/${id}`, {}))).toMatchObject({ status: 401 });
    // On the window's listener a device route is refused with every token there is.
    for (const token of [phone.token, ctx.server.uiToken, ctx.agentToken]) {
      const res = await fetch(`${ctx.url}/v1/device/reviews/${id}`, { headers: { authorization: `Bearer ${token}` } });
      expect([400, 401], token).toContain(res.status);
      expect(((await res.json()) as { ok: boolean }).ok).toBe(false);
    }
    // And a device token opens no UI route there.
    const res = await fetch(`${ctx.url}/v1/ui/reviews/${id}`, { headers: { authorization: `Bearer ${phone.token}` } });
    expect(res.status).toBe(401);
  });

  it("serves nothing of the window: no page, no UI, agent or local route, no health", async () => {
    const { ctx, phone, id } = await paired();
    for (const [method, path] of [
      ["GET", "/"], ["GET", "/assets/index.js"], ["GET", "/health"], ["GET", "/v1/ui/reviews"], ["GET", `/v1/ui/reviews/${id}`], ["GET", "/v1/ui/events"],
      ["GET", "/v1/agent/reviews"], ["POST", "/v1/local/attach"], ["POST", "/v1/local/shutdown"], ["POST", "/v1/local/devices"], ["GET", "/v1/ui/devices"],
      ["DELETE", `/v1/device/reviews/${id}`], ["POST", `/v1/device/reviews/${id}/source`], ["POST", `/v1/device/reviews/${id}/navigation`], ["GET", `/v1/device/reviews/${id}/navigation`],
      ["POST", `/v1/device/reviews/${id}/chat`], ["POST", `/v1/device/reviews/${id}/writer-approvals`], ["POST", `/v1/device/reviews/${id}/agent`], ["POST", "/v1/device/prefs"],
      ["POST", `/v1/device/reviews/${id}/source/commit`], ["POST", `/v1/device/reviews/${id}/history/revert`], ["OPTIONS", `/v1/device/reviews/${id}`], ["PUT", `/v1/device/reviews/${id}`],
    ] as const) {
      for (const token of [phone.token, ctx.server.uiToken]) {
        const answer = await send(ctx, path, { method, token, ...(method === "POST" && { body: {}, operation: operationId() }) });
        expect(refused(answer), `${method} ${path}`).toMatchObject({ status: 400, code: "usage", message: `no route ${method} ${path}` });
      }
    }
  });

  it("refuses an upgrade, a body over 1 MB and a body that is no JSON", async () => {
    const { ctx, phone, id } = await paired();
    expect(refused(await send(ctx, "/v1/device/about", { token: phone.token, headers: { upgrade: "websocket", connection: "Upgrade" } }).catch(() => ({ status: 401, result: { ok: false, error: { code: "unauthorized", message: "" } } }))).status).toBe(401);
    const large = await phone.post(`/v1/device/reviews/${id}/workspace`, null, { text: JSON.stringify({ kind: "note", item: "app-constants", value: "x".repeat(1024 * 1024), previous: "", previousNotes: [] }) });
    expect(refused(large)).toMatchObject({ status: 400, code: "usage", message: expect.stringContaining("over 1 MB") });
    expect(refused(await phone.post(`/v1/device/reviews/${id}/workspace`, null, { text: "{not json" }))).toMatchObject({ status: 400, code: "usage" });
  });

  it("refuses an address it can't read as the caller's mistake, and writes nothing to the log for it", async () => {
    const ctx = await deviceSetup();
    await showCode(ctx);
    const before = ctx.logged.length;
    const url = new URL(ctx.deviceUrl());
    for (const path of ["//", "http://[/", "/v1/device/reviews/%"]) {
      const status = await new Promise<number>((done, failed) => {
        const req = httpRequest({ host: url.hostname, port: url.port, path, method: "GET", setHost: false, headers: { host: DEVICE_HOST } }, (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        });
        req.on("error", failed);
        req.end();
      });
      expect([400, 401], path).toContain(status);
    }
    expect(ctx.logged.slice(before)).toEqual([]);
  });

  it("says nothing of what went wrong inside, and writes it to the log", async () => {
    const { ctx, phone, id } = await paired();
    vi.spyOn(ctx.server.service, "view").mockRejectedValueOnce(new Error("SQLITE_BUSY: /Users/someone/review.db is locked"));
    const answer = await phone.get(`/v1/device/reviews/${id}`);
    expect(refused(answer)).toEqual({ status: 500, code: "internal", message: "revdoc could not do this. Its log on the computer says why." });
    expect(ctx.logged.join("\n")).toContain("SQLITE_BUSY");
  });

  it("says nothing of a folder when git can't be read, and writes what git said to the log once", async () => {
    const { ctx, phone, id } = await paired(["read"]);
    const before = ctx.logged.length;
    renameSync(`${ctx.repo.root}/.git`, `${ctx.repo.root}/away`);
    const answers = [
      await phone.post(`/v1/device/reviews/${id}/history`, { path: "src/app.ts" }), await phone.post(`/v1/device/reviews/${id}/history`, { path: "src/app.ts" }),
      await phone.get(`/v1/device/reviews/${id}/diff?path=src%2Fapp.ts`),
    ];
    renameSync(`${ctx.repo.root}/away`, `${ctx.repo.root}/.git`);
    for (const answer of answers) expect(refused(answer)).toMatchObject({ code: "git_unavailable", message: "The computer couldn't read the repository. Its log says why." });
    const said = ctx.logged.slice(before);
    expect(said.filter((line) => line.startsWith("device listener: history was refused: git_unavailable: "))).toHaveLength(1);
    expect(said.join("\n")).toContain("device listener: diff was refused: git_unavailable: ");
  });
});

describe("what a device may do", () => {
  it("is what it was paired for: a phone paired to read decides nothing, and one paired to decide directs nothing", async () => {
    const ctx = await deviceSetup();
    const id = await seeded(ctx);
    await ctx.server.service.idle();
    const reader = await pairPhone(ctx, ["read"], "Reader");
    const reviewer = await pairPhone(ctx, ["read", "review"], "Reviewer");
    const note = { kind: "note", item: "app-constants", value: "hm", previous: "", previousNotes: [] };

    expect((await reader.get(`/v1/device/reviews/${id}`)).status).toBe(200);
    expect(refused(await reader.post(`/v1/device/reviews/${id}/workspace`, note))).toMatchObject({ status: 401, message: expect.stringContaining("read only") });
    expect(refused(await reader.post(`/v1/device/reviews/${id}/actions`, { kind: "approve", item: "app-constants", expected: "0".repeat(64) }))).toMatchObject({ status: 401 });
    expect(refused(await reader.post(`/v1/device/reviews/${id}/conversation`, { about: { kind: "review" }, text: "hello", access: "auto" }))).toMatchObject({ status: 401 });
    // A place to read from is the reader's own, and it may report it.
    expect((await reader.post(`/v1/device/reviews/${id}/positions`, { kind: "item", item: "app-constants", order: 1 })).status).toBe(200);

    expect((await reviewer.post(`/v1/device/reviews/${id}/workspace`, note)).result).toMatchObject({ ok: true });
    for (const [path, body] of [
      [`/v1/device/reviews/${id}/finish`, { token: "0".repeat(64) }],
      [`/v1/device/reviews/${id}/actions`, { kind: "send_round" }],
      [`/v1/device/reviews/${id}/actions`, { kind: "retry_round", round: 1 }],
      [`/v1/device/reviews/${id}/verify`, { kind: "run_tests", plan: "p", token: "t" }],
      [`/v1/device/reviews/${id}/verify`, { kind: "stop_tests", run: "r" }],
      [`/v1/device/reviews/${id}/session/${"a".repeat(64)}/control`, { action: "interrupt" }],
      [`/v1/device/reviews/${id}/conversation`, { about: { kind: "review" }, text: "do it", access: "change", now: true }],
    ] as const) {
      // Signed as a phone that may direct would sign it. It is the capability that is missing.
      expect(refused(await reviewer.direct(path, body)), path).toMatchObject({ status: 401, message: expect.stringContaining("not paired to direct") });
    }
    // Nothing that was refused left a record: the one write is the reviewer's note.
    expect(rows(ctx, "SELECT client, kind FROM client_operation")).toEqual([{ client: reviewer.device, kind: "note" }]);
  });

  it("never includes what is the desktop's alone, for a phone that may do everything", async () => {
    const { phone, id } = await paired();
    const alone = "A phone can't do this. It is done on the computer.";
    for (const action of [
      { kind: "set_refs", base: "main", tip: "feature" }, { kind: "rename", title: "Mine" }, { kind: "settle", settled: true }, { kind: "send_sync" }, { kind: "send_tighten" },
      { kind: "retry_start", thread: 1 }, { kind: "close_thread", thread: 1 }, { kind: "reopen_thread", thread: 1 }, { kind: "request_chain", chain: 1, text: "x" }, { kind: "ask_chain", chain: 1, text: "x" },
      { kind: "nonsense" }, {}, null, [],
    ]) {
      expect(refused(await phone.direct(`/v1/device/reviews/${id}/actions`, action)), JSON.stringify(action)).toMatchObject({ status: 401, message: alone });
    }
    for (const request of [
      { kind: "start_service", plan: "p", token: "t" }, { kind: "stop_service", run: "r" }, { kind: "restart_service", plan: "p", token: "t", run: "r" },
      { kind: "require_tests", plan: "p", required: false }, { kind: "check_route", run: "r", route: "/" },
    ]) {
      expect(refused(await phone.direct(`/v1/device/reviews/${id}/verify`, request)), request.kind).toMatchObject({ status: 401, message: alone });
    }
    expect(refused(await phone.post(`/v1/device/reviews/${id}/topics`, { kind: "rename", chain: 1, expected: "a", title: "b" }))).toMatchObject({ status: 401, message: alone });
    expect(refused(await phone.get(`/v1/device/reviews/${id}/diff?path=src%2Fapp.ts&thread=1`))).toMatchObject({ status: 400, code: "usage" });
    // The lists the phone app reads are the ones the listener goes by.
    expect([...DEVICE_ACTIONS.review, ...DEVICE_ACTIONS.direct].sort()).toEqual(["approve", "approve_chain", "check", "part", "retry_ask", "retry_round", "send_round", "treatment", "unapprove", "withdraw_chain"]);
    expect([...DEVICE_VERIFY.review, ...DEVICE_VERIFY.direct]).toEqual(["check", "run_tests", "stop_tests"]);
  });

  it("takes no write without an operation ID, and no decision, note or reminder that does not say what was read", async () => {
    const { ctx, phone, id } = await paired();
    const base = `/v1/device/reviews/${id}`;
    expect(refused(await phone.post(`${base}/workspace`, { kind: "read", item: "app-constants", value: true }, { operation: undefined }))).toMatchObject({ status: 400, code: "usage", message: expect.stringContaining("operation ID") });
    expect(refused(await phone.post(`${base}/workspace`, { kind: "read", item: "app-constants", value: true }, { operation: "short" }))).toMatchObject({ status: 400, code: "usage" });
    expect(refused(await phone.post(`${base}/positions`, { kind: "item", item: "app-constants", order: 1 }, { operation: undefined }))).toMatchObject({ status: 400, code: "usage" });

    expect(refused(await phone.post(`${base}/actions`, { kind: "approve", item: "app-constants" }))).toMatchObject({ status: 400, code: "usage", message: expect.stringContaining("expected") });
    expect(refused(await phone.post(`${base}/actions`, { kind: "unapprove", item: "app-constants" }))).toMatchObject({ status: 400, code: "usage" });
    expect(refused(await phone.post(`${base}/workspace`, { kind: "note", item: "app-constants", value: "x" }))).toMatchObject({ status: 400, code: "usage", message: expect.stringContaining("previous") });
    expect(refused(await phone.post(`${base}/workspace`, { kind: "note", item: "app-constants", value: "x", previous: "" }))).toMatchObject({ status: 400, code: "usage", message: expect.stringContaining("previousNotes") });
    expect(refused(await phone.post(`${base}/workspace`, { kind: "park", item: "app-constants", value: true }))).toMatchObject({ status: 400, code: "usage" });
    expect(refused(await phone.post(`${base}/workspace`, { kind: "file", path: "src/app.ts", fingerprint: "0".repeat(64), value: "all" }))).toMatchObject({ status: 400, code: "usage" });
    // A run of the tests says which run the user saw last, so a tap made again runs nothing more.
    expect(refused(await phone.direct(`${base}/verify`, { kind: "run_tests", plan: "p", token: "t" }))).toMatchObject({ status: 400, code: "usage", message: expect.stringContaining("previous") });
    // The window's own listener still takes a note without it, as it always has.
    expect((await ui(ctx, "POST", `/v1/ui/reviews/${id}/workspace`, { kind: "note", item: "app-constants", value: "x" })).status).toBe(200);
  });

  it("approves an item for the phone, records the decision as the phone's, and shows it on the desktop", async () => {
    const { ctx, phone, id } = await paired();
    const before = await phone.get<ReviewView>(`/v1/device/reviews/${id}`);
    const row = before.result.ok ? before.result.data.items.find((item) => item.id === "app-constants")! : null;
    const operation = operationId();
    const approved = await phone.post<ReviewView>(`/v1/device/reviews/${id}/actions`, { kind: "approve", item: "app-constants", expected: row!.decisionToken, confirmed: row!.reviewCheck?.token }, { operation });
    expect(approved.result).toMatchObject({ ok: true });
    expect((await view(ctx, id as never)).items.find((item) => item.id === "app-constants")!.approval).toMatchObject({ state: "approved" });
    const decisions = rows(ctx, "SELECT client, operation FROM review_decision WHERE client IS NOT NULL");
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions.every((decision) => decision.client === phone.device && decision.operation === operation)).toBe(true);
    expect(rows(ctx, "SELECT client, operation, state, kind FROM client_operation")).toContainEqual({ client: phone.device, operation, state: "done", kind: "approve" });

    // The same request again is answered from the record, and a token from before the approval is refused as stale.
    const again = await phone.post<ReviewView>(`/v1/device/reviews/${id}/actions`, { kind: "approve", item: "app-constants", expected: row!.decisionToken, confirmed: row!.reviewCheck?.token }, { operation });
    expect(again.result).toMatchObject({ ok: true });
    expect(rows(ctx, "SELECT count(*) AS n FROM review_decision WHERE scope = 'item'")[0]!.n).toBe(1);
    const stale = await phone.post(`/v1/device/reviews/${id}/actions`, { kind: "unapprove", item: "app-constants", expected: row!.decisionToken });
    expect(refused(stale)).toMatchObject({ status: 409, code: "stale" });
  });

  it("keeps the newest place to send a phone's notifications, though an older registration arrives again", async () => {
    const { ctx, phone } = await paired();
    const register = (token: string, operation: string | undefined) => phone.post("/v1/device/push-token", { token }, { operation });
    const stored = () => rows(ctx, "SELECT push_token FROM device").map((row) => row.push_token);
    expect(refused(await register("first-registration", undefined))).toMatchObject({ status: 400, code: "usage" });
    for (const name of ["first", "second", "first"]) expect((await register(`${name}-registration`, `register-${name}`)).result).toEqual({ ok: true, data: null });
    expect(stored()).toEqual(["second-registration"]);
    // The record of it holds no token.
    expect(JSON.stringify(rows(ctx, "SELECT * FROM client_operation"))).not.toContain("-registration");
  });

  it("answers the whole of a file that was only renamed, which has no line of a diff to show", async () => {
    const { phone, id } = await paired();
    const read = (query: string) => phone.get<FileDiff>(`/v1/device/reviews/${id}/diff?path=src%2Fnew-name.ts${query}`);
    const whole = await read("&context=file");
    expect(whole.result).toMatchObject({ ok: true, data: { text: null, metadata: ["Renamed from src/old-name.ts"], whole: expect.stringContaining("export function helper() {") } });
    const folded = await read("");
    expect(folded.result.ok && "whole" in folded.result.data).toBe(false);
  });

  it("answers the history of the review's own files only, as `diff` does", async () => {
    const ctx = await deviceSetup();
    const { repo } = ctx;
    // One commit changes a file of the review and adds another, which a later commit takes out again.
    repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    repo.write("private/notes.txt", "not part of this review\n");
    repo.commit("both");
    const commit = repo.sha("feature");
    git(repo.root, "rm", "-q", "private/notes.txt");
    repo.commit("take the notes out");
    const id = await seeded(ctx);
    await ctx.server.service.idle();
    const phone = await pairPhone(ctx, ["read"]);

    expect((await phone.get(`/v1/device/reviews/${id}/diff?path=private%2Fnotes.txt&context=file`)).status).toBe(404);
    const history = (query: object) => phone.post<ChangeHistory>(`/v1/device/reviews/${id}/history`, query);
    const whole = await history({ path: "src/app.ts", commit });
    expect(whole.result).toMatchObject({ ok: true, data: { files: [{ path: "src/app.ts" }], diff: { path: "src/app.ts", text: expect.stringContaining("b = 21") } } });
    const removed = await history({ path: "src/app.ts", commit, file: "private/notes.txt", full: true });
    expect(refused(removed)).toMatchObject({ code: "invalid_action", message: "The selected file isn’t part of this change." });
    expect(refused(await history({ path: "private/notes.txt" }))).toMatchObject({ code: "invalid_action" });
    for (const answer of [whole, removed, await history({ path: "src/app.ts" })]) expect(answer.text).not.toMatch(/notes\.txt|not part of this review/);
    // The window reads the whole commit, as it did.
    const window = await good(ui<ChangeHistory>(ctx, "POST", `/v1/ui/reviews/${id}/history`, { path: "src/app.ts", commit, file: "private/notes.txt" }));
    expect(window.diff?.text).toContain("not part of this review");
  });

  it("names the phone in 'Continue from', by the name it gave itself", async () => {
    const ctx = await deviceSetup();
    const id = await seeded(ctx);
    await ctx.server.service.idle();
    const phone = await pairPhone(ctx, undefined, "Sam’s iPhone");
    const mine = await phone.post<ReadingPosition[]>(`/v1/device/reviews/${id}/positions`, { kind: "item", item: "rename-helper", order: 7 });
    expect(mine.result).toMatchObject({ ok: true, data: [{ client: phone.device, name: "Sam’s iPhone", mine: true, order: 7 }] });
    const desktop = await good(ui<ReadingPosition[]>(ctx, "GET", `/v1/ui/reviews/${id}/positions`));
    expect(desktop).toMatchObject([{ client: phone.device, name: "Sam’s iPhone", mine: false, place: { kind: "item", item: "rename-helper" } }]);
    // A body that names a client is refused, as on the window's listener.
    expect(refused(await phone.post(`/v1/device/reviews/${id}/positions`, { kind: "item", item: "rename-helper", order: 8, client: "desktop" }))).toMatchObject({ status: 400 });
    // A phone says which of its moves this is. One without a number can't be told from a late one, and is refused.
    expect(refused(await phone.post(`/v1/device/reviews/${id}/positions`, { kind: "item", item: "app-constants" }))).toMatchObject({ status: 400, code: "usage", message: expect.stringContaining("order") });
    // One that arrives after a later move moves nothing back.
    await phone.post(`/v1/device/reviews/${id}/positions`, { kind: "item", item: "app-constants", order: 9 });
    const late = await phone.post<ReadingPosition[]>(`/v1/device/reviews/${id}/positions`, { kind: "item", item: "rename-helper", order: 8 });
    expect(late.result).toMatchObject({ ok: true, data: [{ place: { item: "app-constants" }, order: 9 }] });
  });
});

describe("a request that directs the writer", () => {
  const finish = (id: string) => `/v1/device/reviews/${id}/finish`;
  const body = { token: "0".repeat(64) };

  it("is refused without the phone's signature, and with one that is for anything but this request", async () => {
    const { ctx, phone, id } = await paired();
    const called = vi.spyOn(ctx.server.service, "finish");
    const unsigned = await phone.post(finish(id), body);
    expect(refused(unsigned)).toMatchObject({ status: 401, code: "unauthorized", message: expect.stringContaining("signed") });
    expect(refused(await phone.post(finish(id), body, { signature: "v1.now.sig" }))).toMatchObject({ status: 401 });

    const sign = (over: Partial<{ method: string; path: string; body: string; operation: string; time: number; host: string; device: string }> = {}) =>
      phone.phone.signature({ host: phone.host, device: phone.device, method: "POST", path: finish(id), body: JSON.stringify(body), operation: "op-aaaaaaaa", ...over });
    const sendWith = (signature: string, over = {}) => phone.post(finish(id), body, { operation: "op-aaaaaaaa", signature, ...over });
    // Each is a good signature over something else.
    expect(refused(await sendWith(sign({ body: JSON.stringify({ token: "1".repeat(64) }) })))).toMatchObject({ status: 401 });
    expect(refused(await sendWith(sign({ path: finish("r_other") })))).toMatchObject({ status: 401 });
    expect(refused(await sendWith(sign({ operation: "op-bbbbbbbb" })))).toMatchObject({ status: 401 });
    expect(refused(await sendWith(sign({ method: "GET" })))).toMatchObject({ status: 401 });
    expect(refused(await sendWith(sign({ time: Date.now() - SIGNATURE_WINDOW_MS - 5000 })))).toMatchObject({ status: 401, message: expect.stringContaining("too long ago") });
    expect(refused(await sendWith(sign({ time: Date.now() + SIGNATURE_WINDOW_MS + 5000 })))).toMatchObject({ status: 401 });
    expect(refused(await sendWith(sign({ host: `h_${"z".repeat(22)}` })))).toMatchObject({ status: 401 });
    // The body's bytes are what was signed: the same JSON with a space in it is another request.
    expect(refused(await sendWith(sign(), { text: JSON.stringify(body).replace(":", ": ") }))).toMatchObject({ status: 401 });
    // Another paired phone's signature is none for this phone's token.
    const other = await pairPhone(ctx, undefined, "Other");
    const theirs = other.phone.signature({ host: other.host, device: other.device, method: "POST", path: finish(id), body: JSON.stringify(body), operation: "op-aaaaaaaa" });
    expect(refused(await sendWith(theirs))).toMatchObject({ status: 401 });
    // A signed request with no operation ID is refused before the signature is looked at.
    expect(refused(await phone.post(finish(id), body, { operation: undefined, signature: sign() }))).toMatchObject({ status: 400, code: "usage" });
    expect(called).not.toHaveBeenCalled();
    expect(rows(ctx, "SELECT count(*) AS n FROM client_operation")[0]!.n).toBe(0);
  });

  it("runs once when it is signed, and a copy of it sent again runs nothing and is answered from the record", async () => {
    const { ctx, phone, id } = await paired();
    const called = vi.spyOn(ctx.server.service, "finish");
    const operation = operationId();
    const text = JSON.stringify(body);
    const signature = phone.phone.signature({ host: phone.host, device: phone.device, method: "POST", path: finish(id), body: text, operation });
    const first = await send(ctx, finish(id), { token: phone.token, text, operation, signature });
    // The review is not ready to finish, and that refusal is the handler's own: the request was let through.
    expect(first.status).not.toBe(401);
    expect(called).toHaveBeenCalledTimes(1);
    // Someone who recorded the request sends the very same bytes and headers again, and then once more with a new token.
    const replay = await send(ctx, finish(id), { token: phone.token, text, operation, signature });
    expect(replay.result).toEqual(first.result);
    const later = await send(ctx, finish(id), { token: await phone.signIn(), text, operation, signature });
    expect(later.result).toEqual(first.result);
    expect(called).toHaveBeenCalledTimes(1);
    expect(rows(ctx, "SELECT client, operation, state FROM client_operation")).toEqual([{ client: phone.device, operation, state: "done" }]);
  });

  it("allows a command only when the phone was given the whole of it, and can always deny one", async () => {
    const { ctx, phone, id } = await paired();
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/conversation`, { access: "read-only", about: { kind: "item", item: "app-constants" }, text: "What does b do?" }));
    await ctx.server.service.idle();
    const told: string[] = [];
    let partial = true;
    const activity = ctx.bridge.activity.bind(ctx.bridge);
    ctx.bridge.activity = async (thread) => {
      const read = await activity(thread);
      if (!read.ok || !read.data.session) return read;
      const request = { id: "owned", run: read.data.session.activeRun!, kind: "command" as const, at: "then", answerable: true, summary: "echo one…", reason: null, questions: [], ...(partial && { partial: true as const }) };
      return { ok: true, data: { ...read.data, session: { ...read.data.session, requests: [request] } } };
    };
    ctx.bridge.control = async (_thread, input) => {
      told.push(input.action);
      return { ok: true, data: { action: input.action as "approve_once", request: "owned", status: "recorded" } };
    };
    const endpoint = `/v1/device/reviews/${id}/session/${(await view(ctx, id as ReviewId)).sessions![0]!.key}`;
    const decide = async (action: "approve_once" | "deny") => {
      const shown = await phone.get<SessionActivity>(endpoint);
      if (!shown.result.ok) throw new Error(shown.result.error.message);
      return phone.direct(`${endpoint}/control`, { action, request: "owned", expected: shown.result.data.session!.requests[0]!.expected });
    };
    expect(refused(await decide("approve_once"))).toMatchObject({ code: "invalid_action", message: expect.stringContaining("hidden or cut short") });
    expect(told).toEqual([]);
    expect((await decide("deny")).result.ok).toBe(true);
    partial = false;
    await decide("approve_once");
    expect(told[0]).toBe("deny");
  });

  it("is always a write the host applies once, for every route and kind that needs a signature", () => {
    // If one of these were not recorded under its operation ID, a signed copy sent again inside the window would run twice.
    const directs: [keyof typeof device, unknown][] = [
      ["finish", body], ["control", { action: "interrupt" }], ["converse", { text: "x", access: "change", now: true, about: { kind: "review" } }],
      ...DEVICE_ACTIONS.direct.map((kind): [keyof typeof device, unknown] => ["act", { kind }]),
      ...DEVICE_VERIFY.direct.map((kind): [keyof typeof device, unknown] => ["verify", { kind }]),
    ];
    for (const [route, sent] of directs) {
      expect(capabilityFor(route, sent), `${route} ${JSON.stringify(sent)}`).toBe("direct");
      expect(isOperation(route, sent), `${route} ${JSON.stringify(sent)}`).toBe(true);
    }
    // And nothing else needs one: every other route is read or review.
    const others = (Object.keys(device) as (keyof typeof device)[]).filter((route) => !["finish", "control", "converse", "act", "verify"].includes(route));
    for (const route of others) expect(capabilityFor(route, route === "topics" ? { kind: "list" } : {}), route).not.toBe("direct");
  });
});

describe("a device's event stream", () => {
  it("tells of reviews and reading places, and of nothing that is the desktop's own", async () => {
    const { ctx, phone, id } = await paired();
    const stream = await deviceStream(ctx, phone.token);
    expect(stream.status).toBe(200);
    // The desktop marks an item read, saves a setting and moves.
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/workspace`, { kind: "read", item: "app-constants", value: true }));
    await good(ui(ctx, "POST", "/v1/ui/prefs", { settings: { fontSize: 15 } })).catch(() => null);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/positions`, { kind: "item", item: "app-constants" }));
    const heard = await stream.next(2);
    expect(heard.map((event) => event.event)).toEqual(["review", "position"]);
    expect(heard[0]).toMatchObject({ data: { review: id, only: "marks" }, id: expect.stringMatching(/^[\w-]+\.\d+$/) });
    // Nothing else came: no settings, and no news of phone access either.
    await command(ctx, { kind: "pair" });
    await new Promise((done) => setTimeout(done, 50));
    expect(stream.events().map((event) => event.event)).toEqual(["review", "position"]);
  });

  it("ends at once when its device is revoked, and the device gets nothing more", async () => {
    const { ctx, phone, id } = await paired();
    const kept = await pairPhone(ctx, undefined, "Kept");
    const stream = await deviceStream(ctx, phone.token);
    const keptStream = await deviceStream(ctx, kept.token);
    expect(ctx.server.devices.view().listening).toBe(true);

    await command(ctx, { kind: "revoke", device: phone.device });
    await until(() => stream.ended(), "the revoked device's stream to end");
    expect(keptStream.ended()).toBe(false);
    expect(refused(await phone.get(`/v1/device/reviews/${id}`))).toMatchObject({ status: 401, code: "unauthorized" });
    expect((await deviceStream(ctx, phone.token)).status).toBe(401);
    // Its key signs it in no more, though the signature is as good as it ever was.
    expect(refused(await signIn(ctx, phone.phone, phone.host, phone.device).catch((e: Error) => ({ status: 401, result: { ok: false, error: { code: "unauthorized", message: e.message } } })))).toMatchObject({ status: 401 });
    expect(refused(await send(ctx, "/v1/device/session/challenge", { body: { device: phone.device, random: phoneRandom() } }))).toMatchObject({ status: 401 });
    expect(rows(ctx, "SELECT revoked_at IS NOT NULL AS revoked, push_token FROM device WHERE id = ?".replace("?", `'${phone.device}'`))).toEqual([{ revoked: 1, push_token: null }]);

    // The other phone hears what happens next, and the revoked one's stream stays closed.
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/workspace`, { kind: "read", item: "app-constants", value: true }));
    expect((await keptStream.next(1)).map((event) => event.event)).toEqual(["review"]);
    expect(stream.events()).toEqual([]);
  });

  it("has its last request refused too, when that was still on its way in", async () => {
    const { ctx, phone, id } = await paired();
    // With another phone paired the listener stays open, so the connection is not simply cut.
    await pairPhone(ctx, undefined, "Kept");
    const text = JSON.stringify({ kind: "note", item: "app-constants", value: "Written after it was revoked", previous: "", previousNotes: [] });
    const url = new URL(ctx.deviceUrl());
    const accepted = vi.spyOn(ctx.server.service.devices, "authenticate");
    const answered = new Promise<{ status: number; text: string }>((done, failed) => {
      const req = httpRequest({
        host: url.hostname, port: url.port, path: `/v1/device/reviews/${id}/workspace`, method: "POST", setHost: false,
        headers: {
          host: DEVICE_HOST, "tailscale-user-login": LOGIN, authorization: `Bearer ${phone.token}`, [OPERATION_HEADER]: operationId(),
          "content-type": "application/json", "content-length": String(Buffer.byteLength(text)),
        },
      }, (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
        res.on("end", () => done({ status: res.statusCode ?? 0, text: body }));
      });
      req.on("error", failed);
      // The phone is known by its headers, and the rest of what it writes comes once it has been revoked.
      req.write(text.slice(0, 20));
      void (async () => {
        await until(() => accepted.mock.calls.length > 0, "the host to take the request's headers");
        await command(ctx, { kind: "revoke", device: phone.device });
        req.end(text.slice(20));
      })().catch(failed);
    });
    expect(await answered).toMatchObject({ status: 401 });
    expect(rows(ctx, `SELECT 1 FROM client_operation WHERE client = '${phone.device}'`)).toEqual([]);
    expect(JSON.stringify(await good(ui(ctx, "GET", `/v1/ui/reviews/${id}/workspace`)))).not.toContain("Written after it was revoked");
  });

  it("keeps four streams for a device, and the oldest ends when a fifth opens", async () => {
    const { ctx, phone } = await paired();
    const opened: Awaited<ReturnType<typeof deviceStream>>[] = [];
    for (let i = 0; i < 5; i += 1) opened.push(await deviceStream(ctx, phone.token));
    await until(() => opened[0]!.ended(), "the oldest stream to end");
    expect(opened.slice(1).map((stream) => stream.ended())).toEqual([false, false, false, false]);
  });
});

describe("the allowance", () => {
  it("holds back a caller that has not proved itself, by where it came from, and says when to come back", async () => {
    const ctx = await deviceSetup({ limits: { door: { burst: 3, perMinute: 1 }, device: { burst: 1000, perMinute: 1000 } } });
    const phone = await pairPhone(ctx);
    const from = (address: string) => send(ctx, "/v1/device/session/challenge", { body: { device: `d_${"q".repeat(22)}`, random: phoneRandom() }, headers: { "x-forwarded-for": address } });
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await from("100.64.0.9")).status);
    expect(statuses).toEqual([401, 401, 401, 503, 503]);
    const held = await from("100.64.0.9");
    expect(refused(held)).toMatchObject({ status: 503, code: "unavailable", message: expect.stringContaining("Too many requests") });
    expect(Number(held.headers["retry-after"])).toBeGreaterThan(0);
    // Another address has its own allowance, a bad token draws on it too, and the signed-in phone is not held back.
    expect((await from("100.64.0.10")).status).toBe(401);
    for (let i = 0; i < 3; i += 1) await send(ctx, "/v1/device/about", { token: "wrong", headers: { "x-forwarded-for": "100.64.0.11" } });
    expect((await send(ctx, "/v1/device/about", { token: "wrong", headers: { "x-forwarded-for": "100.64.0.11" } })).status).toBe(503);
    expect((await phone.get("/v1/device/about", { headers: { "x-forwarded-for": "100.64.0.9" } })).status).toBe(200);
  });

  it("holds back a signed-in device by itself", async () => {
    const ctx = await deviceSetup({ limits: { door: { burst: 100, perMinute: 100 }, device: { burst: 4, perMinute: 1 } } });
    const phone = await pairPhone(ctx);
    const other = await pairPhone(ctx, undefined, "Other");
    const statuses = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await phone.get("/v1/device/about")).status);
    expect(statuses).toEqual([200, 200, 200, 200, 503, 503]);
    expect((await other.get("/v1/device/about")).status).toBe(200);
  });
});

describe("pairing over the listener", () => {
  it("goes from the code on the computer to a signed-in phone, with nothing granted before the user allows it", async () => {
    const ctx = await deviceSetup();
    const link = await showCode(ctx);
    expect(link).toMatchObject({ url: `https://${DEVICE_HOST}` });
    const phone = testPhone("Sam’s iPhone");
    const reply = await send<PairReply>(ctx, "/v1/device/pair", { body: phone.pairRequest(link) });
    expect(reply.result.ok && phone.trusts(link, reply.result.data)).toBe(true);
    const { device, code } = (reply.result as { data: PairReply }).data;
    expect(ctx.server.devices.view().pairing!.candidate).toEqual({ name: "Sam’s iPhone", platform: "ios", login: LOGIN, code });

    const waiting = await signIn(ctx, phone, link.host, device);
    expect(waiting.result).toMatchObject({ ok: true, data: { state: "waiting" } });
    expect(JSON.stringify(waiting.result)).not.toContain("token");

    // The user answers with the code they were shown.
    await expect(command(ctx, { kind: "answer", allow: true, code: code === "000000" ? "000001" : "000000" })).rejects.toThrow("not the code");
    const after = await command(ctx, { kind: "answer", allow: true, code });
    expect(after).toMatchObject({ pairing: null, listening: true, devices: [{ id: device, name: "Sam’s iPhone", login: LOGIN, revokedAt: null }] });
    const ready = await signIn(ctx, phone, link.host, device);
    expect(ready.result).toMatchObject({ ok: true, data: { state: "ready", capabilities: ["read", "review", "direct"] } });
    expect(ctx.logged.join("\n")).toContain("pairing allowed");
    expect(ctx.logged.join("\n")).not.toContain(link.secret);
  });

  it("refuses a pairing request that arrives with no Tailscale login", async () => {
    const ctx = await deviceSetup();
    const link = await showCode(ctx);
    const answer = await send(ctx, "/v1/device/pair", { body: testPhone().pairRequest(link), login: null });
    expect(refused(answer)).toMatchObject({ status: 401, message: expect.stringContaining("Tailscale") });
    expect(ctx.server.devices.view().pairing!.candidate).toBeNull();
  });
});
