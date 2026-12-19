import type { LearnN } from "../learning/types";
import type { BlobHash, ItemId, ReviewId, ThreadN } from "../types";

export type Auth = "agent" | "ui" | "none";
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

export type Captures = Partial<Record<keyof Segments, string>>;

type Params<Path extends string> =
  Path extends `${string}:${infer Key}/${infer Rest}` ? [Segments[Key & keyof Segments], ...Params<Rest>] :
  Path extends `${string}:${infer Key}` ? [Segments[Key & keyof Segments]] : [];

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
  function define<T, Input, F extends Format>(method: Method, format: F) {
    return <Path extends string>(path: Path) => {
      const template = prefix + path;
      const parts = template.split("/");
      function build(...args: [...Params<Path>, ...([Input] extends [void] ? [] : [Input])]): RequestFor<A, T, F> {
        let index = 0;
        const url = parts.map(part => part.startsWith(":") ? encodeURIComponent(String(args[index++])) : part).join("/");
        const input = args[index];
        const query = method === "GET" && input !== undefined ? search(input as Query) : "";
        return { auth, method, format, path: url + query, body: method === "POST" ? input : undefined };
      }
      return Object.assign(build, { auth, method, template, format });
    };
  }
  return {
    get: <T, Q extends Query | void = void>() => define<T, Q, "json">("GET", "json"),
    post: <T, B = void>() => define<T, B, "json">("POST", "json"),
    remove: <T>() => define<T, void, "json">("DELETE", "json"),
    bytes: define<never, void, "bytes">("GET", "bytes"),
    upload: <T>() => define<T, void, "upload">("POST", "upload"),
    events: define<never, void, "events">("GET", "events"),
  };
}
