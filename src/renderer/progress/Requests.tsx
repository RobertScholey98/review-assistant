import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import type { SessionControl, SessionRequest } from "../../core/bridge/session";
import { answersFor, type Draft } from "./model";

const names: Record<SessionRequest["kind"], string> = {
  question: "Question", command: "Run a command", file_change: "Change a file",
  file_read: "Read a file", permission: "Permission request", other: "Approval request",
};

const effects = {
  command: "run this command",
  file_change: "make this file change",
  file_read: "read the requested file",
  permission: "use the requested permission",
  other: "perform the requested action",
};

export function Request({ actor, request, visible, disabled, control }: {
  actor: string; visible: boolean;
  request: SessionRequest; disabled: boolean; control: (action: SessionControl) => void;
}) {
  const description = useId();
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  if (!visible || !request.answerable) return null;
  const update = (id: string, draft: Draft) => setDrafts((old) => new Map(old).set(id, draft));
  const answers = answersFor(request.questions, drafts);
  return (
    <section className="grid min-w-0 gap-2 border-l-2 border-warning pl-3" data-session-request={request.id} aria-label={names[request.kind]}>
      <h4 className="font-semibold text-warning">{actor} {request.kind === "question" ? "has a question" : "wants to " + effects[request.kind]}</h4>
      <div id={description}>
        {request.summary && <p className="whitespace-pre-wrap font-mono text-sm">{request.summary}</p>}
        {request.reason && <p className="whitespace-pre-wrap">{request.reason}</p>}
        {request.kind !== "question" && <p className="mt-1 text-xs text-fg-muted">
          {!request.summary ? "The provider gave no action summary. " :
            (request.summary.endsWith("…") || request.summary.includes("[hidden]")) && "Some details are hidden or shortened. "}
          {request.kind === "command"
            ? "Approval covers this command only. File permissions can still block a write. Check the result in Activity."
            : "Approve once allows this action only. Deny refuses it. Neither changes session access."}
        </p>}
      </div>
      {request.kind === "question" ? <>
        {request.questions.map((q) => {
          const { choices, custom } = drafts.get(q.id) ?? { choices: [], custom: "" };
          return (
            <fieldset key={q.id} className="grid min-w-0 gap-1">
              <legend className="pb-1 font-medium">{q.header && q.header + " · "}{q.question}
                <span className="text-xs text-fg-muted">{q.multiple && " · Choose one or more"}{!q.required && " · Optional"}</span>
              </legend>
              {q.options.map((option) => {
                const selected = choices.includes(option.value);
                const label = <span className="min-w-0 wrap-anywhere">{option.label}
                  {option.description && <span className="block text-xs font-normal text-fg-muted">{option.description}</span>}
                </span>;
                return q.multiple ? (
                  <label className="flex min-h-7 items-center gap-2" key={option.value}>
                    <Checkbox checked={selected} disabled={disabled} onCheckedChange={(v) => update(q.id, {
                      choices: v ? [...choices, option.value] : choices.filter((value) => value !== option.value), custom,
                    })} />{label}
                  </label>
                ) : (
                  <Button size="choice" key={option.value} disabled={disabled} aria-pressed={selected}
                    onClick={() => update(q.id, { choices: selected ? [] : [option.value], custom: "" })}>{label}</Button>
                );
              })}
              {q.custom && <Textarea disabled={disabled} aria-label={q.question} placeholder={q.options.length ? "Your own answer" : "Your answer"}
                value={custom} maxLength={q.multiple ? 2000 : 20000}
                onChange={(event) => update(q.id, { choices: q.multiple ? choices : [], custom: event.target.value })} />}
            </fieldset>
          );
        })}
        {!request.questions.length && <p>The provider supplied no questions. Refresh to check again.</p>}
        <Button variant="accent" className="justify-self-start" disabled={disabled || !answers}
          onClick={() => answers && control({ action: "answer", request: request.id, answers })} data-session-answer>Send answer</Button>
      </> : <div className="flex flex-wrap gap-2">
        <Button aria-describedby={description} disabled={disabled} onClick={() => control({ action: "approve_once", request: request.id })} data-session-approve>Approve once</Button>
        <Button aria-describedby={description} disabled={disabled} onClick={() => control({ action: "deny", request: request.id })} data-session-deny>Deny</Button>
      </div>}
      <details className="text-xs text-fg-muted">
        <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">Request details</summary>
        {new Date(request.at).toLocaleString()} · <code>{request.id}</code>{request.run && <> · Run <code>{request.run}</code></>}
      </details>
    </section>
  );
}
