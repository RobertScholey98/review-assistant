import { localTimestamp } from "../time";
import { useId, useState } from "react";
import { MessageCircleQuestion, Shield, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import type { SessionControl, SessionRequest } from "../../core/bridge/session";
import { answersFor, type Draft } from "./model";
import { useUnsaved } from "../closing";
import { ChoiceMark, DecisionHeading, decisionSurface } from "./Decision";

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

export function Request({ actor, request, visible, recorded, disabled, control }: {
  actor: string; visible: boolean;
  /** The server has taken an answer to this request. */
  recorded?: boolean;
  request: SessionRequest; disabled: boolean; control: (action: SessionControl) => void;
}) {
  const description = useId();
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  // An answered request stays mounted, hidden, until the session is read again. One hidden while the session is being
  // read or can't be read (`disabled`) comes back with its words, so those still count.
  useUnsaved(request.answerable && !recorded && (visible || disabled) && [...drafts.values()].some((d) => d.custom.trim() !== "" || d.choices.length > 0));
  if (!visible || !request.answerable) return null;
  const update = (id: string, draft: Draft) => setDrafts((old) => new Map(old).set(id, draft));
  const answers = answersFor(request.questions, drafts);
  const question = request.kind === "question";
  const shortened = request.summary?.endsWith("…") || request.summary?.includes("[hidden]");
  return (
    <section className={decisionSurface} data-session-request={request.id} aria-label={names[request.kind]}>
      <h4><DecisionHeading icon={question ? MessageCircleQuestion : Shield}>
        {actor} {question ? "has a question" : "wants to " + effects[request.kind]}
      </DecisionHeading></h4>
      {!!request.topics?.length && <p className="text-xs text-fg-muted">Applies once to {request.topics.map(n=>"Comment "+n).join(", ")}</p>}
      <div id={description} className="grid min-w-0 gap-1.5 empty:hidden">
        {request.summary && (question ? <p className="whitespace-pre-wrap">{request.summary}</p> :
          <div className="flex min-w-0 items-start gap-2 rounded-md border border-border bg-card px-2 py-2">
            {request.kind === "command" && <Terminal aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />}
            <code className="min-w-0 cursor-text select-text whitespace-pre-wrap wrap-anywhere">{request.summary}</code>
          </div>)}
        {request.reason && <p className="whitespace-pre-wrap text-fg-muted">{request.reason}</p>}
        {!question && (!request.summary || shortened) && <p className="font-medium text-warning">
          {!request.summary ? "The provider gave no action summary." : "Some details are hidden or shortened."}
        </p>}
        {!question && <p className="text-xs">
          {request.kind === "command"
            ? "Approval covers this command only. File permissions may still block writes."
            : "Approval applies once to this action. Session access stays the same."}
          {" "}If you deny this request, the agent can ask again.
        </p>}
      </div>
      {question && <>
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
                  {option.description && <span className="block text-xs font-normal text-fg-muted group-aria-pressed/button:text-fg">{option.description}</span>}
                </span>;
                return q.multiple ? (
                  <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 hover:bg-hover has-checked:bg-selected" key={option.value}>
                    <Checkbox checked={selected} disabled={disabled} onCheckedChange={(v) => update(q.id, {
                      choices: v ? [...choices, option.value] : choices.filter((value) => value !== option.value), custom,
                    })} />{label}
                  </label>
                ) : (
                  <Button size="choice" key={option.value} disabled={disabled} aria-pressed={selected}
                    onClick={() => update(q.id, { choices: selected ? [] : [option.value], custom: "" })}>
                    <ChoiceMark selected={selected} />{label}
                  </Button>
                );
              })}
              {q.custom && <Textarea disabled={disabled} aria-label={q.question} placeholder={q.options.length ? "Your own answer" : "Your answer"}
                value={custom} maxLength={q.multiple ? 2000 : 20000}
                onChange={(event) => update(q.id, { choices: q.multiple ? choices : [], custom: event.target.value })} />}
            </fieldset>
          );
        })}
        {!request.questions.length && <p>The provider supplied no questions. Refresh to check again.</p>}
      </>}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <details className="mr-auto min-w-0 text-xs text-fg-muted open:w-full">
          <summary className="cursor-pointer rounded-sm py-1 hover:text-fg focus-visible:outline-2 focus-visible:outline-ring">Request details</summary>
          {localTimestamp(request.at, "second")} · <code>{request.id}</code>{request.run && <> · Run <code>{request.run}</code></>}
        </details>
        <div className="ml-auto flex flex-wrap justify-end gap-1.5">
          {question ? <Button aria-describedby={description} variant={answers ? "accent" : "outline"} disabled={disabled || !answers}
            onClick={() => answers && control({ action: "answer", request: request.id, answers })} data-session-answer>Send answer</Button> : <>
            <Button aria-describedby={description} disabled={disabled} onClick={() => control({ action: "deny", request: request.id })} data-session-deny>Deny</Button>
            <Button variant="accent" aria-describedby={description} disabled={disabled} onClick={() => control({ action: "approve_once", request: request.id })} data-session-approve>Approve once</Button>
          </>}
        </div>
      </div>
    </section>
  );
}
