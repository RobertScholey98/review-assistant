/** Links into the running application. Nothing here touches the machine, so the renderer may use it too. */
import type { RouteLink } from "./types";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** `:id`, `[id]`, `[...slug]`, `[[...slug]]`, `{id}` and `<id>`, each as one whole segment of a path. */
const PARAMETER = /^(?::(\w+)[?*+]?|\[{1,2}(?:\.{3})?(\w+)\]{1,2}|\{(\w+)\}|<(?:\w+:)?(\w+)>)$/;
const refused = (reason: string): RouteLink => ({ kind: "refused", reason });

/**
 * A route an item names, as a page of the running application. The answer is always on `origin`: a route that names
 * another site, or could be read as one, is refused. Parameters come from `params`, each kept to one segment.
 */
export function resolveRoute(origin: string, route: string, params: Readonly<Record<string, string>> = {}): RouteLink {
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    return refused("The application has no address.");
  }
  if (base.protocol !== "http:" || !LOOPBACK.has(base.hostname) || base.port === "" || base.origin !== origin) return refused("The application isn't on this machine.");
  // Browsers read a backslash as a slash and drop tabs and newlines, so each could turn a path into another host.
  if (!route.startsWith("/") || route.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(route)) return refused("A route is a path that starts with one slash.");

  const cut = route.search(/[?#]/);
  const path = cut < 0 ? route : route.slice(0, cut);
  const missing: string[] = [];
  const segments = path.split("/").map((segment) => {
    const found = PARAMETER.exec(segment);
    const name = found?.slice(1).find((n) => n !== undefined);
    if (name === undefined) return segment;
    const value = Object.hasOwn(params, name) ? (params[name] ?? "") : "";
    // An empty or dotted value would move the link to another route.
    if (value === "" || value === "." || value === "..") missing.push(name);
    try {
      return encodeURIComponent(value);
    } catch {
      // Half of a surrogate pair has no address.
      missing.push(name);
      return segment;
    }
  });
  if (missing.length > 0) return { kind: "needs", params: [...new Set(missing)] };

  const url = new URL(segments.join("/") + (cut < 0 ? "" : route.slice(cut)), base);
  return url.origin === base.origin ? { kind: "ok", url: url.href } : refused("The route leaves the application.");
}
