// Detached assessment. A comparison can annotate an effect, never
// remove it. The whole effect is the unit of validation because its parts
// jointly account for its citations.
import { z } from "zod";
import type { Node } from "jsonc-parser";
import { inventory, type Inventory } from "../contract";
import { changes, sources, type Snapshot } from "../evidence";
import { readGuide, readInventory } from "../experiment";
import { entries, unique, value, wire } from "./wire";

export type Guide = ReturnType<typeof readGuide>;
type Effect = Inventory["effects"][number];
const text = z.string().trim().min(1).max(1200);
const ids = z.array(z.string().min(1).max(150)).max(100);
const part = z.tuple([
  z.enum(["behaviour", "impact", "support", "mechanical", "uncertain"]),
  z.enum(["explicit", "direct", "unexplained", "unchecked"]),
  z.union([
    z.literal("*"),
    z
      .array(z.union([z.number().int().positive(), z.string().startsWith("s-")]))
      .min(1)
      .max(100),
  ]),
  ids,
  z.string().max(600).nullable(),
  text.nullable(),
  text,
]);
const claim = z.tuple([z.enum(["supported", "unsupported", "uncertain"]), ids.min(1), text]);

function requireRow(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid row");
}
const distinct = (list: string[]) => new Set(list).size === list.length;

// A damaged inventory is useful for inspection only. Do not construct another
// model prompt from it, even when all block IDs happen to be cited elsewhere.
export function firstReading(snapshot: Snapshot, raw: string) {
  const all = changes(snapshot);
  const fallback = { effects: [] as Effect[], requests: [], unchecked: [] };
  const unread = new Set(all);
  const allowed = new Set([...all, ...sources(snapshot)]);
  let damaged = true;
  let reading: Inventory = fallback;
  try {
    const root = wire(raw);
    try {
      unique(root);
      reading = readInventory(snapshot, raw);
      damaged = false;
    } catch {
      const effects = entries(root).get("effects");
      if (effects?.type === "array") {
        const seen = new Set<string>(),
          duplicate = new Set<string>();
        for (const item of effects.children ?? []) {
          try {
            const input = value(raw, item);
            const id = z.object({ id: z.string() }).parse(input).id;
            if (seen.has(id)) duplicate.add(id);
            seen.add(id);
            unique(item);
            const effect = inventory.shape.effects.element.parse(input);
            requireRow(!effect.requests.length && distinct(effect.evidence));
            requireRow(effect.evidence.every((x) => allowed.has(x)) && effect.evidence.some((x) => all.includes(x)));
            fallback.effects.push(effect);
          } catch {
            /* Missing citations remain unread. */
          }
        }
        fallback.effects = fallback.effects.filter((x) => !duplicate.has(x.id));
      }
    }
  } catch {
    /* No usable envelope. */
  }
  for (const effect of reading.effects) for (const id of effect.evidence) unread.delete(id);
  for (const entry of reading.unchecked) unread.delete(entry.id);
  return { reading, damaged, unread: damaged ? all : [...unread] };
}

function readPart(input: unknown, effect: Effect, guide: Guide, blocks: Set<string>, source: Set<string>, i: number) {
  const [role, coverage, refs, items, anchor, description, why] = part.parse(input);
  requireRow(description !== null || i === 0);
  const change = description ?? effect.reason;

  const evidence =
    refs === "*"
      ? [...effect.evidence]
      : refs.map((ref) => {
          if (typeof ref === "string") {
            requireRow(source.has(ref));
            return ref;
          }
          const id = effect.evidence[ref - 1];
          requireRow(id);
          return id;
        });
  requireRow(distinct(evidence) && evidence.some((id) => blocks.has(id)));

  const linked = coverage === "direct" || coverage === "explicit";
  requireRow(distinct(items) && linked === Boolean(items.length));
  let reason = why;
  if (linked) {
    requireRow(anchor?.trim() && why.length >= 12 && why !== anchor.trim());
    const rows = items.map((id) => {
      const row = guide.items.find((_, j) => "i" + (j + 1) === id);
      requireRow(row);
      return row;
    });
    requireRow(anchor && rows.some((r) => r.title.includes(anchor) || r.summary.includes(anchor)));
    reason = text.parse("“" + anchor + "” — " + why);
  } else requireRow(anchor === null);
  return { change, role, coverage, items, evidence, reason };
}

// A fractured account can still establish an omission. It cannot establish
// that the guide covers the effect. Preserve the original part addresses.
function readParts(
  raw: string,
  node: Node | null | undefined,
  effect: Effect,
  guide: Guide,
  blocks: Set<string>,
  source: Set<string>,
) {
  const rows = node?.type === "array" ? (node.children ?? []) : [];
  const parts = rows.map((child, i) => decode(raw, child, (input) => readPart(input, effect, guide, blocks, source, i)));
  const seen = new Set<string>(),
    duplicate = new Set<string>(),
    cited = new Set<string>();
  for (const p of parts) {
    if (!p) continue;
    if (seen.has(p.change)) duplicate.add(p.change);
    seen.add(p.change);
    for (const ref of p.evidence) cited.add(ref);
  }
  const valid = parts.length > 0 && !parts.includes(null) && !duplicate.size && effect.evidence.every((id) => cited.has(id));
  return {
    id: effect.id,
    valid,
    parts: parts.map((p) =>
      valid || (p && !duplicate.has(p.change) && (p.coverage === "unexplained" || p.coverage === "unchecked")) ? p : null,
    ),
  };
}

function readClaim(input: unknown, id: string, known: Set<string>, tip: string) {
  const [state, evidence, reason] = claim.parse(input);
  requireRow(distinct(evidence) && evidence.every((ref) => known.has(ref) || (state !== "supported" && ref === tip)));
  return { id, state, evidence, reason };
}

function decode<T>(raw: string, node: Node | null | undefined, parse: (data: unknown) => T) {
  if (!node) return null;
  try {
    unique(node);
    return parse(value(raw, node));
  } catch {
    return null;
  }
}

export function settle(snapshot: Snapshot, guide: Guide, first: ReturnType<typeof firstReading>, raw: string) {
  const blocks = new Set(changes(snapshot)),
    source = new Set(sources(snapshot)),
    known = new Set([...blocks, ...source]);
  const issues: string[] = [];
  let effects = new Map<string, Node | null>(),
    items = new Map<string, Node | null>();
  try {
    const root = entries(wire(raw));
    requireRow(root.size === 2 && root.has("items") && root.has("effects"));
    const a = root.get("effects"),
      b = root.get("items");
    if (a?.type === "object") effects = entries(a);
    else issues.push("Invalid effects");
    if (b?.type === "object") items = entries(b);
    else issues.push("Invalid guide claims");
  } catch {
    issues.push("Comparison unavailable");
  }
  const judgements = first.reading.effects.map((effect) => {
    const row = readParts(raw, effects.get(effect.id), effect, guide, blocks, source);
    effects.delete(effect.id);
    if (!row.valid) issues.push("Unverified effect " + effect.id);
    return row;
  });
  const guideClaims = guide.items.map((_, i) => {
    const id = "i" + (i + 1);
    const verdict = decode(raw, items.get(id), (data) => readClaim(data, id, known, snapshot.git.tipSha));
    items.delete(id);
    if (!verdict) issues.push("Unverified guide claim " + id);
    return { id, verdict };
  });
  if (effects.size || items.size) issues.push("Unexpected comparison IDs");
  const edits = judgements.flatMap((row) =>
    row.parts.flatMap((p, i) => (p ? [{ subject: "edit/" + row.id + "/" + (i + 1), ...p }] : [])),
  );
  const observations = [
    ...edits,
    ...guideClaims.flatMap(({ id, verdict }) => {
      if (!verdict) return [];
      const { state, evidence, reason } = verdict;
      return [{ subject: "claim/" + id, state, evidence, reason }];
    }),
  ].map((obs, i) => ({ number: i + 1, ...obs }));
  const unverified = first.reading.effects.filter((_, i) => !judgements[i]?.valid);
  const gaps = edits.filter((p) => p.coverage === "unexplained");
  const unchecked = edits.filter((p) => p.coverage === "unchecked");
  const links = edits.filter((p) => p.coverage === "direct" || p.coverage === "explicit");
  return { issues, judgements, guideClaims, observations, unverified, gaps, unchecked, links };
}
