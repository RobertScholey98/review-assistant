import type { LearnN } from "../learning/types";
import type { BlobHash, ItemId, ReviewId, ThreadN } from "../types";

/**
 * `local` routes carry a local signature and no bearer token; see local.ts. `device` routes belong to the listener for
 * paired phones, which serves no other kind; see device.ts.
 */
export type Auth = "agent" | "ui" | "local" | "none" | "device";
export type Method = "GET" | "POST" | "DELETE";
export type Format = "json" | "upload" | "bytes" | "events";

type Segments = {
  review: ReviewId;
  item: ItemId;
  hash: BlobHash;
  uploadHash: BlobHash;
  chatFile: string;
  learn: LearnN;
  thread: ThreadN;
  session: string;
  control: string | ThreadN;
  setup: string;
};

// The matcher deliberately leaves review, item and download validation to the handler.
// This preserves the distinction between an unknown route and a malformed identifier.
const patterns: Record<keyof Segments, string> = {
  review: "[^/]+",
  item: "[^/]+",
  hash: "[^/]+",
  uploadHash: "[0-9a-f]{64}",
  chatFile: "[a-f0-9-]{36}",
  learn: "[1-9][0-9]{0,8}",
  thread: "[0-9]+",
  session: "[a-f0-9]{64}",
  control: "[a-f0-9]{64}|[0-9]{1,10}",
  setup: "[0-9a-f]{32}",
};

export type SegmentName = keyof Segments;

type Names<Path extends string> =
  Path extends `${string}:${infer Key}/${infer Rest}` ? [Key, ...Names<Rest>] :
  Path extends `${string}:${infer Key}` ? [Key] : [];

type Values<Keys extends string[]> = { [I in keyof Keys]: Segments[Keys[I] & SegmentName] };
type Params<Path extends string> = Values<Names<Path>>;

// Captures are still encoded strings until the server validates them.
export type Captures<Path extends string> = Readonly<Record<Names<Path>[number], string>>;

export type Route = {
  readonly auth: Auth;
  readonly method: Method;
  readonly template: string;
  readonly format: Format;
};

export type RequestFor<A extends Auth, T, F extends Format = "json"> = {
  readonly auth: A;
  readonly method: Method;
  readonly path: string;
  readonly body?: unknown;
  readonly format: F;
  /** Carries the success type for clients and handler registration. */
  readonly response?: T;
};

export function matcher({ template }: Route): RegExp {
  const parts = template.split("/").map(part => {
    if (!part.startsWith(":")) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const key = part.slice(1);
    if (!Object.hasOwn(patterns, key)) throw new Error(`Unknown route parameter ${key}`);
    return `(?<${key}>${patterns[key as keyof Segments]})`;
  });
  return new RegExp(`^${parts.join("/")}$`);
}

type Query = Record<string, string | number | readonly string[] | undefined>;

function search(fields: Query): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const entry of value) query.append(key, entry);
    else query.append(key, String(value));
  }
  return query.size ? "?" + query.toString() : "";
}

/** A route is both the server's descriptor and the client's request builder. */
export function routesFor<A extends Auth>(auth: A) {
  const prefix = auth === "none" ? "" : "/v1/" + auth;
  function define<T, Input, F extends Format>(method: Method, format: F, takesInput = false) {
    return <Path extends string>(path: Path) => {
      const template = `${prefix}${path}` as const;
      const parts = template.split("/");
      function build(...args: [...Params<Path>, ...([Input] extends [void] ? [] : [Input])]): RequestFor<A, T, F> {
        let index = 0;
        const url = parts.map(part => part.startsWith(":") ? encodeURIComponent(String(args[index++])) : part).join("/");
        const input = takesInput ? args[index] : undefined;
        const query = method === "GET" && input !== undefined ? search(input as Query) : "";
        return { auth, method, format, path: url + query, body: method === "POST" ? input : undefined };
      }
      return Object.assign(build, { auth, method, template, format });
    };
  }
  return {
    get: <T>() => define<T, void, "json">("GET", "json"),
    query: <T, Q extends Query>() => define<T, Q, "json">("GET", "json", true),
    post: <T, B>() => define<T, B, "json">("POST", "json", true),
    emptyPost: <T>() => define<T, void, "json">("POST", "json"),
    remove: <T>() => define<T, void, "json">("DELETE", "json"),
    bytes: define<never, void, "bytes">("GET", "bytes"),
    upload: <T>() => define<T, void, "upload">("POST", "upload"),
    events: define<never, void, "events">("GET", "events"),
  };
}
