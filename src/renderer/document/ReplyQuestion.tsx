import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ModelPicker } from "../planning/ModelPicker";
import { useAdvice } from "./advice";
import type { Advice } from "../../core/reading";
import type { AgentChoice, ChainN, ReviewView } from "../../core/types";
import type { Api } from "../api";

export function ReplyQuestion({api,review,chain,entry,quote,refresh}: {
  api:Api; review:ReviewView; chain:ChainN; entry:number; quote:string; refresh:()=>void;
}) {
  const [selected,select] = useState("");
  const [question,write] = useState("");
  const [sending,send] = useState(false);
  const [error,fail] = useState("");
  const [other,choose] = useState<AgentChoice>();
  const [request,ask] = useState<Advice>();
  const answer = useAdvice(api,review,request);
  const id = review.review.id;
  const open = (from: HTMLElement) => {
    const selection = document.getSelection();
    const source = from.closest("[data-chain-seq]");
    const text = selection && source?.contains(selection.anchorNode) && source.contains(selection.focusNode) ? selection.toString().trim() : "";
    select((text && quote.includes(text) ? text : quote).slice(0,1500));
  };
  const close = () => {select(""); choose(undefined); ask(undefined); fail("");};
  const submit = async () => {
    if (!question.trim() || sending) return;
    if (other && !request) {
      const origin = [...review.chains,...review.itemChains].find(c => c.n === chain)?.anchor;
      ask({kind:"opinion", text:question.trim(),provider:other.provider,model:other.model,
        file:origin?.kind === "diff" ? origin.diff.file : undefined});
      return;
    }
    send(true);
    try {
      const text = ["Regarding reply " + entry + ":", ...selected.split("\n").map(line=>"> "+line),
        question.trim(), ...(answer.text ? ["An independent reviewer said:", ...answer.text.split("\n").map(line=>"> "+line), "What do you think?"] : [])].join("\n");
      const r = await api.converse(id,{chain,text,access:"read-only"});
      if (!r.ok) {fail(r.error.message); return;}
      write(""); close(); refresh();
    } finally {send(false);}
  };
  if (review.review.settledAt) return null;
  return <>
    <Button size="xs" variant="ghost" data-ask-reply={entry} onMouseDown={e=>e.preventDefault()} onClick={e=>open(e.currentTarget)}>Ask about this</Button>
    {!!selected && <Dialog open onOpenChange={next=>{if (!next && !sending) close();}}>
      <DialogContent size="form" data-no-dive data-reply-question>
        <DialogHeader heading={other ? "Second opinion" : "Ask about this reply"} />
        <DialogBody>
          <DialogDescription>{other ? "This reader gets the committed files and your question. The original reply stays out of its prompt." : "Read-only. The answer stays in this conversation. Future change requests here include this discussion."}</DialogDescription>
          {!other && <blockquote className="my-3 max-h-shot overflow-auto border-l-2 border-border pl-3 text-sm text-fg-muted wrap-anywhere">{selected}</blockquote>}
          <Textarea className="my-3" value={question} aria-label="Question" maxLength={2500} disabled={sending || !!request} onChange={e=>write(e.target.value)} placeholder={other?"Describe the decision you’d like independently assessed…":"What would you like to understand?"} />
          {other && <ModelPicker read={api.models} scope="review" agent={other} choose={choose} disabled={!!request} />}
          {answer.busy && <p role="status" className="mt-2 text-sm text-fg-muted">Reading the committed source…</p>}
          {answer.text && <p className="mt-3 text-base whitespace-pre-wrap wrap-anywhere">{answer.text}</p>}
          {(error || answer.error) && <p role="alert" className="text-warning wrap-anywhere">{error || answer.error}</p>}
        </DialogBody>
        <DialogFooter>
          {!other && <Button size="xs" variant="ghost" onClick={()=>choose(review.agent?.provider === "codex" ?
            {provider:"claudeAgent",model:"claude-sonnet-5-5",effort:"low",access:"read-only"} :
            {provider:"codex",model:"gpt-6.1-terra",effort:"low",access:"read-only"})}>Second opinion</Button>}
          <Button variant="ghost" onClick={close} disabled={sending}>Close</Button>
          <Button variant="accent" disabled={sending || !question.trim() || (!!request && !answer.text)} onClick={()=>void submit()}>
            {other ? answer.text ? "Ask in original conversation" : "Get opinion" : "Ask"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </>;
}
