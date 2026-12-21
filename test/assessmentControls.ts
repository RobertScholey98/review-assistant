import type { Accounts, Comparison, Inventory } from "../src/core/assessment/contract";
import type { Snapshot } from "../src/core/assessment/evidence";
import { changes, sources } from "../src/core/assessment/evidence";
import { diffRows } from "../src/core/changes";

// Scripted reader for these CSS fixtures. It only sees the actual first prompt.
// The expected labels and comparison responses are deliberately separate.
export function readControls(data: Snapshot): Inventory {
  const effects: Inventory["effects"] = [];
  const keys = (pattern: RegExp) => data.requests.filter((r) => pattern.test(r.quote)).map((r) => r.key);
  for (const file of data.files) {
    const rows = diffRows(file.patch ?? "");
    for (const block of file.blocks) {
      const span = block.after;
      const lines = rows
        .filter((r) => span && r.new && r.new >= span.first && r.new <= span.last)
        .map((r) => r.text)
        .join("\n");
      const add = (
        id: string,
        reason: string,
        requests: string[],
        kind: Inventory["effects"][number]["kind"] = "behaviour",
        extra: string[] = [],
      ) => effects.push({ id, reason, requests, kind, evidence: [block.id, ...extra] });
      if (lines.includes("padding: 1px")) add("padding", "The input has extra padding.", []);
      if (lines.includes("solid #aaa") || lines.includes("solid #555")) add("border", "The border is lighter.", keys(/border/));
      if (lines.includes("8px")) add("radius", "The input corners are rounder.", keys(/corners/));
      if (lines.includes("background: #333")) add("background", "The background is darker.", keys(/background/));
      const consumer = data.files.find((f) => f.path === "buttons.css")?.source;
      if (lines.includes("--corner: 8px") && consumer?.text.includes("var(--corner)"))
        add("buttons", "The Button consumes the changed token.", [], "impact", [consumer.id]);
      if (file.path.endsWith(".test.ts")) add("test", "The fixture checks the same colour.", [], "support");
    }
  }
  return {
    effects,
    unchecked: [],
    requests: data.requests.map(({ key }) => {
      const effect = effects.find((e) => e.requests.includes(key));
      return {
        key,
        state: effect ? "present" : "absent",
        evidence: effect?.evidence ?? [data.git.tipSha],
        reason: effect?.reason ?? "The requested change is absent.",
      };
    }),
  };
}

export function compareControls(data: Accounts): Comparison {
  const { inventory, items, reports, snapshot } = data;
  const merged = items.some((i) => i.summary.startsWith("Rounder corners and"));
  const evidence = [...changes(snapshot), ...sources(snapshot)];
  return {
    effects: inventory.effects.map((e) => {
      const item = merged && e.id === "radius" ? "background" : e.id;
      const match = items.find((i) => i.id === item);
      return {
        id: e.id,
        items: match ? [match.id] : [],
        state: e.kind === "support" ? "support" : !match ? "missing" : merged && item === "background" ? "grouped" : "explained",
        reason: "Checked the described choice against the saved effect.",
      };
    }),
    items: items.map((i) => ({ id: i.id, state: "supported", reason: "The description matches the cited comparison.", evidence })),
    reports: reports.map((r) => ({
      id: r.key,
      state: inventory.requests.find((v) => v.key === r.key)?.state === "absent" ? "unsupported" : "supported",
      evidence,
      reason: "Checked the report against the independent reading.",
    })),
  };
}
