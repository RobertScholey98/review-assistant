import * as Effect from "effect/Effect";

import * as HostProcess from "@t3tools/shared/HostProcess";

/**
 * True when Review Assistant started this server. It assigns each piece of work to one agent on
 * one model and shows the person what that costs, so a session here must not start another agent
 * or model call by itself: no T3 tools, native subagents, unrelated MCP servers, prompt
 * suggestions or generated titles. Any other host keeps all of them.
 */
export const appManagedSessions = Effect.map(
  HostProcess.Environment,
  (environment) => environment.REVIEW_RUNTIME === "private",
);
