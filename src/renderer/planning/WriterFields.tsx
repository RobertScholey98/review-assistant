import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import type { AgentChoice } from "../../core/types";
import { writer } from "./choices";

type Props = {
  scope: "plan" | "review";
  agent: AgentChoice;
  ownership: "mine" | "peer";
  defaults?: AgentChoice;
  choose: (agent: AgentChoice) => void;
};

export function WriterFields({ scope, agent, defaults, ownership, choose }: Props) {
  const access = ownership === "mine" && agent.access === "write" ? "write" : "ask";
  return <>
    <div className="flex flex-wrap gap-3">
      <div className="grid flex-1 gap-1.5">
        <FieldLabel>Provider</FieldLabel>
        <Segmented aria-label="Provider" value={agent.provider} itemData={scope + "-provider"} onValueChange={(provider) => choose(writer(provider, defaults))} options={[{ value: "codex", label: "Codex" }, { value: "claudeAgent", label: "Claude" }]} />
      </div>
      <div className="grid gap-1.5">
        <FieldLabel>Effort</FieldLabel>
        <Segmented aria-label="Effort" value={agent.effort} itemData={scope + "-effort"} onValueChange={(effort) => choose({ ...agent, effort })} fit="content" options={[{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }]} />
      </div>
    </div>
    <label className="grid gap-1.5">
      <FieldLabel>Model</FieldLabel>
      <Input className="font-mono" spellCheck={false} value={agent.model} onChange={(e) => choose({ ...agent, model: e.target.value })} aria-invalid={!agent.model.trim()} {...{ ["data-" + scope + "-model"]: "" }} />
    </label>
    <div className="grid gap-1.5">
      <FieldLabel>Writer and fixes</FieldLabel>
      {ownership === "mine" && <Segmented aria-label="Writer access" value={access} itemData={scope + "-access"}
        onValueChange={(access) => choose({ ...agent, access })} fit="content"
        options={[{ value: "ask", label: "Ask first" }, { value: "write", label: "Full access" }]} />}
      <p className="text-xs text-fg-muted">
        {access === "ask" ? "Answer permission requests in Activity. Questions and Learn always run read-only."
          : "The writer and fix sessions can run commands and edit files without asking. Use only on trusted projects."}
      </p>
    </div>
  </>;
}
