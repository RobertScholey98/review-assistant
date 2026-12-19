import { useContext, type ReactNode } from "react";
import { History, Reply } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { AnswerReferences } from "./AnswerReferences";
import type { CoordinatedRequest } from "../../core/coordination/types";
import type { Delivered, Origin } from "../../core/learning/types";
import type { ChainEntry, ChainView, ListedChain, ReviewSession, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { localTimestamp } from "../time";
import { HistoryButton } from "../history/History";
import { LearnIntegration } from "../learning/integration";
import { agentLabel, providerName } from "../progress/labels";
import { commentLabel } from "../progress/work";
import { comparisonLabel, replyImpact, replyPatches, replyRequests, sharedRequests } from "./evidence";

export function ReplySession({ session }: { session: ReviewSession }) {
  const { onSession } = useContext(LearnIntegration);
  if (!session.agent) return null;
  const provider = providerName(session.agent.provider);
  if (!onSession) return <span>{provider}</span>;
  const description = "Open in Activity · " + agentLabel(session.agent);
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

export function OriginLabel({ origin, chain, label }: { origin?: Origin; chain?: ListedChain | ChainView; label?: ReactNode }) {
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
    const impact = <span data-reply-impact>{chain.ask?.clarification?.reply === entry.seq ? "Read-only · No change requested" : "No code changes"}</span>;
    return <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-fg-muted">
      {source ? <AnswerSource source={source} git={review.git} impact={impact} /> :
        <>{impact}<span>Answer revision unavailable</span></>}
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
      const shared = sharedRequests(review, sha, requests);
      return <div key={sha} data-changed-in={sha} className="flex min-w-0 scroll-mb-10 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
        {shared.length > 0 && <span data-shared-fix>Same commit as {shared.join(", ")}</span>}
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
