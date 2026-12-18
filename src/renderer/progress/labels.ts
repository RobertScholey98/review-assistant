import { closedByUser, type AssignmentView } from "../../core/coordination/types";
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

export { sessionStatus } from "./session";

/** A group can survive a conflict with its first request set aside. */
export function workSubject(task: AssignmentView) {
  return task.requests.find(r => !closedByUser(r.outcome)) ?? task.requests[0];
}

export function sessionHeading(review: ReviewView, session: ReviewSession) {
  const task = session.thread == null ? undefined : review.coordination?.assignments.findLast(
    (a) => a.attempts.some((attempt) => attempt.thread === session.thread),
  );
  return progressLabel(review, (task && workSubject(task)?.text) ?? session.title).replace(/\s+/g, " ").trim() || roles[session.role];
}

export function sessionTitle(review: ReviewView, session: ReviewSession) {
  return roundWords(sessionHeading(review, session));
}
