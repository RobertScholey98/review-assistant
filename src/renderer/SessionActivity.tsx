import { useEffect, useRef, useState, type ReactNode } from "react";
import { RefreshCw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { Dialog, DialogBody, DialogContent, DialogHeader } from "@/components/ui/dialog";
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

/** Key this panel by session. Refreshing retains typed answers only for the same request.
 * A failed read keeps the last transcript available with all controls disabled. */
export function SessionPanel({ api, review, target, title, requested, stamp, onRefresh, origin, roleName, privateRuntime }: {
  roleName?: string; privateRuntime?: boolean;
  api: Api; review: ReviewId; target: ThreadN | string; title: string; requested?: AgentChoice; stamp?: string; onRefresh?: () => void; origin?: ReactNode;
}) {
  const [refresh, reload] = useState(0);
  const [data, setData] = useState<SessionActivity>();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const locked = useRef(false);
  const recorded = useRef(new Set<string>());
  const stopped = useRef<string | null>(null);
  useEffect(() => {
    let current = true;
    setLoading(true);
    const read = typeof target === "number" ? api.activity(review, target) : api.session(review, target);
    void read.then((value) => {
      if (!current) return;
      setFailure(value.ok ? "" : value.error.message);
      if (value.ok) setData(value.data);
    }).catch(() => {
      if (current) setFailure("The private runtime didn’t answer.");
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [api, review, target, refresh, stamp]);

  const label = (text: string) => privateRuntime ? progressLabel({ privateRuntime }, text) : text;
  const session = data?.session;
  const agent = session?.agent;
  const actor = agent ? providerName(agent.provider) : "The agent";
  const run = session?.activeRun;
  const latest = run ? session?.runs.find((r) => r.id === run) : session?.runs[0];
  const disabled = busy || loading || !!failure;
  const refreshAll = () => { reload((n) => n + 1); onRefresh?.(); };

  async function control(action: SessionControl) {
    if (locked.current || disabled) return;
    if (action.action === "interrupt" ? stopped.current === action.run : recorded.current.has(action.request)) return;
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
      setLoading(true);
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
            <Button size="xs" disabled={disabled || stopped.current === run} onClick={() => void control({ action: "interrupt", run })} data-session-interrupt={run}>
              <Square aria-hidden />Interrupt run
            </Button>
          </Hint>}
        </div>
        {data && <p>{roleName && roleName + " · "}{providerName(agent?.provider ?? data.thread.providerInstanceId)} · {agent?.model ?? data.thread.model}
          {agent?.effort && " · " + agent.effort + " effort"} · {agent ? limits[agent.access] : "Access unknown"}
        </p>}
        {agent && <p className="text-xs text-fg-muted">{accessNotes[agent.access]}</p>}
        {requested && !agent && <p className="text-xs text-fg-muted">Requested · {providerName(requested.provider)} · {requested.model} · {requested.effort} effort{requested.access && " · " + limits[requested.access]}</p>}
        {latest?.reroutedTo && <p className="text-warning">Rerouted to {latest.reroutedTo}</p>}
        {data && <p className="text-xs text-fg-muted" data-session-state>
          {failure && "Last known state · "}{data.thread.pendingRequestCount > 0 ? "Waiting for your response" : "Session · " + data.thread.status}
          {latest && latest.status !== data.thread.status && " · Latest run · " + latest.status}
        </p>}
      </div>
      {failure && <p role="alert" className="text-danger">Disconnected · {label(failure)} Refresh to reconnect.</p>}
      {data?.error && <p role="alert" className="text-danger">{label(data.error)}</p>}
      {error && <p role="alert" className="text-danger">{label(error)}</p>}
      {notice && <p role="status" className="text-fg-muted">{notice}</p>}
      {data && data.thread.pendingRequestCount > (session?.requests.length ?? 0) &&
        <p role="status" className="text-warning">Waiting for input. Some requests are unavailable in this snapshot. Refresh to check for them.</p>}
      {session?.requests.map((request) => <Request key={JSON.stringify([request.id, request.run])} actor={actor} request={request} control={control}
        disabled={disabled || recorded.current.has(request.id) || (!!request.run && request.run === stopped.current)} />)}
      {origin}
      {session && <Events session={session} />}
      {data && <section className="grid min-w-0 gap-3 border-t border-border pt-3" data-session-transcript>
        <h4 className="font-medium">Recent messages{data.messages.length === 20 && " · Latest 20"}</h4>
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
