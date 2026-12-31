import type { ReplyOutcome } from "../coordination/types";
import type { HandoffResult } from "../handoff";
import type {
  AgentContext, BlobHash, ChainN, CommitInput, CommitResult, ImportInput, ImportResult, ItemId,
  NewReviewResult, PullResult, ReplyResult, ReviewListing, ThreadId, RemoveInput, RemoveResult,
} from "../types";
import { routesFor } from "./route";

type Comparison = { path: string; title: string; base: string; tip: string };
type Caller = { thread: ThreadId | null };
type Reply = Caller & { chain: ChainN; text: string; assignment?: number; outcome?: ReplyOutcome; report?:string };

const { query, post, bytes, upload } = routesFor("agent");
export const agent = {
  newReview: post<NewReviewResult, Comparison & Caller>()("/reviews"),
  handoff: post<HandoffResult, Comparison & { context: string }>()("/handoff"),
  list: query<ReviewListing[], { path?: string }>()("/reviews"),
  context: query<AgentContext, { thread?: ThreadId; item?: string }>()("/reviews/:review/context"),
  pull: query<PullResult, { item: readonly string[] }>()("/reviews/:review/pull"),
  validate: post<CommitResult, CommitInput>()("/reviews/:review/validate"),
  commit: post<CommitResult, CommitInput>()("/reviews/:review/commit"),
  remove: post<RemoveResult, RemoveInput>()("/reviews/:review/remove"),
  reply: post<ReplyResult, Reply>()("/reviews/:review/reply"),
  missing: post<{ missing: readonly BlobHash[] }, { hashes: BlobHash[] }>()("/blobs/missing"),
  upload: upload<{ hash: BlobHash }>()("/blobs/:uploadHash"),
  download: bytes("/blobs/:hash"),
  importReview: post<ImportResult, ImportInput>()("/import"),
};

/** `build` and `clients`, the number of open UI event streams, are absent from a server older than the host split. */
export const health = routesFor("none").get<{ pid: number; version: string; build?: string; clients?: number }>()("/health");
