import type { AgentChoice, ChainN, ItemId } from "../types";
import type { Delivered, QuestionState } from "./types";

export type ChatCitation = {
  quote: string;
  note: string;
  source: "review" | "diff" | "chat";
  file?: string;
  line?: number;
  turn?: number;
  tip?: string;
};
export type ChatPart = { text: string } | ChatCitation;
export type ChatModel = Pick<AgentChoice, "provider" | "model" | "effort">;
export type ChatFile = { id: string; name: string; mimeType: string; sizeBytes: number; type: "image" | "file" };
export type ChatUpload = ChatFile & { data: string };
export const CHAT_FILES = 8;
export const CHAT_BYTES = 32 * 1024 * 1024;
export const CHAT_IMAGE_BYTES = 10 * 1024 * 1024;
export const isChatImage = (mime: string) => ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime);
export type ChatMessage = {
  key: string;
  parts: ChatPart[];
  model?: ChatModel;
  files?: ChatFile[];
  itemRevision?: number;
  answer?: string;
  suggestion?: string;
  comment?: { item: ItemId; chain: ChainN; text: string };
};
export type ChatTurn = ChatMessage & {
  promotion?:string;
  n: number;
  state: QuestionState;
  read?: Delivered | null;
};
export type ChatThread = { item: ItemId | null; turns: ChatTurn[] };
export type ChatAction = { item: ItemId | null } & (
  | { kind: "attach"; file: ChatUpload }
  | { kind: "detach"; id: string }
  | { kind: "send"; key: string; parts: ChatPart[]; model?: ChatModel; files?: string[] }
  | { kind: "stop" | "retry"; turn: number }
  | { kind: "comment"; expected:string; revision:number; turn: number; target: ItemId; text: string }
);

/** A value with its objects' keys in order and no field that is undefined, so two that say the same read the same. */
const inOrder = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(inOrder)
  : typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, field]) => [name, inOrder(field)]))
    : value;

/** Whether two values hold the same content, whatever order their fields are in. */
export const sameContent = (a: unknown, b: unknown): boolean => JSON.stringify(inOrder(a)) === JSON.stringify(inOrder(b));

/**
 * Whether a send is the message that was stored under its key: the same parts in the same order, the same files and
 * the same model. A key stands for one message, as an operation ID stands for one request.
 */
export function sameMessage(stored: ChatMessage, sent: Extract<ChatAction, { kind: "send" }>): boolean {
  return sameContent([stored.parts, stored.model ?? null, (stored.files ?? []).map((file) => file.id)], [sent.parts, sent.model ?? null, sent.files ?? []]);
}

export function chatWords(parts: ChatPart[]): string {
  return parts.map(p => "text" in p ? p.text : [
    "", "Quoted from " + (p.file ?? p.source) + (p.line ? ":" + p.line : "") + (p.tip ? " at " + p.tip : ""),
    ...p.quote.split(/\r?\n/).map(line => "> " + line), p.note, "",
  ].join("\n")).join("").trim();
}

/** Only a separate, final suggestion may become a request, and only after a user action. */
export function chatAnswer(output: string): Pick<ChatMessage, "answer" | "suggestion"> {
  const text = output.trim();
  const match = /\nREQUEST: ([^\r\n]{1,4000})$/u.exec(text);
  if (!match?.[1]?.trim() || !text.slice(0, match.index).trim()) return { answer: text };
  return { answer: text.slice(0, match.index).trim(), suggestion: match[1].trim() };
}

export function wantsSuggestion(text: string): boolean {
  return /^(?:please\s+)?(?:do (?:it|that)|fix it|add (?:a |the )?comment|go ahead|(?:make|implement|apply|request) (?:it|this|that|(?:the|this|that) (?:change|fix|suggestion)))(?:,? please)?[.!]*$/i.test(text.trim());
}
