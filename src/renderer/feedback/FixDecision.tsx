import { Check, CircleCheck, Reply } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Truncate } from "@/components/ui/truncate";
import { cn } from "cn";
import type { FixPreview } from "../../core/decisions/fixTypes";
import type { ChainN, ChainView } from "../../core/types";
import { chainName, draftKey } from "../chainPage";
import { HistoryButton } from "../history/History";
import { fixForReply, matchesPreview } from "../navigation/handback";
import { Prose } from "../page";
import { focused } from "../panes/windows";
import { commentLabel } from "../progress/work";
import type { Chains } from "./chainActions";
import { ChangeEvidence, PatchButton, reviewPath, type Patch } from "./ChangeEvidence";
import { useAccess } from "./Composer";
import { blockingComment, privateProblem } from "./conversation";
import { RequestRevision } from "./EvidenceLabel";
import { replyPatches, replyRequests } from "./evidence";
import { fixPreviewOffset } from "./position";

/** The reply whose change is up for a decision, or was approved here and is still open. */
export function decisionSeq(chains: Pick<Chains, "kept" | "returned" | "settled" | "host">, chain: ChainView): number | undefined {
  if (chains.settled) return;
  if (chain.state === "approved") return chains.kept?.chain === chain.n ? chains.kept.seq : undefined;
  const work = chains.returned.get(chain.n);
  // The review can confirm approval one render before the item catches
  // up. Keep this exact panel mounted through that refresh so focus and
  // scroll don't fall back to a collapsed thread.
  if (!work && chains.kept?.chain === chain.n && chain.entries.at(-1)?.seq === chains.kept.seq &&
      chains.host.review.itemChains.some(c => c.n === chain.n && c.state === "approved")) return chains.kept.seq;
  if (work?.kind !== "fix") return;
  // A late reply to an earlier request keeps its own patch link. Its
  // evidence cannot decide a newer request in this conversation.
  if (chain.entries.some(e => e.kind === "request" && e.seq > work.request.seq)) return;
  return work.request.replySeq ?? undefined;
}

/**
 * Approve exactly what the preview showed. The evidence is kept first, since
 * the review can refresh before this answer lands. A refusal needs a new
 * preview, never the same token again.
 */
export async function approveChange({ host, keep }: Pick<Chains, "host" | "keep">, n: ChainN, seq: number, preview: FixPreview): Promise<string | null> {
  keep?.({ chain: n, seq });
  const problem = await host.tell({ kind: "approve_chain", chain: n, fix: preview.token });
  if (problem) {
    keep?.(null);
    host.refresh();
    return privateProblem(problem);
  }
  host.say("Change approved. Conversation resolved.");
  return null;
}

/** Take the caret to the one composer of this conversation. This never submits. */
function openComposer(from: HTMLElement, n: ChainN) {
  const words = from.closest("[data-chain-card]")?.querySelector<HTMLElement>("[data-chain-words]");
  if (words) {
    words.focus({ preventScroll: true });
    words.scrollIntoView({ block: "nearest" });
    return;
  }
  from.closest("[data-comments-list]")?.querySelector<HTMLElement>(`[data-chain-card="${n}"] [data-chain-reply]`)?.click();
}

const summaryClass = "cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring";

/**
 * The request, the lines that changed for it and the decision, in that order.
 * Approving needs a fresh preview and its exact token. A change the service
 * can't credit to one request offers the same evidence without an approval.
 * Resolving the conversation stays a separate action.
 */
export function FixDecision({ chains, chain, inline }: { chains: Chains; chain: ChainView; inline: boolean }) {
  const { api, review, refresh } = chains.host;
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<FixPreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"check" | "approve" | "resolve" | null>(null);
  const { select } = useAccess(chains.drafts, draftKey({ kind: "chain", n: chain.n }));
  const id = useId();
  const decision = useRef<HTMLDivElement>(null);
  const startedAt = useRef<number | undefined>(undefined);
  const turn = useRef(0);
  const seq = decisionSeq(chains, chain);

  // The evidence and the preview arrive separately. Follow both, unless the
  // reader has scrolled or moved on since they asked.
  const reveal = () => {
    const panel = decision.current;
    const pane = panel?.closest<HTMLElement>("[data-page-scroll]");
    if (!pane || !panel || !panel.contains(focused(panel)) || pane.scrollTop !== startedAt.current) return;
    const reply = panel.closest("[role=log]")?.querySelector(`[data-chain-seq="${chain.n}-${seq}"]`);
    pane.scrollTop += fixPreviewOffset(pane.getBoundingClientRect(), panel.getBoundingClientRect(), reply?.getBoundingClientRect());
    startedAt.current = pane.scrollTop;
  };
  useLayoutEffect(() => { if (preview || chain.state === "approved") reveal(); }, [preview, chain.state]);

  const entry = chain.entries.find(e => e.seq === seq);
  if (seq === undefined || !entry) return null;
  const work = chains.returned.get(chain.n);
  const approved = chain.state === "approved";
  const several = (chain.parts?.filter(part => part.state === "open").length ?? 0) > 1;
  const exact = !approved && fixForReply(review, chain, work);
  const requests = replyRequests(review, chain.n, entry);
  const request = work?.request ?? requests[0];
  const current = exact && preview && work && matchesPreview(review, chain, preview, work) ? preview : undefined;
  const recorded: Patch[] = [...replyPatches(review, chain.n, entry)].map(([sha, files]) => ({ sha, files: [...files] }));
  const patches: readonly Patch[] = current?.commits ?? recorded;
  const blocker = current && blockingComment(current, review);
  const latest = current?.later?.at(-1);
  const inReview = (path: string) => review.files.some(file => file.path === path);
  const latestPath = latest?.files.find(inReview);
  const historyPath = latestPath ?? reviewPath(review, patches.flatMap(p => p.files));
  const followUp = chain.entries.some(e => e.kind === "request" && request && e.seq < request.seq);
  const shown = open || approved;

  const check = async () => {
    const asked = ++turn.current;
    startedAt.current = decision.current?.closest("[data-page-scroll]")?.scrollTop;
    setOpen(true);
    setError("");
    setPreview(null);
    if (!exact) return;
    setBusy("check");
    const result = await api.fixPreview(review.review.id, chain.n);
    if (turn.current !== asked) return;
    if (result.ok) setPreview(result.data);
    else setError(privateProblem(result.error.message));
    setBusy(null);
  };
  const hide = () => {
    turn.current++;
    setOpen(false);
    setPreview(null);
    setError("");
    setBusy(null);
  };
  const approve = async () => {
    if (!current || current.blocked || busy) return;
    // The button goes once the change is approved. The panel stays.
    decision.current?.focus({ preventScroll: true });
    startedAt.current = decision.current?.closest("[data-page-scroll]")?.scrollTop;
    setBusy("approve");
    setError(await approveChange(chains, chain.n, seq, current) ?? "");
    setPreview(null);
    setBusy(null);
  };
  const resolve = async () => {
    decision.current?.focus({ preventScroll: true });
    setError("");
    setBusy("resolve");
    await chains.approve(chain, message => setError(privateProblem(message)));
    setBusy(null);
  };
  const askAgain = (from: HTMLElement) => {
    // Never redirect words that were already written for someone else.
    if (!chains.drafts.get(draftKey({ kind: "chain", n: chain.n }))?.trim()) select("change");
    openComposer(from, chain.n);
  };
  const again = review.ownership !== "peer" && <Button type="button" size="xs" variant="ghost" disabled={busy === "approve" || busy === "resolve"}
    data-ask-change onClick={e => askAgain(e.currentTarget)}>Ask for a change</Button>;

  return <div ref={decision} tabIndex={-1} role="group" aria-label={"Change for " + (request ? commentLabel(request) : chainName(chain))}
    className={cn("grid min-w-0 max-w-full gap-2 rounded-sm text-sm wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring", shown && "w-full")}
    data-fix-decision={chain.n}>
    {approved ? <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-medium text-success" data-fix-approved>
      <CircleCheck aria-hidden className="size-4 shrink-0" />Change approved
      <span className="font-normal text-fg-muted">· Request closed</span>
    </p> : <Button type="button" size="xs" variant={open ? "ghost" : "accent"} className="justify-self-start"
      aria-expanded={open} aria-controls={open ? id : undefined} disabled={busy === "approve" || busy === "resolve"}
      {...(exact ? { "data-preview-fix": true } : { "data-check-change": true })}
      onClick={() => open ? hide() : void check()}>{open ? "Hide change" : "Check change"}</Button>}
    {shown && <div id={id} className="grid min-w-0 gap-2">
      {request && <blockquote className="line-clamp-3 border-l-2 border-border pl-2 text-fg-muted" data-fix-request>
        <span className="font-medium">{followUp ? "You replied" : "You asked"} · </span><Prose text={current?.request?.quote ?? request.text} />
      </blockquote>}
      <ChangeEvidence review={review} api={api} patches={patches} onShown={reveal} />
      {!approved && exact && <>
        {busy === "check" && <p role="status" className="flex items-center gap-1.5 text-xs text-fg-muted">
          <Spinner aria-hidden className="size-3" />Checking for later changes…</p>}
        {preview && !current && <p role="status" className="text-warning">The comparison changed. Check again before approving.</p>}
        {latest && <div className="grid min-w-0 justify-items-start gap-1" data-fix-later>
          <p className="font-medium text-warning">Code changed again after this fix</p>
          <p>{latest.subject}</p>
          {latestPath && <HistoryButton label="View later change" path={latestPath} commit={latest.sha} api={api} review={review.review.id} onSaved={refresh} />}
        </div>}
        {blocker && chains.host.showComment && <Button type="button" variant="ghost" size="choice" data-open-blocker={blocker.n}
          onClick={() => chains.host.showComment?.(blocker.n)}>
          <Reply aria-hidden />
          <Truncate>{`Open Comment ${blocker.n} · ${blocker.entries.findLast(e => e.kind !== "reply")?.text ?? "View conversation"}`}</Truncate>
        </Button>}
      </>}
      {error && <p role="alert" className="text-danger" data-fix-error>{error}</p>}
      {!approved && <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {current ? <Button type="button" size="xs" variant="accent" disabled={busy !== null || !!current.blocked}
          aria-describedby={id + "-effect"} data-accept-fix onClick={() => void approve()}>
          <Check aria-hidden />{busy === "approve" ? "Approving…" : "Approve change"}
        </Button> : exact ? busy !== "check" && <Button type="button" size="xs" variant="accent" data-check-again
          onClick={() => {
            decision.current?.focus({ preventScroll: true });
            void check();
          }}>Check again</Button>
          : inline && !several && <Button type="button" size="xs" variant="outline" disabled={busy !== null} aria-describedby={id + "-effect"}
            data-resolve-change onClick={() => void resolve()}>
            <Check aria-hidden />{busy === "resolve" ? "Resolving…" : "Resolve"}
          </Button>}
        {again}
      </div>}
      {current && <p id={id + "-effect"} data-fix-restore={current.restore.kind} className="text-xs text-fg-muted">
        {current.blocked ? privateProblem(current.blocked) : current.restore.kind === "restore"
          ? "Closes your request and restores your item approval if the checks still pass."
          : "Closes your request only. " + privateProblem(current.restore.reason)}
      </p>}
      {!approved && !exact && <p id={id + "-effect"} className="text-xs text-fg-muted" data-fix-separate>
        {several ? "Resolve each request separately." : "Resolving closes this conversation."}{chain.anchor.kind !== "review" && " It doesn’t approve the item."}
      </p>}
      <details className="min-w-0 text-xs text-fg-muted" data-writer-details>
        <summary className={summaryClass}>Writer details</summary>
        <div className="grid min-w-0 gap-1.5 py-1">
          {requests.map(r => <RequestRevision key={r.seq} request={r} />)}
          {patches.map(patch => <div key={patch.sha} className="grid min-w-0 justify-items-start gap-0.5" data-fix-commit={patch.sha} data-changed-in={patch.sha}>
            {patch.subject && <span className="text-fg">{patch.subject}</span>}
            <span>Commit <span className="font-mono">{patch.sha}</span></span>
            <PatchButton review={review} api={api} patch={patch} refresh={refresh} />
          </div>)}
          {!!current?.later?.length && <div className="grid min-w-0 gap-0.5">
            <span className="font-medium">Later changes · {current.later.length}</span>
            {current.later.map(commit => <div key={commit.sha} className="grid min-w-0 gap-0.5">
              <span>{commit.subject} · <span className="font-mono">{commit.sha}</span></span>
              {commit.files.map(path => <span key={path} className="font-mono">{path}</span>)}
            </div>)}
          </div>}
          {historyPath && <div className="flex min-w-0 flex-wrap items-center gap-x-1">
            <HistoryButton label="File history" path={historyPath} api={api} review={review.review.id} onSaved={refresh} />
            <span className="font-mono">{historyPath}</span>
          </div>}
        </div>
      </details>
    </div>}
  </div>;
}
