// Offline replay of a detached assessment. No agent, database or review access.
// Inputs must be screened snapshots. Receipts come from the study's own log.
import { z } from "zod";
import { digest } from "../../decisions/ranges";
import { holdsKey } from "../../learning/sourceRules";
import { changes, permitted, sources, type Snapshot } from "../evidence";
import { compare, independent, readGuide } from "../experiment";
import { comparisonRules, editorRules, inventoryRules } from "./instructions";
import { firstReading, settle, type Guide } from "./ledger";
import { entries, unique, value, wire } from "./wire";

type Stage = "inventory" | "comparison" | "editor";
type Job = { stage: Stage; prompt: string; pin: string };
// The recorder must preserve terminal status even when the SDK returned
// success after an automatic continuation. A failed claim is never "missing".
export type Receipt = {
  pin: string;
  text: string;
  stop: "end_turn" | "max_tokens" | "lost" | "cancelled" | "failed";
  turns: number;
};
export type Receipts = Partial<Record<Stage, Receipt>>;
type Ledger = ReturnType<typeof settle>;
const warning = z.strictObject({
  refs: z.array(z.number().int().positive()).min(1).max(6),
  reason: z.string().trim().min(16).max(1200),
});

function job(stage: Stage, prompt: string, previous?: string): Job {
  if (prompt.length > 112000 - 4096 || holdsKey(Buffer.from(prompt))) throw Error("Input unavailable");
  return { stage, prompt, pin: digest([stage, previous, prompt]) };
}

// Validate the actual JSON, including nested fields, before serialising it
// into a first prompt. TypeScript alone allows extra account fields.
const sha = z.string().regex(/^[0-9a-f]{40,64}$/);
const span = z.strictObject({ first: z.number().int().positive(), last: z.number().int().positive() }).nullable();
const id = z.string().min(1).max(150);
const detached = z.strictObject({
  git: z.strictObject({ kind: z.literal("ok"), baseSha: sha, mergeBase: sha, tipSha: sha }),
  files: z.array(
    z.strictObject({
      path: z.string().refine(permitted),
      patch: z.string().optional(),
      blocks: z.array(z.strictObject({ id, boundary: z.number().int().nonnegative(), before: span, after: span })),
      metadata: z.strictObject({ id, changes: z.array(z.string()) }).optional(),
      source: z.strictObject({ id, text: z.string(), partial: z.literal(true).optional() }).optional(),
    }),
  ),
  requests: z.array(z.never()).max(0),
  limitations: z.array(z.string()),
});

// This stage accepts no guide or writer account.
export function prepareReading(snapshot: Snapshot) {
  if (!detached.safeParse(snapshot).success) throw Error("Expected a screened detached patch");
  const ids = [...changes(snapshot), ...sources(snapshot)];
  if (!changes(snapshot).length || new Set(ids).size !== ids.length) throw Error("Expected distinct evidence IDs");
  return job(
    "inventory",
    independent(snapshot).replace("\nSchema ", () => "\n" + inventoryRules + "\nSchema "),
  );
}

function prepareEditor(snapshot: Snapshot, guide: Guide, ledger: Ledger, previous: string) {
  const doc = {
    diff: snapshot.files,
    tip: snapshot.git.tipSha,
    limitations: snapshot.limitations,
    guide: guide.items.map((item, i) => ({ id: "i" + (i + 1), ...item })),
    observations: ledger.observations,
  };
  const rules = ledger.issues.length
    ? editorRules.replace("a complete working list", "a partial working list") +
      "\nSome observations could not be verified. Rank only supplied observations. Do not presume full coverage.\n" +
      JSON.stringify(ledger.issues)
    : editorRules;
  return job("editor", rules + "\n" + JSON.stringify(doc), previous);
}

function warnings(ledger: Ledger, raw: string, issues: string[]) {
  const envelope = entries(wire(raw));
  const cards = envelope.get("cards");
  if (envelope.size !== 1 || cards?.type !== "array") throw Error("Missing cards");
  const nodes = cards.children ?? [];
  const used = new Set<number>();
  if (nodes.length > 3) issues.push("Extra warnings withheld");
  return nodes.slice(0, 3).flatMap((node, i) => {
    try {
      unique(node);
      const { refs, reason } = warning.parse(value(raw, node));
      if (new Set(refs).size !== refs.length || refs.some((n) => used.has(n))) throw Error("Overlapping warnings");
      const rows = refs.map((n) => {
        const row = ledger.observations[n - 1];
        if (!row) throw Error("Unknown observation");
        return row;
      });
      refs.forEach((n) => used.add(n));
      return [
        {
          slot: i + 1,
          subjects: rows.map((r) => r.subject),
          evidence: [...new Set(rows.flatMap((r) => r.evidence))],
          reason,
          overTarget: Array.from(reason).length > 700,
        },
      ];
    } catch {
      issues.push("Unverified warning " + (i + 1));
      return [];
    }
  });
}

export function replay(snapshot: Snapshot, guideText: string, receipts: Receipts) {
  const start = prepareReading(snapshot);
  const issues: string[] = [];
  let next: Job | undefined;
  function answer(input: Job) {
    const receipt = receipts[input.stage];
    if (receipt?.pin === input.pin) {
      if (receipt.stop === "end_turn" && receipt.turns === 1 && typeof receipt.text === "string") return receipt.text;
      issues.push("Unconfirmed or interrupted " + input.stage);
      return "";
    }
    if (receipt) issues.push("Stale " + input.stage);
    else {
      // Never infer permission to resend a lost start. next describes only
      // the expected prompt; a dispatcher would still need its own claim.
      issues.push("Missing " + input.stage);
      next = input;
    }
    return "";
  }

  const initial = answer(start);
  const first = firstReading(snapshot, initial);
  if (first.damaged) issues.push("Inventory incomplete");
  let guide: Guide = { items: [] };
  try {
    unique(wire(guideText));
    guide = readGuide(snapshot, guideText);
  } catch {
    issues.push("Guide unavailable");
  }
  let raw = "",
    comparison: Job | undefined;
  if (!first.damaged && guide.items.length) {
    try {
      const payload = compare(snapshot, guide, first.reading).split("\n").at(-1);
      comparison = job("comparison", comparisonRules + "\n" + payload, digest([start.pin, initial]));
      raw = answer(comparison);
    } catch {
      issues.push("Comparison input unavailable");
    }
  }
  const ledger = settle(snapshot, guide, first, raw);
  issues.push(...ledger.issues);
  let shown: ReturnType<typeof warnings> = [];
  if (comparison && raw && ledger.observations.length) {
    try {
      const editor = prepareEditor(snapshot, guide, ledger, digest([comparison.pin, raw]));
      const output = answer(editor);
      if (output) shown = warnings(ledger, output, issues);
      else if (receipts.editor?.pin === editor.pin && receipts.editor.stop === "end_turn" && receipts.editor.turns === 1)
        issues.push("Empty editor response");
    } catch {
      issues.push("Editor unavailable");
    }
  } else issues.push("Editor withheld");
  const claims = ledger.guideClaims.map(({ id, verdict }, i) => ({
    id,
    guide: guide.items[i]!,
    verdict,
    selected: shown.some((w) => w.subjects.includes("claim/" + id)),
  }));
  const disputed = claims.filter((c) => c.verdict && c.verdict.state !== "supported");
  const run = first.damaged ? "unavailable" : issues.length ? "partial" : "complete";
  const limited =
    first.unread.length > 0 ||
    snapshot.limitations.length > 0 ||
    first.reading.unchecked.length > 0 ||
    ledger.unchecked.length > 0;
  return {
    run,
    limited,
    next,
    issues,
    first,
    ledger,
    claims,
    disputed,
    shown,
    limitations: [...snapshot.limitations],
    counts: {
      gaps: ledger.gaps.length,
      unverified: ledger.unverified.length,
      disputes: disputed.length,
      unverifiedClaims: claims.filter((c) => !c.verdict).length,
      warnings: shown.length,
      linked: ledger.links.length,
    },
  } as const;
}
