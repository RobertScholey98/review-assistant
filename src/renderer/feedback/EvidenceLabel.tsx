import { useContext } from "react";
import { ArrowUpRight, Reply } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { AnswerReferences } from "./AnswerReferences";
import type { CoordinatedRequest } from "../../core/coordination/types";
import type { Delivered, Origin } from "../../core/learning/types";
import type { ChainEntry, ChainView, ListedChain, ReviewSession, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { HistoryButton } from "../history/History";
import { LearnIntegration } from "../learning/integration";
import { agentLabel, providerName } from "../progress/labels";
import { commentLabel } from "../progress/work";
import { comparisonLabel, replyImpact, replyPatches, replyRequests } from "./evidence";

export function ReplySession({ session }: { session: ReviewSession }) {
  const { onSession } = useContext(LearnIntegration);
  if (!session.agent) return null;
  const provider = providerName(session.agent.provider);
  if (!onSession) return <span>{provider}</span>;
  const description = "Open in Activity · " + agentLabel(session.agent);
  return <Hint label={description} side="top">
    <button type="button" className="inline-flex min-h-5 items-center gap-0.5 rounded-sm text-xs text-fg-muted hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      data-reply-session={session.key} data-reply-provider={session.agent.provider} aria-label={description}
      onClick={() => onSession(session.key)}>
      {provider}<ArrowUpRight aria-hidden className="size-3" />
    </button>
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

export function OriginLabel({ origin }: { origin?: Origin }) {
  if (!origin?.tip) return null;
  const label = origin.exact ? "Started on " : "Recorded on ";
  return <details className="min-w-0 wrap-anywhere" data-origin={origin.tip}>
    <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">Origin</summary>
    {label}<span className="font-mono">{origin.tip}</span>
  </details>;
}

export function AnswerSource({ source, git }: { source: Delivered; git: ReviewView["git"] }) {
  const comparison = comparisonLabel(source, git);
  return <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-fg-muted wrap-anywhere" data-answer-on={source.tip}>
    <details className="min-w-0" data-answer-revision>
      <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
        {comparison.split(" · ")[0]}
      </summary>
      <span>Answered on <span className="font-mono text-fg">{source.tip}</span> · Base <span className="font-mono">{source.base}</span></span>
      {comparison.includes(" · ") && <span className="block">{comparison}</span>}
    </details>
    {source.partial && <span className="text-warning" data-answer-partial>Partial context · Some code was unavailable</span>}
  </div>;
}

function RequestRevision({ request }: { request: CoordinatedRequest }) {
  const { basis } = request;
  return <div>
    {commentLabel(request)}{basis && <> · {basis.exact ? "Requested on" : "Estimated revision"} <span className="font-mono">{basis.head}</span></>}
  </div>;
}

export function ReplyEvidence({ review, chain, entry, api, refresh }: {
  review: ReviewView; chain: ListedChain | ChainView; entry: ChainEntry; api?: Api; refresh?: () => void;
}) {
  if (entry.kind !== "reply" || !(review.privateRuntime || review.ownership === "peer")) return null;
  if (entry.by.kind === "ask") {
    const source = chain.ask?.sources?.[entry.seq];
    return <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-fg-muted">
      <span data-reply-impact>{chain.ask?.clarification?.reply === entry.seq ? "Read-only · No change requested" : "No code changes"}</span>
      {source ? <AnswerSource source={source} git={review.git} /> :
        <span>Answer revision unavailable</span>}
      {source?.citations?.length ? <AnswerReferences source={source} git={review.git} /> : null}
    </div>;
  }
  const requests = replyRequests(review, chain.n, entry);
  const withoutPatch = requests.filter(r => r.basis && !r.commits.length);
  return <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
    <span data-reply-impact>{replyImpact(requests)}</span>
    {withoutPatch.length > 0 && <details className="min-w-0 wrap-anywhere">
      <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">Request revision</summary>
      {withoutPatch.map(r => <RequestRevision key={r.seq} request={r} />)}
    </details>}
    {[...replyPatches(review, chain.n, entry)].map(([sha, paths]) => {
      // History opens on a path in the comparison and offers every file of this commit.
      const path = [...paths].find((p) => review.files.some((file) => file.path === p)) ?? [...paths][0];
      return <div key={sha} data-changed-in={sha} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
        <details className="min-w-0 wrap-anywhere">
          <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            {path ?? "Commit"}{paths.size > 1 && " +" + (paths.size - 1)}
          </summary>
          {requests.filter(r => r.commits.includes(sha)).map(r => <RequestRevision key={r.seq} request={r} />)}
          <div>Commit <span className="font-mono">{sha}</span></div>
          {[...paths].filter(file => file !== path).map(file => <div key={file} className="font-mono">{file}</div>)}
        </details>
        {path && api?.history ? <HistoryButton label={"View patch · " + paths.size + (paths.size === 1 ? " file" : " files")}
          path={path} commit={sha} api={api} review={review.review.id} onSaved={refresh} /> : <span>Patch unavailable</span>}
      </div>;
    })}
  </div>;
}
