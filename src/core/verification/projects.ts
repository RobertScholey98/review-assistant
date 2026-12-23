import { z } from "zod";
import type { ProjectId } from "../types";
import { resolveRoute } from "./routes";

/** A path lets the runner choose the port. A localhost URL names the port the
 * project usually uses. When that port is busy the runner follows the command to the port it gets. */
export function previewTarget(value: string) {
  const local = value.startsWith("/");
  if (!local && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?:[/?#]|$)/i.test(value)) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  const url = local ? null : URL.parse(value);
  if (!local && (!url || !url.port || !Number(url.port))) return null;
  const path = url ? url.pathname + url.search + url.hash : value;
  const route = resolveRoute("http://127.0.0.1:3000", path);
  if (route.kind !== "ok") return null;
  const page = new URL(route.url);
  return { port: url ? Number(url.port) : null, path: page.pathname + page.search + page.hash };
}

const command = z.string().trim().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/);
export const projectEnvironment = z.strictObject({
  setup: command.optional(),
  command,
  previewUrl: z.string().trim().max(2048).refine(s => previewTarget(s) !== null,
    "Use a path like /orders or a local address like http://localhost:5173/orders."),
});
export type ProjectEnvironment = z.infer<typeof projectEnvironment>;
export type Project = { id: ProjectId; name: string; path: string; writerAccess?: "ask" | "auto" | "write"; environment: ProjectEnvironment | null };
export const saveProject = z.strictObject({
  path: z.string().trim().min(1).max(4096),
  id: z.string().optional(),
  environment: projectEnvironment.nullable(),
  writerAccess: z.enum(["ask", "auto", "write"]).optional(),
});
export type ProjectInput = z.infer<typeof saveProject>;
