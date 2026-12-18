import { Gauge, LockKeyhole, ShieldAlert, ShieldCheck } from "lucide-react";
import { useId } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AgentChoice } from "../../core/types";
import type { Api } from "../api";
import { ModelPicker } from "./ModelPicker";

type Props = {
  api: Api;
  scope: "plan" | "review";
  agent: AgentChoice;
  ownership: "mine" | "peer";
  disabled?: boolean;
  choose: (agent: AgentChoice) => void;
};

const efforts = { low: "Low", medium: "Medium", high: "High" };
const permissions = { ask: "Ask first", write: "Full access" };

export function WriterFields({ api, scope, agent, disabled, ownership, choose }: Props) {
  const access = ownership === "mine" && agent.access === "write" ? "write" : "ask";
  const permissionHint = useId();
  const peer = ownership === "peer";
  return (
    <div className="grid min-w-0 gap-1.5" data-writer-controls>
      <div className="flex min-w-0 flex-wrap items-center gap-1" onKeyDown={event => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented || event.nativeEvent.isComposing) return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(
          `[data-${scope}-writer], [data-${scope}-effort], [data-${scope}-access]`,
        ));
        const index = controls.findIndex(button => button === event.target);
        if (index < 0 || controls[index]?.getAttribute("aria-expanded") === "true") return;
        const next = controls[index + (event.key === "ArrowRight" ? 1 : -1)];
        if (!next) return;
        event.preventDefault();
        next.focus();
      }}>
        <ModelPicker read={api.models} agent={agent} choose={choose} scope={scope} disabled={disabled}>
          <Select items={efforts} value={agent.effort} disabled={disabled}
            onValueChange={effort => effort && choose({ ...agent, effort })}>
            <SelectTrigger className="w-meter shrink-0 px-1.5" quiet aria-label={"Reasoning effort, " + efforts[agent.effort]} {...{ ["data-" + scope + "-effort"]: agent.effort }}>
              <Gauge aria-hidden /><SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              {(["low", "medium", "high"] as const).map(value => <SelectItem key={value} value={value}>{efforts[value]} effort</SelectItem>)}
            </SelectContent>
          </Select>
          {ownership === "mine" ? <Select<keyof typeof permissions> items={permissions} value={access} disabled={disabled}
            onValueChange={next => next && choose({ ...agent, access: next })}>
            <SelectTrigger quiet className="w-menu shrink-0 px-1.5" aria-label={"Writer permissions, " + permissions[access]}
              aria-describedby={permissionHint} {...{ ["data-" + scope + "-access"]: access }}>
              {access === "write" ? <ShieldAlert aria-hidden className="text-warning" /> : <ShieldCheck aria-hidden />}
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="ask">Ask before commands and edits</SelectItem>
              <SelectItem value="write">Full access · No approval prompts</SelectItem>
            </SelectContent>
          </Select> : <span className="inline-flex shrink-0 items-center gap-1.5 px-2 text-sm font-medium" aria-describedby={permissionHint}>
            <LockKeyhole aria-hidden className="size-3.5 text-fg-muted" />Ask first
          </span>}
        </ModelPicker>
      </div>
      <p id={permissionHint} role="status" className={access === "write" ? "px-2 text-xs text-warning" : "px-2 text-xs text-fg-muted"}>
        {access === "write" ? "The writer can run commands and edit files without asking."
          : peer ? "On peer reviews, commands and edits require approval."
          : "The writer asks before running commands or editing files."}
      </p>
    </div>
  );
}
