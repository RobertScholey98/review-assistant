/** What a writer's reply says it did. Pure. Git has the last word: a commit that names the chain counts whatever the reply says. */
import type { Claim, ReplyOutcome } from "./types";

const DECLARED: Readonly<Record<ReplyOutcome, Claim>> = { changed: "change", unchanged: "none", question: "question" };

/** A reply's own sentences, without code, quotes, links or the words it cites. Code that is never closed runs to the end. */
const proseOf = (reply: string): string =>
  reply
    .replace(/^[ \t]*(```+|~~~+)[\s\S]*?(^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, "\n")
    .replace(/^[ \t]*>.*$/gm, "")
    .replace(/(?<=^|\n[ \t]*\n)(?:(?: {4}|\t)(?![ \t]*(?:[-*+]|\d+[.)])\s).*(?:\n|$))+/g, "\n")
    .replace(/(`+)[\s\S]+?\1/g, "it")
    .replace(/"[^"\n]*"|“[^”\n]*”/g, "it")
    .replace(/\bhttps?:\/\/[^\s)>\]]+/gi, "it");

/** A question mark that ends a sentence. One inside an expression, as in "a ? b : c" or "a?.b", follows a space or leads into more. */
const QUESTION = /[\p{L}\p{N})\]*_]\?+(?=[)\]*_'’]*(?:\s|$))/u;
/** Looking into something changes nothing. */
const LOOKED = "look|check|read|found|find|search|consider|wonder|notic|compar|trac|review|test|tried|want|need|confirm|verif|investigat|assum|expect|prefer|ask|learn|reproduc|agree|wait";
const AGENT = String.raw`\b(?:I|we)(?:['’]ve|\s+have)?(?:\s+(?:now|also|just|already|then|since|only))*\s+`;
const DID = String.raw`(?!(?:${LOOKED})\w*\b)(?:\w+ed|made|set|put|cut|split|wrote|written|rewrote|rewritten|took|taken|done|did|built|chose|chosen|brought|sent)\b`;
const CLAIMS = [
  new RegExp(AGENT + DID, "iu"),
  // "Fixed.", "Renamed it." and "Done, and tested."
  new RegExp(String.raw`(?:^|[.!?:;]\s+|\n)[\s*_\-+]*(?:all\s+|now\s+|also\s+)?${DID}`, "iu"),
  // "It is now gone", "has been removed" and "now reads the setting".
  /\b(?:has|have) been (?:now )?\w+(?:ed|en|de|t)\b|\b(?:is|are) now\b|\b(?:is|are) (?:fixed|done|gone|removed|renamed|updated|committed|in place)\b|\bnow \w+s\b/iu,
];

/**
 * What a reply claims. A writer that says so in as many words is taken at them. Any other reply is read with care: it
 * reports no change only when it opens with "Not changed", as the writer is told to, and it asks only when its own prose
 * has a question and claims no work. Everything else counts as a claimed change, which needs a commit.
 */
export function claimOf(reply: string, outcome: ReplyOutcome | null = null): Claim {
  if (outcome !== null) return DECLARED[outcome];
  if (/^\W*(not|nothing) changed\b/i.test(reply)) return "none";
  const prose = proseOf(reply);
  return QUESTION.test(prose) && !CLAIMS.some((claim) => claim.test(prose)) ? "question" : "change";
}
