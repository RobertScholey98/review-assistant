import type { SessionLast } from "../../core/bridge/record";
import type { ReviewSession, SessionActivity } from "../../core/types";

type Summary = Pick<ReviewSession, "pending" | "role" | "status" | "last" | "controls">;

/** A saved count describes the last reading. Only the current session can ask for attention. */
export function pendingNow({ last, pending, status }: Summary) {
  if (last && (last.connection !== "connected" || last.state === "finished" || last.state === "unconfirmed")) return 0;
  return status === "unreachable" || status === "gone" ? 0 : pending;
}

export function appearsActive(session: ReviewSession) {
  return pendingNow(session) > 0 || (session.last?.connection === "connected" &&
    (session.last.state === "waiting" || session.last.state === "working"));
}

/** A watched session can still be marked working while the app waits for an
 * end receipt. Only describe live progress from a connected status reading.
 * Checkout release uses the more conservative appearsActive check above. */
export function runProgress(last: SessionLast, controls?: ReviewSession["controls"]) {
  const stop = interruption({ controls }, last.run?.id);
  if (stop) return { label: stop, heading: stop, active: false, interrupted: stop === "Run interrupted" };
  if (last.connection === "connected" && !last.pending && (!last.run || last.run.outcome === "open")) {
    if (last.status === "starting" || last.status === "preparing")
      return { label: "Starting", heading: "Starting the writer…", active: true, short: "Starting…" };
    if (last.status === "running" || last.status === "waiting")
      return { label: "In progress", heading: "Writing the review…", active: true, short: "Writing…" };
  }
  return last.status === "starting" ? { label: "Start requested", heading: "Writer start requested", active: false } :
    { label: "Was in progress", heading: "Writer status unconfirmed", active: false };
}

export function lastResult(last: SessionLast, controls?: ReviewSession["controls"]) {
  const { state, run } = last;
  if (state === "unconfirmed") return "Session end unconfirmed";
  if (state === "waiting") return last.connection === "connected" && last.pending ? "Input requested" : "Was waiting for input";
  if (state === "working") return runProgress(last, controls).label;
  if (!run || run.outcome === "unknown" || run.outcome === "open") return "Finished · Outcome unavailable";
  if (run.outcome === "completed") return "Finished";
  return run.outcome === "stopped" && run.status === "interrupted" ? "interrupted" : run.outcome;
}

/** A failed read tells us about the connection, never whether a writer stopped. */
export function sessionProblem(last?: SessionLast, controls?: ReviewSession["controls"]) {
  if (last?.connection !== "offline" && last?.activity === "unsupported") {
    if (last.connection === "connected" && last.state === "waiting" && last.pending)
      return "The provider reported a request. Check the provider to review it and respond.";
    if (last.state === "working") {
      const progress = runProgress(last, controls);
      if (progress.active) return "Only the session status is available here. Check the provider for details or to stop the run.";
      if (progress.interrupted) return "Check the provider for any changes the run made before it stopped.";
    }
    return last.state === "finished"
      ? "This version only shows the saved result. Live controls aren’t available."
      : "This version can’t show live activity. Check the provider before retrying. The session may still be running.";
  }
  const status = last?.connection === "offline" ? "Connection lost." : "Can’t reach the session.";
  return status + (last?.state === "finished"
    ? " The saved result is still available. Refresh to reconnect."
    : " The session may still be running. Refresh to check before retrying.");
}

export function sessionStatus(session: Summary) {
  const pending = pendingNow(session);
  const { last, status } = session;
  if (pending && (last?.activity === "limited" || last?.activity === "unsupported")) return "Input reported · Controls unavailable";
  if (pending) return pending + " waiting for input";
  if (last) {
    const connection = last.connection === "offline" ? " · Offline" : last.connection === "unread" ? " · Not checked yet" :
      last.activity === "unsupported" ? " · No activity support" : last.activity === "limited" ? " · Messages only" : "";
    return lastResult(last, session.controls) + connection;
  }
  if (status === "unknown") return session.role === "question" ? "Answer unavailable" : "Run unconfirmed";
  if (status === "unreachable") return "Connection lost";
  return status.replaceAll("_", " ");
}

/** Activity rows need the last outcome and how to check it. Keep the bridge's
 * detailed connection status searchable even when the row has a shorter label. */
export function sessionSummary(session: Summary) {
  const { last } = session;
  if (!last || pendingNow(session)) return sessionStatus(session);
  if (last.connection === "offline") return last.state === "unconfirmed" ? "May still be running · Offline" : sessionStatus(session);
  if (last.connection === "unread" || last.activity === "unsupported") {
    if (last.state === "finished") return lastResult(last) + " · Saved result";
    const progress = last.state === "working" && runProgress(last, session.controls);
    if (progress && progress.active) return progress.label + " · Status only";
    const state = last.state === "unconfirmed" ? "May still be running" : lastResult(last, session.controls);
    return state + (last.activity === "unsupported" ? " · Check provider" : " · Open to check");
  }
  return sessionStatus(session);
}

/** The Activity response is the only source of controls. An asynchronous question can
 * still be answerable after its run ends. Never offer a request from a different run. */
export function liveControls(data: SessionActivity | undefined, recorded: ReadonlySet<string>, stopped: string | null) {
  const session = data?.session;
  const active = session?.activeRun;
  const latest = active ?? session?.runs[0]?.id;
  const run = active && active !== stopped ? active : undefined;
  const requests = data && session && data.thread.pendingRequestCount > 0 && !(stopped && stopped === latest)
    ? session.requests.filter(r => r.answerable && !recorded.has(r.id) && (r.run === null || r.run === latest))
    : [];
  return { run, requests };
}

type Receipt = NonNullable<ReviewSession["controls"]>[number];

/** A later attempt can reuse a session. Only a receipt for this run describes its stop. */
export function interruption(session: Pick<ReviewSession, "controls"> | undefined, run: string | null | undefined) {
  if (!run) return;
  const receipt = session?.controls?.find(r => r.run === run && r.action === "interrupt");
  if (receipt?.outcome === "stopped") return "Run interrupted";
  if (receipt?.outcome === "stopping") return "Stop requested";
  if (receipt?.outcome === "unconfirmed") return "Stop request unconfirmed";
}

export function receiptText({ action, outcome, automatic }: Receipt) {
  if (automatic && outcome === "recorded") return "Approved automatically";
  if (outcome === "stopped") return "Run stopped";
  if (outcome === "stopping") return "Stop requested";
  if (outcome === "recorded") return action === "approve_once" ? "Approved once" :
    action === "deny" ? "Permission denied" : "Answer recorded";
  const request = { approve_once: "Approval", deny: "Denial", answer: "Answer", interrupt: "Stop request" };
  return request[action] + (outcome === "unconfirmed" ? " unconfirmed" : " refused by the runtime");
}

const eventNames = {
  user: "Request", agent: "Response", reasoning: "Reasoning", command: "Command", file_change: "File change",
  search: "Search", tool: "Tool", plan: "Plan", approval: "Permission request", question: "Question",
  subagent: "Subagent", stopped: "Stop request", error: "Error", other: "Activity",
};

/** A compact account of work on this exact run. An earlier run's events cannot speak for it. */
export function recentEvent(data: SessionActivity | undefined) {
  const session = data?.session;
  const id = session?.activeRun;
  if (!id || data?.thread.pendingRequestCount) return null;
  const latest = session.events.findLast(e => e.run === id);
  return latest ? { label: eventNames[latest.kind] + " · " + latest.status.replaceAll("_", " "), at: latest.at } : null;
}
