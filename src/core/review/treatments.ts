export type Treatment = {
  at: string;
  path: string;
  reason: string;
  kind: "direct" | "support" | "accepted" | "limited";
  blocks: number[];
  metadata: string[];
};
export type Gap = {
  key: string;
  expected: string;
  blocks: number[];
  metadata: string[];
  reason: string;
  category: "support" | "unexplained" | "unsupported" | "scope";
  parts: string[];
  treatment?: Treatment;
};
export type TreatmentAction = {
  kind: "treatment";
  operation: string;
  expected: string;
  path: string;
  decision: Treatment["kind"] | "undo";
  reason: string;
};
