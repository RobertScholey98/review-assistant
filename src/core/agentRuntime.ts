import type { ModelCatalog } from "./bridge/models";
import type { ControlAck, RunAnswer, SessionControl } from "./bridge/session";
import type { AgentChoice, Result, SendResult, SessionActivity, StartInput, StartResult, StatusResult, ThreadId } from "./types";

/** Provider operations used by the app. Review ownership, checkout leases and retries belong to ReviewSessions. */
export interface AgentRuntime {
  /** Passive catalog reads never launch a provider. */
  models(options?: { readonly start?: boolean }): Promise<ModelCatalog>;
  defaultAgent(): AgentChoice;
  providerChoice(provider: AgentChoice["provider"], model?: string, effort?: string): AgentChoice;

  /** Private runtime attestation, separate from identifiers reported by a caller. */
  writerGrant?(token: string): { thread: ThreadId; run: string } | null;
  /** The threads the runtime has given a writer's credential, which it does as each writer's turn begins. One may have stopped since. */
  writerThreads?(): readonly ThreadId[];
  start(input: StartInput): Promise<StartResult>;
  send(thread: ThreadId, message: string): Promise<SendResult>;
  status(thread: ThreadId): Promise<StatusResult>;
  activity(thread: ThreadId): Promise<Result<SessionActivity>>;
  /** Read only the requested run or its continuation. Null means its answer is still pending. */
  answer(thread: ThreadId, run: string): Promise<Result<RunAnswer | null>>;
  control(thread: ThreadId, input: SessionControl): Promise<Result<ControlAck>>;
}
