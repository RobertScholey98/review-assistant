import type { AgentChoice, PlannedReview } from "../../core/types";
import type { Plan, PlanChoice, PlanInput } from "../../core/planning/types";

export const models = { codex: "gpt-6.1-terra", claudeAgent: "claude-sonnet-5-5" };

export function writer(provider: AgentChoice["provider"], defaults?: AgentChoice): AgentChoice {
  const configured = defaults?.provider === provider ? defaults : undefined;
  return { ...configured, provider, model: configured?.model || models[provider], effort: configured?.effort ?? "low" };
}

export function comparison(path: string, base: string, tip: string, url: string | null): PlanInput | null {
  path = path.trim();
  if (!path) return null;
  if (url !== null) return url.trim() ? { path, url: url.trim() } : null;
  return base && tip && base !== tip ? { path, base, tip } : null;
}

export type Chapter = { key: string | null; id: string; title: string; files: readonly string[]; note: string };
export type Draft = { token: string; chapters: Chapter[]; answers: Record<string, string>; presets: Record<string, string | undefined> };

export function proposal(plan: Plan): Draft {
  return {
    token: plan.token,
    chapters: plan.chapters.map(({ key, title, files }) => ({ key, id: key, title, files, note: "" })),
    answers: {},
    presets: {},
  };
}

/** A typed answer can equal a quick answer verbatim. Only a click selects a preset. */
export function answerQuestion(draft: Draft, id: string, value: string, fromPreset = false): Draft {
  const answer = fromPreset && draft.presets[id] === value ? "" : value;
  return {
    ...draft,
    answers: { ...draft.answers, [id]: answer },
    presets: { ...draft.presets, [id]: fromPreset && answer ? answer : undefined },
  };
}

export function moveFile(chapters: Chapter[], path: string, to: string): Chapter[] {
  return chapters.map((chapter) => {
    const files = chapter.files.filter((file) => file !== path);
    return { ...chapter, files: chapter.id === to ? [...files, path] : files };
  });
}

/** An edited outline only applies to the exact comparison the reviewer saw. */
export function launch(input: PlanInput, plan: Plan, draft: Draft | null, instructions: string, title: string, ownership: PlannedReview["ownership"], agent: AgentChoice): PlannedReview {
  instructions = instructions.trim();
  if (draft && draft.token !== plan.token) throw new Error("The comparison changed. Check the new outline before starting.");
  const choice: PlanChoice = draft === null ? { kind: "skip", instructions } : {
    kind: "revise",
    instructions,
    answers: Object.fromEntries(plan.questions.flatMap(({ id }) => {
      const answer = draft.answers[id]?.trim();
      return answer ? [[id, answer]] : [];
    })),
    chapters: draft.chapters.map(({ key, title, files, note }) => ({
      key, title: title.trim(), files, ...(note.trim() ? { note: note.trim() } : {}),
    })),
  };
  return {
    input, token: plan.token, title: title.trim() || plan.title, ownership, choice,
    agent: { ...agent, model: agent.model.trim() },
  };
}
