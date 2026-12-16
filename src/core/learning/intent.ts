/**
 * What the user's words ask for. Only an explicit request may become work that writes, so every doubt goes to a
 * read-only session: a question is answered, and words that could be either are asked about. It reads the user's own
 * words alone. Text they quoted or pasted as code never counts as a request.
 */
import type { Access, Route } from "./types";

const CHANGE = "add|apply|change|clean up|convert|correct|create|delete|disable|drop|enable|extract|fix|handle|inline|introduce|make|merge|move|reduce|refactor|remove|rename|reorder|replace|restore|revert|rewrite|simplify|split|swap|undo|update|use|wrap";
const LOOK = "check|clarify|compare|confirm|describe|elaborate|explain|find out|help me|investigate|list|look|show|summari[sz]e|tell|trace|verify|walk";
const LEAD = String.raw`(?:(?:ok|okay|yes|yep|sure|great|thanks|right|then|now|so|and|also|please|just)[,\s]+)*(?:(?:i want|i need|i'd like|i would like) you to )?(?:please )?`;

const REQUEST = new RegExp(`^${LEAD}(?:${CHANGE})\\s+\\S`);
/** Idioms that start with a verb of change and ask for none. */
const IDIOM = new RegExp(`^${LEAD}(?:make (?:sense|sure)|move on|update me|correct me|handle with|drop me|use your)\\b`);
const LOOKING = new RegExp(`^${LEAD}(?:${LOOK})\\b`);
/** The go-ahead for a change an earlier reply described. */
const GO_AHEAD = new RegExp(`^${LEAD}(?:go ahead|do (?:it|that|this)|make (?:it|that|this|the) change|apply (?:it|that|this))\\b`);
const ASKED_NICELY = new RegExp(`\\b(?:can|could|would|will) (?:you|we) (?:please |just |also )?(?:${CHANGE})\\b`);
const QUESTION = /^(?:(?:and|but|so|ok|okay|hm+)[,\s]+)?(?:why|what|how|when|where|who|whose|which|is|are|am|was|were|does|did|can|could|should|would|will|has|have|had|isn't|aren't|doesn't|didn't|won't|shouldn't|do (?:we|you|i|they|these|those|the))\b/;
const HEDGED = /\b(?:maybe|perhaps|possibly|might|not sure|i wonder|wondering|consider|thinking about|if (?:you think|possible|it makes sense|that makes sense)|either)\b/;
const NO_CHANGE =
  /\b(?:read[- ]only|question only|just (?:asking|curious|wondering)|no (?:code )?changes?\b|(?:don't|do not|without) (?:chang|edit|touch|modify|writ|fix|commit)\w* (?:anything|any|the code|code|the files?|files?|it|this|that)\b)/;

/** The user's own words: quoted lines, fenced blocks and inline code are somebody else's, or the code's. */
export const ownWords = (text: string): string =>
  text
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, "\n")
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .replace(/`[^`\n]*`/g, "code")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .trim();

/** Where a message goes. `followsReply` says the conversation already has an answer, which "do that" can point at. */
export function routeWords(text: string, access: Access, followsReply = false): Route {
  if (access === "read-only") return { kind: "investigate", why: "You asked for an answer with no changes." };
  if (access === "change") return { kind: "change", why: "You asked for a change." };
  const own = ownWords(text);
  if (own === "") return { kind: "clarify", why: "The message only quotes other text." };
  if (NO_CHANGE.test(own)) return { kind: "investigate", why: "The message says to change nothing." };
  const sentences = own.split(/(?<=[.!?])\s+|\n+/).map((sentence) => sentence.replace(/^[-*•\d.)\s]+/, "").trim()).filter((sentence) => sentence !== "");
  const asks = (sentence: string): boolean => sentence.endsWith("?") || QUESTION.test(sentence);
  const goes = (sentence: string): boolean => GO_AHEAD.test(sentence) && !asks(sentence);
  const requests = sentences.filter((sentence) => !asks(sentence) && !IDIOM.test(sentence) && (goes(sentence) ? followsReply : REQUEST.test(sentence)));
  const questions = sentences.filter(asks);
  if (requests.length > 0 && questions.length > 0) return { kind: "clarify", why: "The message both asks a question and asks for a change." };
  if (requests.length > 0) return HEDGED.test(own) ? { kind: "clarify", why: "The message isn't certain about the change." } : { kind: "change", why: "The message asks for a change." };
  if (sentences.some(goes)) return { kind: "clarify", why: "Nothing in the conversation says which change is meant." };
  if (ASKED_NICELY.test(own)) return { kind: "clarify", why: "The message could be a question or a request." };
  if (questions.length > 0 || sentences.some((sentence) => LOOKING.test(sentence))) return { kind: "investigate", why: "The message asks a question." };
  return { kind: "clarify", why: "The message doesn't say whether to change anything." };
}
