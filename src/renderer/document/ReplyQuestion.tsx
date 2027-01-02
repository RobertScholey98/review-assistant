import { LockKeyhole, MessageCircleQuestion } from "lucide-react";
import { useContext, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "cn";
import { composerField, composerSurface } from "../feedback/Composer";
import { sendingOf, type Sending } from "../feedback/conversation";
import { opinionFor, requestOpinion, subscribeOpinions } from "../feedback/opinion";
import { Prose } from "../page";
import { ModelPicker, ModelPreferences } from "../planning/ModelPicker";
import { providerCache } from "../planning/providerCache";
import { preferredModel } from "../../core/prefs";
import { displayModel, effortLabel } from "../planning/modelCatalog";
import { providerName } from "../progress/labels";
import { sendOnChord } from "../sendOnChord";
import { notMade, useUnsaved } from "../closing";
import { madeNotice, type Notice } from "../notice";
import type { AgentChoice, ChainN, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { viewOf } from "../panes/windows";

export function ReplyQuestion({ api, review, chain, entry, identity, quote, label = "Original reply", requestLabel, refresh, showNotice, savedOnly = false, compact = false }: {
  api: Api; review: ReviewView; chain: ChainN; entry: number; identity: string; quote: string; label?: string; requestLabel?: string; refresh: () => void;
  /** The review's notices, for a question the server took and could not answer with. The dialog closes over it as over any other. */
  showNotice?: (notice: Notice) => void;
  savedOnly?: boolean;
  compact?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const [selected, select] = useState("");
  const [question, write] = useState("");
  const [sending, send] = useState(false);
  // The send the question last went out as, kept until it is answered, so the same question asked again is the same one.
  const [sent, keep] = useState<Sending>();
  const [error, fail] = useState("");
  const [other, choose] = useState<AgentChoice>();
  const settings = useContext(ModelPreferences)?.settings;
  const [comparing, compare] = useState(false);
  const saved = useSyncExternalStore(subscribeOpinions, () => opinionFor(identity), () => undefined);
  const result = comparing ? saved : undefined;
  const agent = result?.agent ?? other;
  const reader = review.agent ? providerName(review.agent.provider) : "Review";
  const readOnly = savedOnly || !!review.review.settledAt;
  // The question outlives the dialog, so it counts while the dialog is closed too. One a second reader was given has been
  // asked, and one in a review that takes no more questions can't be reached again.
  const kept = question.trim();
  useUnsaved(!readOnly && kept !== "" && !(saved && saved.state !== "failed" && saved.question === kept));
  const open = (from: HTMLButtonElement, resume = false) => {
    const selection = viewOf(from).getSelection();
    const source = from.closest("[data-chain-seq]")?.querySelector("[data-chain-text]");
    const text = selection && source?.contains(selection.anchorNode) && source.contains(selection.focusNode) ? selection.toString().trim() : "";
    // A selection can cross Markdown delimiters missing from the rendered text.
    // Both endpoints must be inside this exact reply.
    select((text || quote).slice(0, 1500));
    compare(resume);
    trigger.current = from;
    from.focus({ preventScroll: true });
  };
  const close = () => { select(""); choose(undefined); compare(false); fail(""); };
  const mode = (next: "original" | "independent") => {
    fail("");
    const provider = review.agent?.provider === "codex" ? "claudeAgent" : "codex";
    const list = api.models && providerCache(api.models).snapshot().catalog?.providers.find(p => p.provider === provider);
    choose(next === "original" ? undefined : { ...preferredModel(settings, provider, list), access: "read-only" });
    field.current?.focus();
  };
  const words = result?.question ?? question.trim();
  const excerpt = result?.quote ?? selected;
  const disabled = sending || !words || (result ? result.state !== "ready" : !!agent && saved?.state === "reading");
  const submit = async () => {
    if (disabled) return;
    fail("");
    if (agent && !result) {
      dismiss.current?.focus({ preventScroll: true });
      const origin = [...review.chains, ...review.itemChains].find(c => c.n === chain)?.anchor;
      compare(true);
      void requestOpinion(api, review.review.id, identity, { question: words, quote: selected, agent },
        origin?.kind === "diff" ? origin.diff.file : undefined);
      return;
    }
    // Sharing the comparison requires its own explicit action. No submit chord on the read-only view.
    if (result) dismiss.current?.focus({ preventScroll: true });
    else field.current?.focus({ preventScroll: true });
    send(true);
    try {
      const text = ["Regarding reply " + entry + ":", ...excerpt.split("\n").map(line => "> " + line),
        words, ...(result?.state === "ready" ? ["An independent reviewer said:", ...result.text.split("\n").map(line => "> " + line), "What do you think?"] : [])].join("\n");
      const asked = sendingOf(sent, text, "read-only");
      keep(asked);
      const r = await api.converse(review.review.id, { chain, text, access: "read-only", operation: asked.operation });
      const refused = notMade(r);
      if (refused) {
        // A refusal of the question as it stands is an answer, so asking it again is a new question.
        if (refused.code === "invalid_action") keep(undefined);
        fail(refused.message);
        return;
      }
      keep(undefined);
      if (!r.ok) showNotice?.(madeNotice(r.error, review.review.id));
      if (!result || question.trim() === words) write("");
      close();
      refresh();
    } finally { send(false); }
  };
  if (readOnly && !saved) return null;
  const action = api.advice ? "Ask about this reply or get a second opinion" : "Ask about this reply";
  const savedLabel = saved?.state === "reading" ? "Reading…" : saved?.state === "failed" ? "Opinion unavailable" : saved?.state === "unread" ? "Opinion asked" : "View opinion";
  return <>
    {!readOnly && <Hint side="top" label={action} hoverOnly={!compact}>
      <Button size={compact ? "icon-xs" : "xs"} variant="ghost" data-ask-reply={entry} aria-label={action}
        aria-haspopup="dialog" onMouseDown={e => e.preventDefault()} onClick={e => open(e.currentTarget)}>
        <MessageCircleQuestion aria-hidden />{!compact && "Ask"}
      </Button>
    </Hint>}
    {saved && <Button size="xs" variant="outline" data-view-opinion={entry} aria-haspopup="dialog"
      aria-label={`${savedLabel} · Private · Comment ${chain}, reply ${entry}`} onClick={e => open(e.currentTarget, true)}>
      <LockKeyhole aria-hidden />{savedLabel}{savedOnly && " · Reply " + entry}
    </Button>}
    {!!selected && <Dialog open onOpenChange={next => { if (!next && !sending) close(); }}>
      <DialogContent size="form" data-no-dive data-reply-question initialFocus={result ? dismiss : field} finalFocus={trigger}>
        <DialogHeader heading={result ? "Second opinion" : "Ask about this reply"} />
        <DialogBody>
          <div className="grid min-w-0 gap-1 rounded-lg bg-muted px-3 py-2" data-original-reply>
            <h3 className="text-xs font-semibold text-fg-muted">{label} · {requestLabel ?? "Comment " + chain}</h3>
            <blockquote className="max-h-shot overflow-auto whitespace-pre-wrap wrap-anywhere"><Prose text={excerpt} /></blockquote>
          </div>
          {result ? <>
            <section className="grid min-w-0 gap-1">
              <h3 className="text-xs font-semibold text-fg-muted">Your question</h3>
              <p className="max-h-shot overflow-auto whitespace-pre-wrap wrap-anywhere"><Prose text={result.question} /></p>
            </section>
            <section className="grid min-w-0 gap-1.5 border-t border-border pt-3">
              <h3 className="flex min-w-0 flex-wrap items-center gap-1 text-xs font-medium wrap-anywhere">
                <LockKeyhole className="size-3" aria-hidden />Independent opinion · {providerName(result.agent.provider)} · {displayModel(result.agent.model)} · {effortLabel(result.agent.effort)}
              </h3>
              <div className="max-h-inspector overflow-auto overscroll-contain wrap-anywhere" aria-live="polite">
                {result.state === "reading" ? <p role="status" className="flex items-center gap-2 text-sm text-fg-muted"><Spinner role="presentation" aria-hidden />Reading the committed source…</p>
                  : result.state === "failed" ? <p role="alert" className="text-warning">{result.error}</p>
                  // Asked, and no failure: the server started the reader and could not answer with the key to read it by.
                  : result.state === "unread" ? <p role="status" className="text-sm text-fg-muted">{result.note}</p>
                  : <p className="text-base/relaxed whitespace-pre-wrap"><Prose text={result.text} /></p>}
              </div>
            </section>
            <DialogDescription className="text-xs text-fg-muted">Private in this window. {result.state === "ready" && !readOnly
              ? <>Ask in original conversation shares this opinion, your question and the quote with {reader}. A later change request shares them with the writer.</>
              : "The original conversation stays unchanged."}</DialogDescription>
          </> : <div className={composerSurface}>
            <Textarea ref={field} className={cn(composerField, "max-h-path")} value={question} aria-label="Question" maxLength={2500} readOnly={sending}
              onKeyDown={e => { if (!e.nativeEvent.isComposing && !e.repeat) sendOnChord(e, () => void submit()); }}
              onChange={e => write(e.target.value)} placeholder={agent ? "What should the independent reader check?" : "What would you like to understand?"} />
            <DialogDescription className="px-1 text-xs text-fg-muted">{agent
              ? "A separate read-only session gets your question and committed source. The original reply stays here for comparison."
              : reader + " · Read-only. Your question and the quote join this conversation. A later change request shares it with the writer."}</DialogDescription>
            {api.advice && <div inert={sending} className="flex min-w-0 flex-wrap items-center gap-2">
              <Segmented fit="content" aria-label="Ask whom" options={[{ value: "original", label: "Original conversation" }, { value: "independent", label: "Second opinion" }]}
                value={agent ? "independent" : "original"} onValueChange={mode} />
              {agent && <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-fg-muted">
                Read-only · {providerName(agent.provider)} <ModelPicker read={api.models} scope="review" agent={agent} choose={choose} />
              </div>}
            </div>}
          </div>}
          {error && <p role="alert" className="text-warning wrap-anywhere">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button ref={dismiss} variant="ghost" onClick={close} disabled={sending}>Close</Button>
          {!readOnly && (result?.state === "failed" ? <Button variant="outline" onClick={() => {
            compare(false); choose(result.agent); write(result.question); select(result.quote);
            requestAnimationFrame(() => field.current?.focus());
          }}>Edit question</Button> : result?.state === "unread" ? null :
            <Button variant="accent" disabled={disabled} aria-keyshortcuts={result ? undefined : "Control+Enter Meta+Enter"} onClick={() => void submit()}>
              {result ? "Ask in original conversation" : agent ? "Get opinion" : "Ask " + reader}
            </Button>)}
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </>;
}
