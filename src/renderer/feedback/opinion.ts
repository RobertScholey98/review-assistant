import type { Advice } from "../../core/reading";
import type { AgentChoice, ChainN, ReviewId } from "../../core/types";
import type { Api } from "../api";

type Comparison = { quote: string; question: string; agent: AgentChoice };
export type Opinion = Comparison & ({ state: "reading" } | { state: "failed"; error: string } | { state: "ready"; text: string });

// Only the current window can reopen this comparison. No workspace mark, comment or draft contains it.
const opinions = new Map<string, Opinion>();
const listeners = new Set<() => void>();
export function subscribeOpinions(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function opinionKey(review: ReviewId, chain: ChainN, seq: number, at: string) {
  return JSON.stringify([review, chain, seq, at]);
}

export function opinionFor(key: string) {
  return opinions.get(key);
}

/** An explicit click starts one reader. Its opaque handle survives closing the dialog or leaving the item. */
export async function requestOpinion(api: Pick<Api, "advice">, review: ReviewId, key: string, comparison: Comparison, file?: string) {
  if (!api.advice || opinions.get(key)?.state === "reading") return;
  const publish = (opinion: Opinion) => {
    opinions.set(key, opinion);
    for (const listener of listeners) listener();
  };
  const { agent, question } = comparison;
  publish({ ...comparison, state: "reading" });
  let input: Advice | { key: string } = { kind: "opinion", text: question, provider: agent.provider, model: agent.model, effort: agent.effort, file };
  const deadline = Date.now() + 180000;
  try {
    while (Date.now() < deadline) {
      const result = await api.advice(review, input);
      if (!result.ok) return publish({ ...comparison, state: "failed", error: result.error.message });
      const { key: handle, model, text } = result.data;
      if (text !== undefined) {
        if (!text.trim()) return publish({ ...comparison, state: "failed", error: "The reader returned an empty answer." });
        return publish({ ...comparison, agent: { ...agent, model }, state: "ready", text });
      }
      input = { key: handle };
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    publish({ ...comparison, state: "failed", error: "Still waiting. Check Writer details before trying again." });
  } catch {
    publish({ ...comparison, state: "failed", error: "Connection interrupted. Check Writer details." });
  }
}
