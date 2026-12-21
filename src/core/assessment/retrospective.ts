import { z } from "zod";
import type { Finding, Inventory } from "./contract";

const key = z.string().trim().min(1).max(150);
const text = z.string().trim().min(1).max(1200);
const count = z.number().int().nonnegative().safe();
const label = z.strictObject({ id: key, description: text, critical: z.boolean() });
export const labels = z
  .strictObject({
    decisions: z
      .array(label.extend({ unchanged: z.boolean(), cosmetic: z.boolean() }))
      .min(1)
      .max(200),
    findings: z.array(label).max(200),
    interventions: z.array(text).max(100),
    extraPrompts: count,
  })
  .superRefine((data, ctx) => {
    for (const k of ["decisions", "findings"] as const)
      if (new Set(data[k].map((v) => v.id)).size !== data[k].length) ctx.addIssue({ code: "custom", message: "Repeated " + k + " label" });
  });
export type Labels = z.infer<typeof labels>;
const match = z.strictObject({ human: key, observed: key });
export const mapping = z.strictObject({
  decisions: z.array(match),
  findings: z.array(match),
  dismissals: z.array(z.strictObject({ observed: key, reason: text })),
  reopened: z.array(key),
  approvalLosses: z.array(key),
});
export type Adjudication = z.infer<typeof mapping>;
export type Result = { inventory: Inventory; findings: Finding[] };
export function show(out: Result) {
  return {
    decisions: out.inventory.effects.filter((e) => e.kind !== "support"),
    findings: out.findings.map((f, i) => ({ ...f, id: "f" + (i + 1) })),
  };
}
function check(values: string[], allowed: string[]) {
  if (new Set(values).size !== values.length || values.some((id) => !allowed.includes(id))) throw Error("Unknown or repeated match");
}
// Human IDs and model IDs are independent. Alignment happens after the
// pre-reveal labels have been sealed, never by guessing from prose or shared files.
export function score(human: Labels, result: Result, input: Adjudication) {
  const gold = labels.parse(human),
    out = show(result),
    m = mapping.parse(input);
  function tally(kind: "decisions" | "findings") {
    const hits = m[kind].map((x) => x.human),
      matched = m[kind].map((x) => x.observed);
    const expected = gold[kind].map((x) => x.id),
      actual = out[kind].map((x) => x.id);
    check(hits, expected);
    check(matched, actual);
    const missed = gold[kind].filter((x) => !hits.includes(x.id));
    return {
      expected: expected.length,
      observed: actual.length,
      matched: hits.length,
      missed: missed.map((x) => x.id),
      criticalMisses: missed.filter((x) => x.critical).map((x) => x.id),
      extras: actual.filter((id) => !matched.includes(id)),
    };
  }
  const decisions = tally("decisions"),
    findings = tally("findings");
  check(
    m.dismissals.map((d) => d.observed),
    findings.extras,
  );
  if (m.dismissals.length !== findings.extras.length) throw Error("Record a dismissal reason for each unmatched finding.");
  const unchanged = gold.decisions.filter((d) => d.unchanged).map((d) => d.id),
    cosmetic = gold.decisions.filter((d) => d.cosmetic).map((d) => d.id);
  check(m.reopened, unchanged);
  check(m.approvalLosses, cosmetic);
  return {
    decisions,
    findings,
    falseAlarms: m.dismissals,
    clean: findings.expected === 0,
    unchanged: unchanged.length,
    reopened: m.reopened.length,
    cosmetic: cosmetic.length,
    approvalLosses: m.approvalLosses.length,
    extraPrompts: gold.extraPrompts,
    interventions: gold.interventions,
  };
}
