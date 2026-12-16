import { roundWords } from "../../core/machines";
import type { AgentChoice, ReviewSession, ReviewView } from "../../core/types";
import { plainLabel, privateLabel } from "../navigation/copy";

export const roles: Record<ReviewSession["role"], string> = {
  writer: "Writer", fix: "Fix writer", question: "Question", learn: "Learn", suggest: "Suggestions", summary: "Summary", other: "Session",
};

export function providerName(provider: string) {
  return provider === "codex" ? "Codex" : provider === "claudeAgent" ? "Claude" : provider;
}

export function agentLabel(agent: AgentChoice) {
  const access = { ask: "Ask first", write: "Full access", "read-only": "Read-only" };
  return [providerName(agent.provider), agent.model, agent.effort + " effort", access[agent.access ?? "ask"]].join(" · ");
}

/** Routing handles stay on controls and in diagnostics. Never change a command, path or outgoing message. */
export function progressLabel(review: Pick<ReviewView, "privateRuntime">, text: string) {
  if (!review.privateRuntime) return plainLabel(text);
  return privateLabel(text)
    .replace(/\b(?:COMM|DISP|LEARN)\s*[-–—]\s*/g, "")
    .replace(/\bChains \d+ and \d+(?: \(of review [^)]+\))?:\s*/gi, "")
    .replace(/\b(?:chain|conversation) #?\d+(?:, \d+)*(?:, entry \d+)?\b/gi, "the request")
    .replace(/\b(?:assignment|operation) #?\d+\b/gi, "the task")
    .replace(/\breview this review\b/gi, "this review")
    .replace(/\bcarries the trailer Review-Comment: this review\/\d+\b/gi, "links to this request")
    .replace(/\bReview-Comment: this review\/\d+\b/gi, "the request reference")
    .trim();
}

export function sessionStatus(session: Pick<ReviewSession, "pending" | "role" | "status">) {
  if (session.pending) return session.pending + " waiting for input";
  if (session.status === "unknown") return session.role === "question" ? "Answer unavailable" : "Run unconfirmed";
  if (session.status === "unreachable") return "Connection lost";
  return session.status.replaceAll("_", " ");
}

export function sessionTitle(review: ReviewView, session: ReviewSession) {
  const task = session.thread == null ? undefined : review.coordination?.assignments.findLast(
    (a) => a.attempts.some((attempt) => attempt.thread === session.thread),
  );
  return roundWords(progressLabel(review, task?.requests[0]?.text ?? session.title)) || roles[session.role];
}
