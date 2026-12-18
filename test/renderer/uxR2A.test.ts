import { describe, expect, it } from "vitest";
import { answerQuestion, writer, type Draft } from "../../src/renderer/planning/choices";
import { modelOptions, pickerRows, type ModelCatalog } from "../../src/renderer/planning/modelCatalog";

const agent = { ...writer("codex"), model: "gpt-6.0-terra" };
const models = ["gpt-6.1-terra", "gpt-6.3-astra", "gpt-6.2-sol"].map(id => ({
  id, title: id, legacy: false, isDefault: false, aliases: [],
}));
const catalog: ModelCatalog = {
  providers: [{ provider: "codex", source: "saved", complete: true, checkedAt: null, problem: null, models }],
  problem: null,
};

describe("Model recovery", () => {
  it("keeps the correction and checked ID together without promoting an unlisted result in search", () => {
    const { suggestion, guidance } = modelOptions(catalog, agent);
    expect(guidance).toContain("Did you mean gpt-6.1-terra?");
    expect(pickerRows(catalog, agent, [], "codex", "", suggestion).slice(0, 2)).toMatchObject([
      { model: "gpt-6.1-terra", selected: false },
      { model: agent.model, selected: true, detail: "Unlisted" },
    ]);
    expect(pickerRows(catalog, agent, [], "codex", "a", suggestion).map(row => row.model))
      .toEqual(["gpt-6.1-terra", "gpt-6.3-astra", agent.model, "claude-sonnet-5-5"]);
    expect(pickerRows(catalog, agent, [], "claudeAgent", "", suggestion).some(row => row.selected)).toBe(false);
  });

  it("preserves favourites and keeps a custom ID without inventing a correction", () => {
    const star = { provider: agent.provider, model: "gpt-6.3-astra" };
    const custom = { ...agent, model: "private-model" };
    const { suggestion, unlisted } = modelOptions(catalog, custom);
    expect(unlisted).toBe(true);
    expect(suggestion).toBeUndefined();
    expect(pickerRows(catalog, custom, [star], "codex", "")[0]).toMatchObject({ ...star, favorite: true });
    expect(pickerRows(catalog, custom, [star], "codex", "private")).toMatchObject([{ selected: true, detail: "Unlisted" }]);
  });
});

describe("Planning questions", () => {
  const blank: Draft = { token: "comparison", answers: {}, chapters: [], presets: {} };

  it("only marks a quick answer when explicitly chosen, even if typed text matches", () => {
    const chosen = answerQuestion(blank, "intent", "Missed", true);
    expect(chosen.presets.intent).toBe("Missed");
    const edited = answerQuestion(chosen, "intent", "Missed a screen");
    expect(edited.presets.intent).toBeUndefined();
    const typed = answerQuestion(edited, "intent", "Missed");
    expect(typed.presets.intent).toBeUndefined();
    expect(typed.answers.intent).toBe("Missed");
    expect(answerQuestion(chosen, "intent", "Missed", true).answers.intent).toBe("");
    expect(answerQuestion(chosen, "other", "Yes", true).presets.intent).toBe("Missed");
  });
});
