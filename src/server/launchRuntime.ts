/** All three entry points use the application-owned runtime. Fail before opening a
 * profile when a launcher still asks for a retired mode. */
export function reviewRuntime(env: NodeJS.ProcessEnv = process.env): "private" {
  if (env.REVIEW_RUNTIME && env.REVIEW_RUNTIME !== "private")
    throw new Error("Review Assistant uses its own runtime. Unset REVIEW_RUNTIME and try again.");
  return "private";
}

export { createPrivateRuntime as createRuntime } from "../core/bridge/private";
