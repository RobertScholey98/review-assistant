import type { Result, ReviewId } from "../types";

export type Assessor = "sonnet" | "opus";
export type AdvisoryAction =
  | { kind: "status" }
  | { kind: "preview"; model: Assessor }
  | { kind: "start"; model: Assessor; token: string }
  | { kind: "stop"; run: string }
  | { kind: "disagree"; run: string; slot: number; value: boolean };

export type AdvisoryPreview = {
  token: string;
  model: Assessor;
  tip: string;
  base: string;
  files: { path: string; patch?: string; source?: string; metadata?: readonly string[] }[];
  guide: { title: string; summary: string }[];
  limitations: string[];
};
export type AdvisoryEntry = {
  title: string;
  reason: string;
  files: { path: string; location: string }[];
  references?: string[];
  slot?: number;
};
export type AdvisoryReport = {
  warnings: AdvisoryEntry[];
  gaps: AdvisoryEntry[];
  claims: AdvisoryEntry[];
  unchecked: AdvisoryEntry[];
  links: AdvisoryEntry[];
  limitations: string[];
};
export type AdvisoryRun = {
  id: string;
  at: string;
  tip: string;
  model: Assessor;
  stage: "inventory" | "comparison" | "editor";
  state: "running" | "complete" | "partial" | "failed" | "stopped" | "interrupted" | "stale";
  starts: number;
  reason?: string;
  report?: AdvisoryReport;
  disagreed: number[];
};
export type AdvisoryView = { run?: AdvisoryRun; preview?: AdvisoryPreview };
export type AdvisoryService = {
  handle(id: ReviewId, action: AdvisoryAction): Promise<Result<AdvisoryView>>;
  close(): void;
};
