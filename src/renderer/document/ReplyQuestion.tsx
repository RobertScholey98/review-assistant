import { MessageCircleQuestion } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Hint } from "@/components/ui/tooltip";
import { ModelPicker } from "../planning/ModelPicker";
import { displayModel } from "../planning/modelCatalog";
import { providerName } from "../progress/labels";
import { useAdvice } from "./advice";
import type { Advice } from "../../core/reading";
import type { AgentChoice, ChainN, ReviewView } from "../../core/types";
import type { Api } from "../api";

export function ReplyQuestion({ api, review, chain, entry, quote, label = "Original reply", refresh }: {
  api: Api; review: ReviewView; chain: ChainN; entry: number; quote: string; label?: string; refresh: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const [selected, select] = useState("");
  const [question, write] = useState("");
  const [sending, send] = useState(false);
  const [error, fail] = useState("");
  const [other, choose] = useState<AgentChoice>();
  const [request, ask] = useState<Advice>();
  const answer = useAdvice(api, review, request);
  const reader = review.agent ? providerName(review.agent.provider) : "Review";
  const open = (from: HTMLElement) => {
    const selection = document.getSelection();
    const source = from.closest("[data-chain-seq]")?.querySelector("[data-chain-text]");
    const text = selection && source?.contains(selection.anchorNode) && source.contains(selection.focusNode) ? selection.toString().trim() : "";
    select((text && quote.includes(text) ? text : quote).slice(0, 1500));
    // Preserve the selection through mousedown, then establish the return target before opening the portal.
    from.focus({ preventScroll: true });
  };
  const close = () => { select(""); choose(undefined); ask(undefined); fail(""); };
  const independent = () => {
    fail("");
    choose(review.agent?.provider === "codex"
      ? { provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "low", access: "read-only" }
      : { provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "read-only" });
    field.current?.focus();
  };
  const submit = async () => {
    if (!question.trim() || sending || (request && !answer.text)) return;
    fail("");
    if (other && !request) {
      dismiss.current?.focus({ preventScroll: true });
      const origin = [...review.chains, ...review.itemChains].find(c => c.n === chain)?.anchor;
      // The quote is strictly local to the comparison. Only the explicit follow-up below shares both answers.
      ask({ kind: "opinion", text: question.trim(), provider: other.provider, model: other.model,
        file: origin?.kind === "diff" ? origin.diff.file : undefined });
      return;
    }
    field.current?.focus({ preventScroll: true });
    send(true);
    try {
      const text = ["Regarding reply " + entry + ":", ...selected.split("\n").map(line => "> " + line),
        question.trim(), ...(answer.text ? ["An independent reviewer said:", ...answer.text.split("\n").map(line => "> " + line), "What do you think?"] : [])].join("\n");
      const r = await api.converse(review.review.id, { chain, text, access: "read-only" });
      if (!r.ok) { fail(r.error.message); return; }
      write(""); close(); refresh();
    } finally { send(false); }
  };
  if (review.review.settledAt) return null;
  return <>
    <Hint side="top" label="Ask about this reply or get a second opinion">
      <Button ref={trigger} size="icon-xs" variant="ghost" data-ask-reply={entry} aria-label="Ask about this reply or get a second opinion"
        aria-haspopup="dialog" onMouseDown={e => e.preventDefault()} onClick={e => open(e.currentTarget)}>
        <MessageCircleQuestion aria-hidden />
      </Button>
    </Hint>
    {!!selected && <Dialog open onOpenChange={next => { if (!next && !sending) close(); }}>
      <DialogContent size="form" data-no-dive data-reply-question initialFocus={field} finalFocus={trigger}>
        <DialogHeader heading={other ? "Second opinion" : "Ask about this reply"} />
        <DialogBody>
          <DialogDescription className="text-fg-muted">{other
            ? "The independent reader gets your question and the committed source. The original reply stays here for comparison."
            : reader + " · Read-only. This question and the quoted reply join the conversation. A later change request shares it with the writer."}</DialogDescription>
          <div className="grid min-w-0 gap-1 rounded-lg bg-muted px-3 py-2" data-original-reply>
            <h3 className="text-xs font-semibold text-fg-muted">{label}</h3>
            <blockquote className="max-h-shot overflow-auto whitespace-pre-wrap wrap-anywhere">{selected}</blockquote>
          </div>
          <div className="grid min-w-0 gap-1.5">
            {other && <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-fg-muted">
              <span>Read-only · {providerName(other.provider)}</span>
              {request ? <span className="font-medium text-fg wrap-anywhere">{displayModel(answer.model || other.model)}</span>
                : <ModelPicker read={api.models} scope="review" agent={other} choose={choose} />}
            </div>}
            <Textarea ref={field} className="max-h-shot" value={question} aria-label="Question" maxLength={2500} readOnly={sending || !!request}
              onChange={e => write(e.target.value)} placeholder={other ? "What should the independent reader check?" : "What would you like to understand?"} />
          </div>
          {answer.busy && <p role="status" className="text-sm text-fg-muted">Reading the committed source…</p>}
          {answer.text && other && <section aria-live="polite" className="grid min-w-0 gap-1.5">
            <h3 className="text-xs font-semibold text-accent">Independent opinion · {providerName(other.provider)}</h3>
            <p className="max-h-path overflow-auto text-base/relaxed whitespace-pre-wrap wrap-anywhere">{answer.text}</p>
            <p className="border-t border-border pt-2 text-xs text-fg-muted">Asking {reader} adds both replies and your question to the original conversation. A later change request shares them with the writer.</p>
          </section>}
          {(error || answer.error) && <p role="alert" className="text-warning wrap-anywhere">{error || answer.error}</p>}
        </DialogBody>
        <DialogFooter>
          {!other && <Button className="mr-auto" variant="ghost" disabled={sending} onClick={independent}>Second opinion</Button>}
          <Button ref={dismiss} variant="ghost" onClick={close} disabled={sending}>Close</Button>
          {answer.error ? <Button variant="outline" onClick={() => { ask(undefined); field.current?.focus(); }}>Edit question</Button> :
            <Button variant="accent" disabled={sending || !question.trim() || (!!request && !answer.text)} onClick={() => void submit()}>
              {other ? answer.text ? "Ask in original conversation" : "Get opinion" : "Ask"}
            </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </>;
}
