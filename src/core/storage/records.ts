import type { DatabaseSync } from "node:sqlite";
import type { Stored as StoredControl } from "../bridge/controls";
import type { StoredRecord } from "../bridge/record";
import type { Saved as SavedSession } from "../bridge/registry";
import type { AcceptedFix } from "../decisions/fixes";
import type { LocalEdit } from "../history/inspection";
import type { ChatFile } from "../learning/chat";
import type { Row as LearnRow } from "../learning/learn";
import type { Asked } from "../learning/questions";
import type { LearnRevision, Origin } from "../learning/types";
import type { Plan, ReviewGuide } from "../planning/types";
import type { ShareAttempt } from "../review/completion";
import type { SavedDecision } from "../review/readiness";
import type { AgentChoice, ItemId, PlanningState, ReviewId, ThreadId } from "../types";

// These names are persisted. Older plans have no checkout and older questions predate clarification tracking.
type Settings = {
  decisionVersion: number;
  documentVersion: number;
  publicationKey: string;
  authorityEpoch: number;
  inheritedWrite:boolean;
  agent: AgentChoice;
  agentVersion: string;
  generationComparison: string;
  ownership: "mine" | "peer";
  plan: Pick<Plan, "token" | "source" | "base" | "tip" | "mergeBase"> & { checkout?: string; instructionsHash?: string };
  guide: ReviewGuide;
  prComparison: string;
  share: ShareAttempt;
  completed: SavedDecision;
};

type Collections = {
  advisory: import("../assessment/advisory").AdvisoryRecord;
  observationStudy: import("../assessment/study").StudyRecord;
  observationInput: { digest: string; characters: number; correction?: string };
  observation: import("../assessment/observation").ObservationRecord;
  archivedMarks:import("../types").WorkspaceMark[];
  direct:import("../review/treatments").Treatment;
  resolvedEvidence:import("../review/reconcile").Resolution;
  proposed:LocalEdit;
  disposition: string;
  withdrawal: { at: string };
  chainVersion: number;
  threadEpoch: number;
  revoked: boolean;
  sessions: SavedSession;
  session_records: StoredRecord;
  session_controls: StoredControl[];
  writer_approvals: { run: string; version: string; enabled: boolean; paused?: boolean };
  learn: LearnRow;
  "learn-revision": LearnRevision;
  "chat-file": { item: ItemId | null; file: ChatFile };
  "chat-bytes": string;
  /** The ID of a draft file that was removed, so an attach of it that arrives late attaches nothing. */
  "chat-removed": true;
  question: Omit<Asked, "explained" | "dismissed"> & Partial<Pick<Asked, "explained" | "dismissed">>;
  origin: Origin;
  fix: AcceptedFix;
  edits: LocalEdit;
  impact: { at?: string; reopen: boolean };
  advice: { thread: ThreadId; model: string };
};

type Records = { settings: Settings; orchestration: { batch: PlanningState } } & {
  [N in keyof Collections]: Record<string, Collections[N]>;
};

/** Application-owned JSON on the store's connection. Never exposed as a generic HTTP or agent API. */
export class ReviewRecords {
  readonly #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get<N extends keyof Records, K extends keyof Records[N] & string>(id: ReviewId, namespace: N, name: K): Records[N][K] | null {
    const row = this.#db.prepare("SELECT value_json FROM review_private WHERE review_id = ? AND namespace = ? AND name = ?").get(id, namespace, name);
    return row ? JSON.parse(String(row.value_json)) as Records[N][K] : null;
  }

  all<N extends keyof Collections>(id: ReviewId, namespace: N): Map<string, Collections[N]> {
    const rows = this.#db.prepare("SELECT name, value_json FROM review_private WHERE review_id = ? AND namespace = ?").all(id, namespace);
    return new Map(rows.map(row => [String(row.name), JSON.parse(String(row.value_json)) as Collections[N]]));
  }

  set<N extends keyof Records, K extends keyof Records[N] & string>(
    id: ReviewId, namespace: N, name: K, value: NoInfer<Records[N][K]> | null,
  ): void {
    if (value === null) {
      this.#db.prepare("DELETE FROM review_private WHERE review_id = ? AND namespace = ? AND name = ?").run(id, namespace, name);
      return;
    }
    this.#db.prepare(`INSERT INTO review_private(review_id, namespace, name, value_json) VALUES (?, ?, ?, ?)
      ON CONFLICT(review_id, namespace, name) DO UPDATE SET value_json = excluded.value_json`).run(id, namespace, name, JSON.stringify(value));
  }
}
