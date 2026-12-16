import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";
import { RefreshCw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { Dialog, DialogBody, DialogContent, DialogHeader } from "@/components/ui/dialog";
import type { SessionLast } from "../core/bridge/record";
import { lastResult, liveControls } from "./progress/session";
import type { SessionControl, SessionState } from "../core/bridge/session";
import type { AgentChoice, ReviewId, SessionActivity, ThreadN, ThreadView } from "../core/types";
import type { Api } from "./api";
import { Request } from "./progress/Requests";
import { progressLabel, providerName } from "./progress/labels";

const limits: Record<SessionState["agent"]["access"], string> = {
  "read-only": "Read-only", ask: "Approval required", write: "Full access", other: "Custom access",
};

const accessNotes: Record<SessionState["agent"]["access"], string> = {
  "read-only": "This session can read files. It can’t edit them or run commands.",
  ask: "This session asks before running commands or editing files.",
  write: "This session can run commands and edit files without asking.",
  other: "The provider controls access for this session. Check the runtime mode in run details.",
};

function Events({ session }: { session: SessionState }) {
  return (
    <details className="border-t border-border pt-3" data-session-events>
      <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
        Run and event details · {session.runs.length} {session.runs.length === 1 ? "run" : "runs"} · {session.events.length} {session.events.length === 1 ? "event" : "events"}
      </summary>
      <p className="my-2 text-xs text-fg-muted">Latest 10 runs and 50 events at most · {session.agent.runtimeMode}</p>
      {session.runs.map((run) => <p key={run.id} className="py-1 text-xs">
        <code>{run.id}</code> · {run.status}{run.reroutedTo && " · Rerouted to " + run.reroutedTo}
      </p>)}
      <ol className="mt-2 grid gap-2">
        {session.events.map((event) => <li key={event.id} className="border-t border-border pt-2 text-xs">
          <p>{event.kind.replaceAll("_", " ")} · {event.status} · {new Date(event.at).toLocaleString()}</p>
          <p className="font-mono text-fg-muted">{event.id}{event.run && " · " + event.run}</p>
        </li>)}
      </ol>
    </details>
  );
}

export function SavedRun({ last }: { last: SessionLast }) {
  const { run, events } = last;
  return <div className="grid min-w-0 gap-1 wrap-anywhere" data-session-last={last.state}>
    <p className="font-medium">{last.state === "working" ? "Was in progress" : lastResult(last)}{run?.answered && " · Final answer recorded"}</p>
    <p className="text-xs text-fg-muted">Last confirmed · {new Date(last.at).toLocaleString()}
      {last.pending > 0 && " · " + last.pending + " pending then"}
    </p>
    {last.error && <p className="text-warning">{progressLabel({ privateRuntime: true }, last.error)}</p>}
    {(run || events.length > 0) && <details className="text-xs text-fg-muted">
      <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">Saved run details{events.length > 0 && " · " + events.length + (events.length === 1 ? " recent event" : " recent events")}</summary>
      {run && <p className="py-1">Run <code>{run.id}</code> · {run.outcome === "unknown" ? "Outcome unavailable" : run.status}</p>}
      {events.map((event, index) => <p key={index}>{event.kind.replaceAll("_", " ")} · {event.status} · {new Date(event.at).toLocaleString()}</p>)}
    </details>}
  </div>;
}

/** Keep the transcript and draft for a matching request through a failed refresh.
 * Invalidate controls on render, before the effect for a changed session runs. */
export function SessionPanel({ api, review, target, title, requested, stamp, onRefresh, origin, roleName, privateRuntime, last, onRead }: {
  last?: SessionLast; onRead?: (ok: boolean) => void; roleName?: string; privateRuntime?: boolean;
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
    const read = typeof target === "number" ? api.activity(review, target) : api.session(review, target);
    void read.then((value) => {
      if (!current) return;
      setFailure(value.ok ? undefined : value.error.message || "Couldn’t read the session.");
      if (value.ok) setData(value.data);
      report(value.ok);
    }).catch(() => {
      if (!current) return;
      setFailure("The private runtime didn’t answer.");
      report(false);
    }).finally(() => { if (current) setChecked(readKey); });
    return () => { current = false; };
  }, [api, review, target, readKey]);

  const label = (text: string) => privateRuntime ? progressLabel({ privateRuntime }, text) : text;
  const session = data?.session;
  const agent = session?.agent;
  const actor = agent ? providerName(agent.provider) : "The agent";
  const live = loading || failure ? undefined : data;
  const { run, requests } = liveControls(live, recorded.current, stopped.current);
  const latest = live?.session?.activeRun ? live.session.runs.find(r => r.id === live.session?.activeRun) : live?.session?.runs[0];
  const unsupported = last?.activity === "unsupported" && last.connection !== "offline";
  const showSaved = last && (!latest || last.run?.id !== latest.id || last.state === "unconfirmed" || !!last.error);
  const disabled = busy || loading || !!failure;
  const refreshAll = () => { reload((n) => n + 1); onRefresh?.(); };

  async function control(action: SessionControl) {
    if (locked.current || disabled) return;
    if (action.action === "interrupt" ? action.run !== run : !requests.some(r => r.id === action.request)) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await api.control(review, target, action);
      if (!response.ok) return setError(response.error.message);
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

  return (
    <div className="grid min-w-0 content-start gap-4 wrap-anywhere" data-session-panel={target}>
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 grow basis-picker text-lg font-semibold">{title}</h3>
          <Button variant="ghost" size="xs" disabled={busy || loading} onClick={refreshAll}>
            <RefreshCw aria-hidden />{loading ? "Reading…" : "Refresh"}
          </Button>
          {run && <Hint side="bottom" label="Ask the provider to stop this run. Existing edits and commits remain.">
            <Button size="xs" disabled={disabled} onClick={() => void control({ action: "interrupt", run })} data-session-interrupt={run}>
              <Square aria-hidden />Interrupt run
            </Button>
          </Hint>}
        </div>
        {data && <p>{!live && "Previously · "}{roleName && roleName + " · "}{providerName(agent?.provider ?? data.thread.providerInstanceId)} · {agent?.model ?? data.thread.model}
          {agent?.effort && " · " + agent.effort + " effort"} · {agent ? limits[agent.access] : "Access unknown"}
        </p>}
        {live && agent && <p className="text-xs text-fg-muted">{accessNotes[agent.access]}</p>}
        {requested && !agent && <p className="text-xs text-fg-muted">Requested · {providerName(requested.provider)} · {requested.model} · {requested.effort} effort{requested.access && " · " + limits[requested.access]}</p>}
        {live && <p className="text-xs text-fg-muted" data-session-state>
          Connected · {requests.length ? "Waiting for your response" : "Session · " + live.thread.status}
          {latest ? " · Latest run · " + latest.status : session && !run && " · No recent runs"}
        </p>}
        {(latest || run) && <p className="text-xs text-fg-muted" data-latest-run>
          Run <code>{latest?.id ?? run}</code>{latest?.answer?.trim() && " · Final answer recorded"}
        </p>}
        {latest?.reroutedTo && <p className="text-warning">Rerouted to {latest.reroutedTo}</p>}
        {live && !session && <p className="text-fg-muted">Messages only. Run details and controls aren’t available for this session.</p>}
        {loading && <p role="status" className="text-fg-muted">{last?.connection === "unread" ? "Not checked yet · Reading live activity…" : "Checking live activity…"}</p>}
        {!loading && failure && <div role="status" className="text-fg-muted" data-session-unavailable>
          <p>{unsupported ? "This runtime doesn’t support session activity." : last?.connection === "offline"
            ? "Offline · No live activity. Refresh to reconnect." : "Live activity unavailable. Refresh to try again."}</p>
          <p className="text-xs">{label(failure)}</p>
        </div>}
        {showSaved && <SavedRun last={last} />}
        {!live && !loading && !last && <p>No confirmed run on file.</p>}
      </div>
      {live?.error && (!showSaved || live.error !== last?.error) && <p role="alert" className="text-danger">{label(live.error)}</p>}
      {error && <p role="alert" className="text-danger">{label(error)}</p>}
      {notice && <p role="status" className="text-fg-muted">{notice}</p>}
      {live && live.thread.pendingRequestCount > requests.length &&
        <p role="status" className="text-warning">Some reported requests can’t receive a response here. Refresh to check again.</p>}
      {session?.requests.map((request) => <Request key={JSON.stringify([request.id, request.run ?? session.activeRun, request.at, request.questions])} actor={actor} request={request}
        visible={requests.includes(request)} control={control} disabled={disabled} />)}
      {origin}
      {live?.session && <Events session={live.session} />}
      {data && <section className="grid min-w-0 gap-3 border-t border-border pt-3" data-session-transcript>
        <h4 className="font-medium">{live ? "Recent messages" : "Previously loaded messages"}{data.messages.length === 20 && " · Latest 20"}</h4>
        {!data.messages.length && <p className="text-fg-muted">No messages yet.</p>}
        {data.messages.toReversed().map((message, i) => {
          const from = message.role === "assistant" ? "Assistant" : message.role === "system" ? "System" : "Request";
          const preview = message.role === "assistant" ? label(message.text) : "";
          if (!privateRuntime || preview === message.text) return (
            <div key={i} className="grid min-w-0 gap-1">
              <h5 className="text-xs font-medium text-fg-muted">{from}</h5>
              <p className="whitespace-pre-wrap">{message.text}</p>
            </div>
          );
          return <div key={i} className="grid min-w-0 gap-1">
            {preview && <><h5 className="text-xs font-medium text-fg-muted">{from}</h5><p className="whitespace-pre-wrap">{preview}</p></>}
            <details className="min-w-0 text-xs text-fg-muted">
              <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">{preview ? "Original message" : from + " details"}</summary>
              <p className="mt-1 whitespace-pre-wrap">{message.text}</p>
            </details>
          </div>;
        })}
      </section>}
    </div>
  );
}

export function ActivityButton({ api, review, thread }: { api: Api; review: ReviewId; thread: ThreadView }) {
  const [open, setOpen] = useState(false);
  const title = progressLabel({ privateRuntime: true }, thread.title);
  return (
    <>
      <Button variant="ghost" size="xs" onClick={() => setOpen(true)} aria-label={`Activity for ${title}`}>Activity</Button>
      {open && <Dialog open onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined} data-session-activity>
          <DialogHeader heading="Session activity" />
          <DialogBody className="content-start">
            <SessionPanel api={api} review={review} target={thread.n} title={title} privateRuntime />
          </DialogBody>
        </DialogContent>
      </Dialog>}
    </>
  );
}
