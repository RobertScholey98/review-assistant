import type { IncomingMessage, ServerResponse } from "node:http";
import type { DeviceRow } from "../core/devices/book";
import type { Devices } from "../core/devices/devices";
import { rateLimiter, type Limit } from "../core/devices/limits";
import { SIGNATURE_HEADER, type Capability } from "../core/devices/protocol";
import { capabilityFor, device, deviceDoor, deviceEvents, type DeviceAbout, type DeviceListing, type DeviceRoute } from "../core/http/device";
import { matcher, type Route } from "../core/http/route";
import type { Reviews } from "../core/reviews";
import type { Origin } from "../core/sync/client";
import { OPERATION_HEADER, readOperation } from "../core/sync/operations";
import { parseMove } from "../core/sync/place";
import { fail, ok, parseBlobHash, parseItemId, parseReviewId, type Failure, type FailureCode, type Result, type ReviewId } from "../core/types";
import {
  BodyError, STATUS, controlOf, conversation, decodeSegment, deviceTopics, finishBody, fixPreviewBody, historyBody, parseAction, parseBody, parseMark, parseVerification,
  pushTokenBody, readBytes, reassessBody, usage, type Bytes,
} from "./http";
import { eventStreams, type StreamKind } from "./eventStream";
import { runWrite, type DeviceWriteName } from "./operations";
import { whenGone } from "./whenGone";

/** A mark's file selection is the largest thing a phone sends: up to 50,000 numbers. Nothing a phone sends is an image or a file. */
const MAX_BODY_BYTES = 1024 * 1024;
/** Event streams one device holds at once. The oldest ends when another opens. */
const STREAMS_EACH = 4;

/**
 * How many requests are taken. A caller that has not proved who it is draws on the allowance of the tailnet address it
 * came from, so one peer can't flood pairing and signing in for the others, and a device that has signed in has its own.
 * A program on this machine can claim any address. It gains nothing by that: what these routes guard are secrets of
 * 256 bits, which no number of tries finds.
 */
export const DEVICE_LIMITS: { readonly door: Limit; readonly device: Limit } = {
  door: { burst: 30, perMinute: 30 },
  device: { burst: 240, perMinute: 600 },
};

/** The events a device hears. The rest are news for the desktop alone: its settings, its updates and its worktrees. */
const HEARD: ReadonlySet<StreamKind> = new Set(["review", "reviews", "position"]);

export type DeviceListenerOptions = {
  readonly service: Reviews;
  readonly devices: Devices;
  /**
   * The `Host` a request has to carry: this machine's tailnet name and the Serve port, exactly. Tailscale Serve passes
   * on whatever `Host` it was sent, so this listener's own check is the only one there is. Null refuses everything.
   */
  readonly host: () => string | null;
  readonly hostName: string;
  readonly version: string;
  /** Called each time an accepted request finishes or an event stream closes. */
  readonly onUse?: () => void;
  readonly log?: (line: string) => void;
  readonly limits?: typeof DEVICE_LIMITS;
  readonly now?: () => number;
};

type Input = {
  readonly device: DeviceRow;
  readonly origin?: Origin;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly body: unknown;
};
type Answer = Result<unknown> | Bytes;
type Handler = (input: Input) => Promise<Answer> | Answer;
/** One route of a signed-in device. `write` names the kind of write this is, for a body that writes: that of a UI route, or the phone's own. */
type Served = { readonly handle: Handler; readonly write?: (body: unknown) => DeviceWriteName | null };

const isBytes = (answer: Answer): answer is Bytes => "bytes" in answer;
const kindOf = (body: unknown): unknown => (typeof body === "object" && body !== null ? (body as { kind?: unknown }).kind : undefined);

/** One header's value, when it was sent once. Of some headers sent twice, `Host` among them, `headers` keeps the first and says nothing. */
const header = (req: IncomingMessage, name: string): string | undefined => {
  const values = req.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
};

/** A path of this computer inside a message: two folders or more from the root, or a Windows drive. */
const FOLDER = /(?:^|[\s"'`“‘(=:])\/[^\s/:"']+\/[^\s/:"']|\b[A-Za-z]:\\/;
/** Whether a refusal says what went wrong inside the host instead of what the caller can do. */
const fromInside = ({ code, message }: Failure): boolean => code === "internal" || code === "git_unavailable" || FOLDER.test(message);

const NEEDS: Record<Capability, string> = {
  read: "This phone may not read reviews.",
  review: "This phone was paired to read only. Decide on the computer, or pair it again with more allowed.",
  direct: "This phone was not paired to direct the writer. Do this on the computer, or pair it again with more allowed.",
};

/**
 * The listener for paired phones: its own route table, its own proof of who is calling, and nothing of the window's.
 * It answers no page, no agent route and no UI route, and a token of the other listener opens nothing here.
 *
 * Every request is checked in this order, and refused at the first that fails: the exact `Host`; no `Origin`, which only
 * a browser sends; the route; then for all but pairing and signing in, a live session token whose device is not revoked
 * and whose Tailscale login is the one it was paired under; the caller's allowance of requests; what the device may do;
 * and for a request that directs the writer, the phone's signature over that one request.
 */
export function createDeviceHandler(options: DeviceListenerOptions) {
  const { service, devices } = options;
  const limits = options.limits ?? DEVICE_LIMITS;
  const now = options.now ?? (() => Date.now());
  const door = rateLimiter(limits.door, now);
  const signedIn = rateLimiter(limits.device, now);
  const streams = eventStreams(service, () => options.onUse?.());
  /** How to end each device's open streams, oldest first. */
  const open = new Map<string, Set<() => void>>();
  let closing = false;
  let unfinished = 0;

  // A revoked device's streams end in the same tick as its tokens.
  const unsubscribe = devices.subscribe((change) => {
    if (change.kind !== "revoked") return;
    for (const end of [...(open.get(change.device) ?? [])]) end();
  });

  const withReview = (fn: (id: ReviewId, input: Input) => Promise<Answer> | Answer): Handler => (input) => {
    const decoded = decodeSegment(input.params.review ?? "");
    const id = decoded === null ? null : parseReviewId(decoded);
    return id === null ? fail("not_found", `"${input.params.review}" is not a review id (r_…)`) : fn(id, input);
  };

  const served: { readonly [K in DeviceRoute]: Served } = {
    about: {
      handle: ({ device: row }) => {
        const about: DeviceAbout = {
          host: { id: devices.hostId, name: options.hostName, platform: process.platform, version: options.version },
          device: { id: row.id, name: row.name, capabilities: row.capabilities },
        };
        return ok(about);
      },
    },
    pushToken: {
      write: () => "pushToken",
      handle: ({ device: row, body, origin }) => {
        const parsed = parseBody(pushTokenBody, body);
        if (!parsed.ok) return parsed;
        devices.setPushToken(row, parsed.data.token, origin);
        return ok(null);
      },
    },
    list: {
      handle: async () => {
        const list = await service.list();
        // The service leaves the folder out unless asked. Taking it off here too keeps that true whatever the service does later.
        return list.ok ? ok(list.data.map(({ checkoutPath: _folder, ...listing }): DeviceListing => listing)) : list;
      },
    },
    view: { handle: withReview((id) => service.view(id)) },
    item: {
      handle: withReview(async (id, { params }) => {
        const item = parseItemId(decodeSegment(params.item ?? "") ?? "");
        if (item === null) return usage(`"${params.item}" is not an item id`);
        const view = await service.item(id, item);
        // An item a reader opened is never reworded in this session, whichever screen they opened it on.
        if (view.ok) service.adaptSeen(id, item);
        return view;
      }),
    },
    diff: {
      handle: withReview(async (id, { query }) => {
        const path = query.get("path");
        if (path === null || path === "") return usage("path is required");
        // A writer's branch is not the review's comparison, and no decision is made on it.
        if (query.has("thread")) return usage("A phone reads the review's own comparison, not a writer's branch.");
        const diff = await service.diff(id, path, null, query.get("context") === "file");
        // The window is also answered any other file of the commit, as plain text. A phone gets the files of the review.
        return diff.ok && diff.data.plain !== undefined ? fail("not_found", `the review's diff doesn't change ${path}`) : diff;
      }),
    },
    history: {
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(historyBody, body);
        return parsed.ok ? service.history(id, parsed.data, "review") : parsed;
      }),
    },
    workspace: { handle: withReview((id) => service.workspace(id)) },
    topics: {
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(deviceTopics, body);
        return parsed.ok ? service.topics(id, parsed.data) : parsed;
      }),
    },
    session: { handle: withReview((id, { params }) => service.session(id, params.session ?? "")) },
    fixPreview: {
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(fixPreviewBody, body);
        return parsed.ok ? service.fixPreview(id, parsed.data.chain) : parsed;
      }),
    },
    blob: {
      handle: ({ params }) => {
        const hash = parseBlobHash(decodeSegment(params.hash ?? "") ?? "");
        const blob = hash === null ? null : service.readBlob(hash);
        return blob ?? fail("not_found", `there is no image ${params.hash}`);
      },
    },
    positions: { handle: withReview((id, { device: row }) => service.positions(id, row.id)) },
    savePosition: {
      write: () => "savePosition",
      handle: withReview((id, { device: row, body }) => {
        // A phone's write can arrive late or twice over a bad connection, so a phone always numbers its moves.
        const move = parseMove(body, true);
        return move.ok ? service.savePosition(id, row.id, move.data.place, move.data.order) : move;
      }),
    },
    mark: {
      write: () => "mark",
      handle: withReview(async (id, { body, origin }) => {
        const parsed = parseMark(body, true);
        return parsed.ok ? service.mark(id, parsed.data, origin) : parsed;
      }),
    },
    converse: {
      write: () => "converse",
      handle: withReview(async (id, { body, origin }) => {
        const parsed = parseBody(conversation, body);
        return parsed.ok ? service.converse(id, parsed.data, origin) : parsed;
      }),
    },
    reassess: {
      write: () => "reassess",
      handle: withReview(async (id, { body, origin }) => {
        const parsed = parseBody(reassessBody, body);
        return parsed.ok ? service.reassess(id, parsed.data.token, parsed.data.reopen, origin) : parsed;
      }),
    },
    act: {
      // A check reads git again and writes nothing.
      write: (body) => (kindOf(body) === "check" ? null : "act"),
      handle: withReview(async (id, { body, origin }) => {
        const action = parseAction(body, true);
        return action.ok ? service.act(id, action.data, origin) : action;
      }),
    },
    verify: {
      write: (body) => (kindOf(body) === "check" ? null : "verify"),
      handle: withReview(async (id, { body, origin }) => {
        const parsed = parseVerification(body, true);
        return parsed.ok ? service.verify(id, parsed.data.kind === "check" ? undefined : parsed.data, origin) : parsed;
      }),
    },
    control: {
      write: () => "control",
      handle: withReview(async (id, { params, body }) => {
        const control = controlOf(params.control ?? "", body);
        return control.ok ? service.control(id, control.data.key, control.data.action, "whole") : control;
      }),
    },
    finish: {
      write: () => "finish",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(finishBody, body);
        return parsed.ok ? service.finish(id, parsed.data.token) : parsed;
      }),
    },
  };

  const routes = (Object.keys(device) as DeviceRoute[]).map((name) => ({ name, route: device[name] as Route, path: matcher(device[name]), ...served[name] }));
  const doors = [
    { route: deviceDoor.pair as Route, path: matcher(deviceDoor.pair), handle: (body: unknown, login: string | undefined) => devices.pair(body, login) },
    { route: deviceDoor.challenge as Route, path: matcher(deviceDoor.challenge), handle: (body: unknown) => devices.challenge(body) },
    { route: deviceDoor.signIn as Route, path: matcher(deviceDoor.signIn), handle: (body: unknown, login: string | undefined) => devices.signIn(body, login) },
  ];

  const send = (res: ServerResponse, result: Result<unknown>, extra: Record<string, string> = {}) => {
    res.writeHead(result.ok ? 200 : STATUS[result.error.code], { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra });
    res.end(JSON.stringify(result));
  };
  const refuse = (res: ServerResponse, code: Exclude<FailureCode, "validation_failed" | "stale">, message: string, extra?: Record<string, string>) =>
    send(res, fail(code, message), extra);
  const refuseClosing = (res: ServerResponse) => refuse(res, "unavailable", "revdoc is closing.", { connection: "close" });
  const tooMany = (res: ServerResponse, retryAfter: number) =>
    refuse(res, "unavailable", `Too many requests. Try again in ${retryAfter} second${retryAfter === 1 ? "" : "s"}.`, { "retry-after": String(retryAfter) });

  const sendBytes = (res: ServerResponse, { bytes, mime }: Bytes) => {
    res.writeHead(200, {
      "content-type": mime,
      "content-length": bytes.length,
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
    });
    res.end(bytes);
  };

  let lastSaid = "";
  /** An answer as a phone may have it. What git or the host itself said can name folders, so it goes to the log instead. */
  const outward = (route: string, result: Result<unknown>): Result<unknown> => {
    if (result.ok || !fromInside(result.error)) return result;
    const { code, message } = result.error;
    const line = `device listener: ${route} was refused: ${code}: ${message}`;
    // A phone that reads again and again while git is away says the same each time.
    if (line !== lastSaid) options.log?.(line);
    lastSaid = line;
    return fail(code === "stale" || code === "validation_failed" ? "internal" : code, code === "git_unavailable"
      ? "The computer couldn't read the repository. Its log says why."
      : "revdoc could not do this. Its log on the computer says why.");
  };

  /** Counts an accepted request as in use until its handler has settled and its response has closed. */
  const track = (res: ServerResponse): (() => void) => {
    unfinished += 1;
    let left = 2;
    const part = () => {
      left -= 1;
      if (left > 0) return;
      unfinished -= 1;
      options.onUse?.();
    };
    whenGone(res, part);
    return part;
  };

  /** The body's bytes and what they read as. The bytes are what a signature covers. */
  async function bodyOf(req: IncomingMessage): Promise<{ readonly raw: Buffer; readonly value: unknown } | BodyError> {
    const raw = await readBytes(req, MAX_BODY_BYTES);
    if (raw instanceof BodyError) return raw;
    const text = raw.toString("utf8");
    if (text.trim() === "") return { raw, value: undefined };
    try {
      return { raw, value: JSON.parse(text) };
    } catch {
      return new BodyError("the request body is not JSON");
    }
  }

  /** Whose allowance an unproven request draws on: the tailnet address Serve says it came from. */
  const stranger = (req: IncomingMessage): string => (header(req, "x-forwarded-for") ?? "").slice(0, 64) || "local";

  /** Whose session token a request carries, if that is good now. */
  function bearer(req: IncomingMessage) {
    const authorization = header(req, "authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    return devices.authenticate(token, header(req, "tailscale-user-login"));
  }

  /** Who is calling, by the session token, or the refusal. A refused token draws on the allowance of where it came from. */
  function caller(req: IncomingMessage, res: ServerResponse): { readonly device: DeviceRow; readonly expires: number } | null {
    const known = bearer(req);
    if (known.ok) {
      const taken = signedIn.take(known.data.device.id);
      if (taken.ok) return known.data;
      tooMany(res, taken.retryAfter);
      return null;
    }
    const taken = door.take(stranger(req));
    if (taken.ok) send(res, known);
    else tooMany(res, taken.retryAfter);
    return null;
  }

  function stream(req: IncomingMessage, res: ServerResponse, who: { readonly device: DeviceRow; readonly expires: number }): void {
    const id = who.device.id;
    const mine = open.get(id) ?? new Set<() => void>();
    open.set(id, mine);
    for (const oldest of [...mine].slice(0, Math.max(0, mine.size - STREAMS_EACH + 1))) oldest();
    const close = streams.open(req, res, (kind) => HEARD.has(kind));
    // It leaves the device's count as it is ended, not when its socket has closed, which comes a turn later.
    const end = () => {
      clearTimeout(timer);
      mine.delete(end);
      if (mine.size === 0 && open.get(id) === mine) open.delete(id);
      close();
    };
    // A stream lives no longer than the token that opened it. The phone comes back with a new token and the last ID it
    // heard, and is sent what it missed.
    const timer = setTimeout(end, Math.max(0, who.expires - now()));
    timer.unref();
    mine.add(end);
    whenGone(res, end);
  }

  async function listener(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let settled: (() => void) | undefined;
    try {
      if (closing) return refuseClosing(res);
      if (req.headers.upgrade !== undefined) return refuse(res, "unauthorized", "upgrades are refused");
      const expected = options.host();
      if (expected === null || header(req, "host") !== expected) return refuse(res, "unauthorized", "unexpected Host header");
      // Only a browser sends an Origin, and no page has any business here.
      if (req.headers.origin !== undefined) return refuse(res, "unauthorized", "requests from a web page are refused");
      const target = req.url ?? "/";
      const url = URL.parse(target, `http://${expected}`);
      if (url === null) return refuse(res, "usage", "this address can't be read");
      const login = header(req, "tailscale-user-login");

      for (const entry of doors) {
        if (entry.route.method !== req.method || entry.path.exec(url.pathname) === null) continue;
        const taken = door.take(stranger(req));
        if (!taken.ok) return tooMany(res, taken.retryAfter);
        settled = track(res);
        const body = await bodyOf(req);
        if (closing) return refuseClosing(res);
        if (body instanceof BodyError) return send(res, usage(body.message));
        return send(res, entry.handle(body.value, login));
      }

      if (req.method === deviceEvents.method && url.pathname === deviceEvents.template) {
        const who = caller(req, res);
        if (who === null) return;
        if (!who.device.capabilities.includes("read")) return refuse(res, "unauthorized", NEEDS.read);
        return stream(req, res, who);
      }

      for (const { name, route, path, handle, write } of routes) {
        if (route.method !== req.method) continue;
        const match = path.exec(url.pathname);
        if (match === null) continue;
        const who = caller(req, res);
        if (who === null) return;
        settled = track(res);
        const read = route.method === "POST" ? await bodyOf(req) : { raw: Buffer.alloc(0), value: undefined };
        if (closing) return refuseClosing(res);
        if (read instanceof BodyError) return send(res, usage(read.message));
        // A body can take its time to arrive, and its phone can be revoked meanwhile. From here to where the request is
        // carried out nothing is waited for.
        const still = bearer(req);
        if (!still.ok) return send(res, still);
        const body = read.value;
        const needs = capabilityFor(name, body);
        if (needs === null) return refuse(res, "unauthorized", "A phone can't do this. It is done on the computer.");
        if (!who.device.capabilities.includes(needs)) return refuse(res, "unauthorized", NEEDS[needs]);
        const writes = write?.(body) ?? null;
        if (needs === "direct") {
          // The signature covers the operation ID, and the host applies a write with that ID once. So a signed request
          // that someone kept and sends again changes nothing.
          const operation = readOperation(req.headers[OPERATION_HEADER], true);
          if (!operation.ok) return send(res, operation);
          if (writes === null) throw new Error(`The device route ${name} directs the writer and is not run as a write.`);
          const signed = devices.signed(who.device, req.headers[SIGNATURE_HEADER], { method: route.method, path: target, body: read.raw, operation: operation.data! });
          if (!signed.ok) return send(res, signed);
        }
        const input: Input = { device: who.device, params: match.groups ?? {}, query: url.searchParams, body };
        const result = writes === null
          ? await handle(input)
          : await runWrite({ service, name: writes, client: who.device.id, header: req.headers[OPERATION_HEADER], required: true, method: route.method, path: url.pathname, input, handle: async (given) => handle(given) });
        if (isBytes(result)) return sendBytes(res, result);
        return send(res, outward(name, result));
      }
      // The same answer whether a path is another listener's or nobody's, so this one says nothing of what else exists.
      refuse(res, "usage", `no route ${req.method} ${url.pathname}`);
    } catch (e) {
      if (closing) return refuseClosing(res);
      options.log?.(`device listener: ${req.method} failed: ${e instanceof Error ? e.message : String(e)}`);
      // What went wrong inside is for the log. A phone is told only that it did.
      refuse(res, "internal", "revdoc could not do this. Its log on the computer says why.");
    } finally {
      settled?.();
    }
  }

  return {
    listener: (req: IncomingMessage, res: ServerResponse) => void listener(req, res),
    /** Ends every stream and refuses everything from now on. */
    close: () => {
      closing = true;
      unsubscribe();
      streams.close();
    },
    /** True while an accepted request is unfinished or an event stream is open. */
    busy: () => unfinished > 0 || streams.size > 0,
    /** How many event streams are open. */
    get streams(): number {
      return streams.size;
    },
  };
}
