import { useContext, useState, type ReactNode } from "react";
import { History, Reply } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { AnswerReferences } from "./AnswerReferences";
import type { CoordinatedRequest } from "../../core/coordination/types";
import type { Delivered, Origin } from "../../core/learning/types";
import type { ChainEntry, ChainView, ListedChain, ReviewSession, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { localTimestamp } from "../time";
import { LearnIntegration } from "../learning/integration";
import { agentLabel, providerName } from "../progress/labels";
import { commentLabel } from "../progress/work";
import { ChangeEvidence, PatchButton, reviewPath } from "./ChangeEvidence";
import { comparisonLabel, replyImpact, replyPatches, replyRequests, sharedRequests } from "./evidence";

const summaryClass = "cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring";

export function ReplySession({ session }: { session: ReviewSession }) {
  const { onSession } = useContext(LearnIntegration);
  if (!session.agent) return null;
  const provider = providerName(session.agent.provider);
  if (!onSession) return <span>{provider}</span>;
  const writer = session.role === "writer" || session.role === "fix";
  const description = (writer ? "Writer details · " : "Answer details · ") + agentLabel(session.agent);
  return <Hint label={description} side="top">
    <Button type="button" size="icon-xs" variant="ghost"
      data-reply-session={session.key} data-reply-provider={session.agent.provider} aria-label={description}
      onClick={() => onSession(session.key)}>
      <History aria-hidden />
    </Button>
  </Hint>;
}

/** Keep the source question one keystroke away without repeating it in the next line. */
export function DirectQuestion({ question, chain }: { question: ChainEntry; chain?: number }) {
  const words = question.text.replace(/\s+/g, " ").trim();
  const label = "Back to “" + (words.length > 100 ? words.slice(0, 99) + "…" : words) + "”";
  return <Hint label={label} side="top">
    <Button type="button" variant="ghost" size="icon-xs" aria-label={label} data-answer-to={question.seq} data-question-back
      onClick={e => {
        const target = chain === undefined
          ? e.currentTarget.closest("ol")?.querySelector<HTMLElement>(`[data-message-entry="${question.seq}"]`)
          : e.currentTarget.closest("[role=log]")?.querySelector<HTMLElement>(`[data-chain-seq="${chain}-${question.seq}"]`);
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "center" });
      }}><Reply aria-hidden /></Button>
  </Hint>;
}

export function OriginLabel({ origin, chain, label, children }: { origin?: Origin; chain?: ListedChain | ChainView; label?: ReactNode; children?: ReactNode }) {
  if (!origin?.tip && !chain) return null;
  return <details className="min-w-0 wrap-anywhere" data-origin={origin?.tip}>
    <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
      {label ?? (chain ? "Details" : "Origin")}
    </summary>
    <div className="grid min-w-0 gap-1 py-1">
      {chain && <span className="font-medium text-fg">Comment {chain.n}</span>}
      {origin?.tip && <span>{origin.exact ? "Started on " : "Recorded on "}<span className="font-mono">{origin.tip}</span></span>}
      {origin?.base && <span>Base <span className="font-mono">{origin.base}</span></span>}
      {chain?.entries.map(entry => <div key={entry.seq}>
        Entry {entry.seq}{entry.kind === "request" && entry.round !== null && " · Round " + entry.round}
        {" · "}<time dateTime={entry.at}>{localTimestamp(entry.at, "second")}</time>
      </div>)}
      {children}
    </div>
  </details>;
}

export function AnswerSource({ source, git, impact }: { source: Delivered; git: ReviewView["git"]; impact?: ReactNode }) {
  const comparison = comparisonLabel(source, git);
  const summary = comparison.split(" · ")[0];
  return <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-fg-muted wrap-anywhere" data-answer-on={source.tip}>
    <details className="min-w-0" data-answer-revision>
      <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
        {impact ?? summary}
        {impact && comparison !== "Latest revision" && " · " + summary}
      </summary>
      <span>Answered on <span className="font-mono text-fg">{source.tip}</span> · Base <span className="font-mono">{source.base}</span></span>
      {(impact || comparison.includes(" · ")) && <span className="block">{comparison}</span>}
    </details>
    {source.partial && <span className="text-warning" data-answer-partial>Partial context · Some code was unavailable</span>}
  </div>;
}

export function RequestRevision({ request }: { request: CoordinatedRequest }) {
  const { basis } = request;
  return <div>
    {commentLabel(request)}{basis && <> · {basis.exact ? "Requested on" : "Estimated revision"} <span className="font-mono">{basis.head}</span></>}
  </div>;
}

/** The changed lines open in place. Commit identities stay one level further in. */
function ReplyPatch({ review, api, refresh, sha, paths, requests }: {
  review: ReviewView; api?: Api; refresh?: () => void; sha: string; paths: ReadonlySet<string>; requests: readonly CoordinatedRequest[];
}) {
  const [open, setOpen] = useState(false);
  const patch = { sha, files: [...paths] };
  const path = reviewPath(review, patch.files);
  const shared = sharedRequests(review, sha, requests);
  return <div data-changed-in={sha} className="flex w-full min-w-0 scroll-mb-10 flex-wrap items-center gap-x-2 gap-y-1">
    {shared.length > 0 && <span data-shared-fix>Same commit as {shared.join(", ")}</span>}
    <details className="min-w-0 wrap-anywhere open:w-full" data-change-details
      onToggle={e => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
      <summary className={summaryClass}>{path ?? "Commit"}{paths.size > 1 && " +" + (paths.size - 1)}</summary>
      <div className="grid min-w-0 gap-1.5 py-1">
        {open && api?.history && <ChangeEvidence review={review} api={api} patches={[patch]} plain={patch.files.length === 1} />}
        <details className="min-w-0" data-writer-details>
          <summary className={summaryClass}>Writer details</summary>
          {requests.filter(r => r.commits.includes(sha)).map(r => <RequestRevision key={r.seq} request={r} />)}
          <div>Commit <span className="font-mono">{sha}</span></div>
          {patch.files.filter(file => file !== path).map(file => <div key={file} className="font-mono">{file}</div>)}
        </details>
      </div>
    </details>
    <PatchButton review={review} api={api} patch={patch} refresh={refresh} />
  </div>;
}

export function ReplyEvidence({ review, chain, entry, api, refresh, decided = false, asking = false }: {
  review: ReviewView; chain: ListedChain | ChainView; entry: ChainEntry; api?: Api; refresh?: () => void;
  /** The change is up for a decision beside this reply, which shows the same evidence. */
  decided?: boolean;
  /** The reply already says that it needs an answer. */
  asking?: boolean;
}) {
  if (entry.kind !== "reply") return null;
  if (entry.by.kind === "ask") {
    const source = chain.ask?.sources?.[entry.seq];
    const impact = <span data-reply-impact>{chain.ask?.clarification?.reply === entry.seq ? "Read-only · No change requested" : "No code changes"}</span>;
    return <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-fg-muted">
      {source ? <AnswerSource source={source} git={review.git} impact={impact} /> :
        <>{impact}<span>Answer revision unavailable</span></>}
      {source?.citations?.length ? <AnswerReferences source={source} git={review.git} /> : null}
    </div>;
  }
  const requests = replyRequests(review, chain.n, entry);
  const withoutPatch = requests.filter(r => r.basis && !r.commits.length);
  return <div className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
    <span data-reply-impact className={asking ? "sr-only" : undefined}>{replyImpact(requests)}</span>
    {withoutPatch.length > 0 && <details className="min-w-0 wrap-anywhere">
      <summary className={summaryClass}>Writer details</summary>
      {withoutPatch.map(r => <RequestRevision key={r.seq} request={r} />)}
    </details>}
    {!decided && [...replyPatches(review, chain.n, entry)].map(([sha, paths]) =>
      <ReplyPatch key={sha} review={review} api={api} refresh={refresh} sha={sha} paths={paths} requests={requests} />)}
  </div>;
}
