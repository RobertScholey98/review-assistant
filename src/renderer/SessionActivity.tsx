import { displayModel, effortLabel } from "./planning/modelCatalog";
import { localTimestamp } from "./time";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, RefreshCw, Square, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { Dialog, DialogBody, DialogContent, DialogHeader } from "@/components/ui/dialog";
import type { SessionLast } from "../core/bridge/record";
import { lastResult, liveControls, receiptText, recentEvent, sessionProblem } from "./progress/session";
import type { SessionControl, SessionState } from "../core/bridge/session";
import type { AgentChoice, ReviewId, ReviewSession, SessionActivity, ThreadN, ThreadView } from "../core/types";
import type { Api } from "./api";
import { notMade } from "./closing";
import { madeLine } from "./notice";
import { RunApprovals } from "./planning/RunApprovals";
import { Request } from "./progress/Requests";
import { progressLabel, providerName } from "./progress/labels";

const limits: Record<SessionState["agent"]["access"], string> = {
  "read-only": "Read-only", ask: "Approval required", write: "Full access", other: "Custom access",
};

const accessNotes: Record<SessionState["agent"]["access"], string> = {
  "read-only": "This session can read files. It can’t edit them or run commands.",
  ask: "Commands and edits may need approval. Existing grants may apply.",
  write: "This session can run commands and edit files without asking.",
  other: "The provider controls access for this session. Check the runtime mode in run details.",
};

function Responses({ controls, current }: { controls: NonNullable<ReviewSession["controls"]>; current?: string }) {
  const latest = controls[0];
  if (!latest) return null;
  const uncertain = controls.filter(r => r.outcome === "unconfirmed").length;
  return <details className="min-w-0 text-xs text-fg-muted open:w-full" data-session-responses>
    <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
      {controls.some(c => c.automatic) ? "Responses" : "Your responses"} · {controls.length}
      {uncertain > 0 && <span className="text-warning"> · {uncertain} unconfirmed</span>}
    </summary>
    <p className="pt-2 text-fg-muted">{controls.length >= 32 && "Showing the latest 32. "}Check the run to see what happened after each decision.</p>
    <ol>{controls.map((row, i) =>
      <li key={i} className="grid gap-0.5 border-b border-border py-2 last:border-b-0" data-control-outcome={row.outcome}>
        {(i === 0 || row.run !== controls[i - 1]?.run) && (row.run ? <details className="mb-1 text-fg-muted">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
            {row.run === current ? "Latest run" : "Run reference"}
          </summary>
          <code className="wrap-anywhere">{row.run}</code>
        </details> : <p className="text-fg-muted">Run unavailable</p>)}
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className={row.outcome === "unconfirmed" ? "text-warning" : "font-medium"}>{receiptText(row)}</span>
          {row.kind && <span className="text-fg-muted">{row.kind.replaceAll("_", " ")}</span>}
          <time className="ml-auto text-fg-muted" dateTime={row.at}>{localTimestamp(row.at, "second")}</time>
        </div>
        {row.outcome === "unconfirmed" && <p>Delivery uncertain. Check what the session did before acting again.</p>}
      </li>
    )}</ol>
  </details>;
}

function Events({ session }: { session: SessionState }) {
  return (
    <details className="min-w-0 text-xs text-fg-muted open:w-full" data-session-events>
      <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
        Run history
      </summary>
      <p className="my-2 text-xs text-fg-muted">{session.runs.length} {session.runs.length === 1 ? "run" : "runs"} · {session.events.length} {session.events.length === 1 ? "event" : "events"}
        {" · "}Latest 10 runs and 50 events at most · {session.agent.runtimeMode}</p>
      {session.activeRun && !session.runs.some(r => r.id === session.activeRun) && <p className="py-1 text-xs">Active run <code>{session.activeRun}</code></p>}
      {session.runs.map((run) => <p key={run.id} className="py-1 text-xs">
        <code>{run.id}</code> · {run.status}{run.reroutedTo && " · Rerouted to " + run.reroutedTo}
      </p>)}
      <ol className="mt-2 grid gap-2">
        {session.events.map((event) => <li key={event.id} className="border-t border-border pt-2 text-xs">
          <p>{event.kind.replaceAll("_", " ")} · {event.status} · {localTimestamp(event.at, "second")}</p>
          <p className="font-mono text-fg-muted">{event.id}{event.run && " · " + event.run}</p>
        </li>)}
      </ol>
    </details>
  );
}

export function SavedRun({ last, controls, earlier }: { last: SessionLast; controls?: ReviewSession["controls"]; earlier?: boolean }) {
  const { run, events } = last;
  return <div className="grid min-w-0 gap-1 wrap-anywhere" data-session-last={last.state}>
    <p className="font-medium">{earlier && "Earlier status · "}{last.state === "unconfirmed" ? "We couldn’t confirm the session stopped" : lastResult(last, controls)}{run?.answered && " · Final answer recorded"}</p>
    <p className="text-xs text-fg-muted">Last confirmed · <time dateTime={last.at}>{localTimestamp(last.at)}</time>
      {last.pending > 0 && " · " + last.pending + " pending then"}
    </p>
    {last.error && <p className="text-warning">{progressLabel(last.error)}</p>}
    <details className="text-xs text-fg-muted">
      <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">Saved run details{events.length > 0 && " · " + events.length + (events.length === 1 ? " recent event" : " recent events")}</summary>
      <p className="mt-1">{localTimestamp(last.at, "second")}</p>
      {run && <p className="py-1">Run <code>{run.id}</code> · {run.outcome === "unknown" ? "Outcome unavailable" : run.status}</p>}
      {events.map((event, index) => <p key={index}>{event.kind.replaceAll("_", " ")} · {event.status} · {localTimestamp(event.at, "second")}</p>)}
    </details>
  </div>;
}

/** Keep the controls in reach even when a whole request becomes the session title. */
function SessionTitle({ title }: { title: string }) {
  const text = useRef<HTMLSpanElement>(null);
  const [expanded, expand] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el || expanded) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [title, expanded]);
  const Icon = expanded ? ChevronUp : ChevronDown;
  return <span className="flex min-w-0 items-start gap-1">
    <span ref={text} className={expanded ? "min-w-0" : "line-clamp-2 min-w-0"}>{title}</span>
    {clipped && <Button variant="ghost" size="icon-xs" aria-expanded={expanded}
      aria-label={expanded ? "Shorten session title" : "Show full session title"} onClick={() => expand(!expanded)}>
      <Icon aria-hidden />
    </Button>}
  </span>;
}

/** Keep the transcript and draft for a matching request through a failed refresh.
 * Invalidate controls on render, before the effect for a changed session runs. */
export function SessionPanel({ api, review, target, title, requested, stamp, onRefresh, origin, roleName, last, controls, approvals, onRead }: {
  approvals?: ReviewSession["approvals"];
  controls?: ReviewSession["controls"];
  last?: SessionLast; onRead?: (ok: boolean) => void; roleName?: string;
  api: Api; review: ReviewId; target: ThreadN | string; title: string; requested?: AgentChoice; stamp?: string; onRefresh?: () => void; origin?: ReactNode;
}) {
  const [refresh, reload] = useState(0);
  const [data, setData] = useState<SessionActivity>();
  const readKey = useMemo(() => ({ api, review, target, stamp, refresh }), [api, review, target, stamp, refresh]);
  const [checked, setChecked] = useState<typeof readKey>();
  const loading = checked !== readKey;
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const locked = useRef(false);
  const recorded = useRef(new Set<string>());
  const stopped = useRef<string | null>(null);
  const report = useEffectEvent((ok: boolean) => onRead?.(ok));
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Run status can stay the same while new commands and output arrive. Follow just the open
    // session. Stop on a question, a finished run or an outage, and never replay any action.
    const follow = () => {
      if (!current || locked.current) return;
      if (document.hidden) return document.addEventListener("visibilitychange", follow, { once: true });
      void read(true);
    };
    async function read(background: boolean) {
      try {
        const value = await (typeof target === "number" ? api.activity(review, target) : api.session(review, target));
        if (!current || (background && locked.current)) return;
        setFailure(value.ok ? undefined : value.error.message || "Couldn’t read the session.");
        if (value.ok) {
          setData(value.data);
          if (value.data.session?.activeRun && !value.data.thread.pendingRequestCount)
            timer = setTimeout(follow, 3500);
        }
        report(value.ok);
      } catch {
        if (!current || (background && locked.current)) return;
        setFailure("The private runtime didn’t answer.");
        report(false);
      } finally {
        if (current && !background) setChecked(readKey);
      }
    }
    void read(false);
    return () => {
      current = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", follow);
    };
  }, [api, review, target, readKey]);

  const label = (text: string) => progressLabel(text);
  const session = data?.session;
  const agent = session?.agent;
  const auto = approvals?.enabled;
  const actor = agent ? providerName(agent.provider) : "The agent";
  const model = agent?.model ?? data?.thread.model;
  const live = loading || failure ? undefined : data;
  const { run, requests } = liveControls(live, recorded.current, stopped.current);
  const latest = live?.session?.activeRun ? live.session.runs.find(r => r.id === live.session?.activeRun) : live?.session?.runs[0];
  const recent = recentEvent(live);
  const heading = useRef<HTMLHeadingElement>(null);
  const showSaved = last && (!latest || last.run?.id !== latest.id || last.state === "unconfirmed");
  const disabled = busy || loading || !!failure;
  const refreshAll = () => { reload((n) => n + 1); onRefresh?.(); };

  const refreshButton = <Button variant="ghost" size="xs" disabled={busy || loading} onClick={refreshAll}>
    <RefreshCw aria-hidden />{loading ? "Reading…" : "Refresh"}
  </Button>;
  const singleReply = live?.messages.length === 1 && live.messages[0]?.role === "assistant";

  async function control(action: SessionControl) {
    if (locked.current || disabled) return;
    if (action.action === "interrupt" ? action.run !== run : !requests.some(r => r.id === action.request)) return;
    // The submitted control disappears on refresh. Keep focus in this session.
    heading.current?.focus();
    locked.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const expected=action.action!=="interrupt" ? requests.find(r=>r.id===action.request)?.expected:undefined;
      if(action.action!=="interrupt" && !expected) return setError("Refresh the current prompt before responding.");
      const response = await api.control(review, target, action.action==="interrupt"?action:{...action,expected:expected!});
      const refused = notMade(response);
      if (refused) return setError(refused.message);
      if (!response.ok) {
        // Done all the same. The action says what the answer would have, and the refresh below reads the session again.
        if (action.action === "interrupt") stopped.current = action.run;
        else recorded.current.add(action.request);
        return setNotice(madeLine(response.error));
      }
      const ack = response.data;
      if (ack.action === "interrupt") {
        stopped.current = ack.run;
        setNotice(ack.status === "stopped" ? "Run stopped." : "Stop requested. Waiting for the provider to confirm.");
      } else {
        recorded.current.add(ack.request);
        setNotice(ack.action === "answer" ? "Answer recorded." : ack.action === "deny" ? "Permission denied." : "Approved once.");
      }
    } catch {
      setError("Couldn’t confirm the action. Check the latest session before trying again.");
    } finally {
      locked.current = false;
      setBusy(false);
      refreshAll();
    }
  }

  const foldMessages = !!origin && !failure && data && data.thread.pendingRequestCount > 0 &&
    (loading || requests.length > 0);
  const messages = data && <div className="grid min-w-0 gap-2">
    {!data.messages.length && <p className="text-fg-muted">No messages yet.</p>}
    {data.messages.toReversed().map((message, i) => {
      const from = message.role === "assistant" ? "Assistant" : message.role === "system" ? "System" : "Request";
      const preview = message.role === "assistant" ? label(message.text) : "";
      if ((preview === message.text)) return (
        <div key={i} className="grid min-w-0 gap-1">
          {!singleReply && <h5 className="text-xs font-medium text-fg-muted">{from}</h5>}
          <p className="whitespace-pre-wrap">{message.text}</p>
        </div>
      );
      return <div key={i} className="grid min-w-0 gap-1">
        {preview && <>{!singleReply && <h5 className="text-xs font-medium text-fg-muted">{from}</h5>}<p className="whitespace-pre-wrap">{preview}</p></>}
        <details className="min-w-0 text-xs text-fg-muted">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">{preview ? "Original message" : from + " details"}</summary>
          <p className="mt-1 whitespace-pre-wrap">{message.text}</p>
        </details>
      </div>;
    })}
  </div>;

  return (
    <div className="grid min-w-0 content-start gap-3 wrap-anywhere" data-session-panel={target}>
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-start gap-2">
          <h3 ref={heading} tabIndex={-1} className="min-w-0 grow basis-path rounded-sm text-lg font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-ring">
            <SessionTitle key={title} title={title} />
          </h3>
          <div className="ml-auto flex flex-wrap justify-end gap-1 empty:hidden">
            {(!origin || !data || failure) && refreshButton}
            {run && <Hint side="bottom" label="Ask the provider to stop this run. Existing edits and commits remain.">
              <Button variant="ghost" size="xs" disabled={disabled} onClick={() => void control({ action: "interrupt", run })} data-session-interrupt={run}>
                <Square aria-hidden className="size-3 fill-current text-danger" />Interrupt run
              </Button>
            </Hint>}
          </div>
        </div>
        {showSaved && !live && <SavedRun last={last} controls={controls} />}
        {data && <details className="group/agent min-w-0 text-xs text-fg-muted" data-session-agent>
          <summary className="cursor-pointer rounded-sm hover:text-fg focus-visible:outline-2 focus-visible:outline-ring">
            {!live && "Previously · "}{roleName && roleName + " · "}{providerName(agent?.provider ?? data.thread.providerInstanceId)}
            {model && <> · {displayModel(model)}</>}{agent?.effort && " · " + effortLabel(agent.effort).toLowerCase() + " effort"}
            {" · "}{auto ? "Auto" : agent ? limits[agent.access] : "Access unknown"}
            {model && displayModel(model) !== model && <span className="sr-only group-open/agent:hidden"> · Model ID {model}</span>}
          </summary>
          {model && <p className="mt-1">Model ID <code className="select-text text-fg">{model}</code></p>}
          {agent && !auto && <p>{accessNotes[agent.access]}</p>}
          {requested && requested.model !== model && <p>Requested model <code>{requested.model}</code></p>}
        </details>}
        {approvals && <RunApprovals api={api} review={review} policy={approvals} refresh={refreshAll}
          disabled={busy || (!auto && (disabled || live?.session?.activeRun !== approvals.run))} />}
        {live && <p className={requests.length === 1 && !latest?.answer?.trim() ? "sr-only" : "text-xs text-fg-muted"} data-session-state>
          {requests.length ? "Waiting for your response" : latest ? "Latest run · " + latest.status :
            run ? "Run in progress" : session ? "No recent runs" : live.thread.status}
          {latest?.answer?.trim() && " · Final answer recorded"}
        </p>}
        {recent && <p className="text-xs text-fg-muted" data-recent-event>
          {recent.label} · <time dateTime={recent.at}>{localTimestamp(recent.at)}</time>
        </p>}
        {latest?.reroutedTo && <p className="text-warning">Run rerouted to {displayModel(latest.reroutedTo)} · See run history</p>}
        {live && !session && <p className="text-fg-muted">Messages only. Run details and controls aren’t available for this session.</p>}
        {loading && <p role="status" className="text-fg-muted">Checking live activity…</p>}
        {!loading && failure && <div className="mt-2 flex min-w-0 items-start gap-2 rounded-lg bg-canvas p-3" data-session-unavailable>
          <Unplug aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
          <div className="grid min-w-0 gap-1.5">
            <p role="status">{sessionProblem(last, controls)}</p>
            <details className="text-xs text-fg-muted">
              <summary className="cursor-pointer rounded-sm hover:text-fg focus-visible:outline-2 focus-visible:outline-ring">Connection details</summary>
              <p>{label(failure)}</p>
            </details>
          </div>
        </div>}
        {!live && !loading && !last && <p>No confirmed run on file.</p>}
      </div>
      {!showSaved && !live?.error && last?.error && <p className="text-warning">{label(last.error)}</p>}
      {live?.error && (!showSaved || live.error !== last?.error) && <p role="alert" className="text-danger">{label(live.error)}</p>}
      {error && <p role="alert" className="text-danger">{label(error)}</p>}
      {live && live.thread.pendingRequestCount > requests.length &&
        <p role="status" className="text-warning">Some reported requests can’t receive a response here. Refresh to check again.</p>}
      {session?.requests.map((request) => <Request key={JSON.stringify([request.id, request.run ?? session.activeRun, request.at, request.questions])} actor={actor} request={request}
        visible={requests.includes(request)} recorded={recorded.current.has(request.id)} control={control} disabled={disabled} />)}
      {notice && <p role="status" className="text-xs text-fg-muted">{requests.length > 0 && "Previous request · "}<span>{notice}</span></p>}
      {showSaved && live && <SavedRun last={last} controls={controls} earlier={!!latest && latest.id !== last.run?.id} />}
      {origin}
      {requested && !agent && <details className="text-xs text-fg-muted">
        <summary className="cursor-pointer rounded-sm hover:text-fg focus-visible:outline-2 focus-visible:outline-ring">
          Requested · {providerName(requested.provider)} · {displayModel(requested.model)} · {effortLabel(requested.effort).toLowerCase()} effort{requested.access && " · " + limits[requested.access]}
        </summary>
        <p className="mt-1">Model ID <code className="select-text text-fg">{requested.model}</code></p>
      </details>}
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 empty:hidden">
        {controls?.length ? <Responses controls={controls} current={latest?.id ?? last?.run?.id} /> : null}
        {live?.session && <Events session={live.session} />}
        {foldMessages && <>
          <details className="min-w-0 open:w-full" data-session-transcript>
            <summary className="cursor-pointer text-xs font-medium text-fg-muted">
              {singleReply ? "Message from " + actor : "Recent messages · " + (data.messages.length === 20 ? "Latest 20" : data.messages.length)}
            </summary>
            <div className="pt-2">{messages}</div>
          </details>
          <div className="ml-auto">{refreshButton}</div>
        </>}
      </div>
      {data && !foldMessages && <section className="grid min-w-0 gap-2 border-t border-border pt-2" data-session-transcript>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h4 className="font-medium">{singleReply ? "Latest message from " + (agent ? actor : "the agent") : live ? "Recent messages" : "Previously loaded messages"}{data.messages.length === 20 && " · Latest 20"}</h4>
          {origin && !failure && refreshButton}
        </div>
        {messages}
      </section>}
    </div>
  );
}

export function ActivityButton({ api, review, thread }: { api: Api; review: ReviewId; thread: ThreadView }) {
  const [open, setOpen] = useState(false);
  const title = progressLabel(thread.title);
  return (
    <>
      <Button variant="ghost" size="xs" onClick={() => setOpen(true)} aria-label={`Writer details for ${title}`}>Writer details</Button>
      {open && <Dialog open onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined} data-session-activity>
          <DialogHeader heading="Session activity" />
          <DialogBody className="content-start">
            <SessionPanel api={api} review={review} target={thread.n} title={title}  />
          </DialogBody>
        </DialogContent>
      </Dialog>}
    </>
  );
}
