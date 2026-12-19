import { parseRouting, type SendBatch, type Routing } from "../src/core/coordination/orchestrator";
import type { Rounds } from "../src/core/rounds";
import type { ReviewId } from "../src/core/types";

/** Script the planner response, then use the same snapshot and parser as a real send. */
export function testRouting(rounds: Rounds, review: ReviewId, only?: SendBatch["only"]): Routing {
  const input = rounds.planningInput(review, only);
  const groups = new Map<string | number, string[]>();
  for (const row of input.requests) {
    const key = row.item ?? row.comment;
    groups.set(key, [...(groups.get(key) ?? []), row.id]);
  }
  const route = parseRouting(JSON.stringify({
    groups: [...groups.values()], conflicts: [],
  }), input, review);
  if (!route) throw new Error("Invalid fixture routing");
  return route;
}
