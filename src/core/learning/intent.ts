/**
 * What the user's words ask for. Only an explicit request may become work that writes, so every doubt goes to a
 * read-only session: a question is answered, and words that could be either are asked about. It reads the user's own
 * words alone. Text they quoted or pasted as code never counts as a request.
 *
 * A verb of change is not enough. `Use the examples to explain this` and `Make a list of what would break` start with one
 * and ask for an explanation, and `Change nothing until we agree` forbids what its verb names.
 */
import type { Access, Route } from "./types";

const CHANGE = "add|apply|change|clean up|convert|correct|create|delete|disable|drop|enable|extract|fix|handle|inline|introduce|make|merge|move|reduce|refactor|remove|rename|reorder|replace|restore|revert|rewrite|simplify|split|swap|undo|update|use|wrap";
/** Asks to be told something, which nobody asks of a change. */
const TELL = "clarify|compare|describe|discuss|elaborate|explain|find out|help me|illustrate|list|outline|show|summari[sz]e|talk|tell|walk";
/** Asks for a look, which may also follow a change, as in `Check that the tests pass`. */
const LOOK = `${TELL}|analy[sz]e|answer|check|confirm|consider|explore|investigate|look|review|think|trace|verify`;
const LEAD = String.raw`(?:(?:ok|okay|yes|yep|sure|great|thanks|right|then|now|so|and|also|please|just|first|next|finally|instead)[,\s]+)*(?:(?:i want|i need|i'd like|i would like) you to )?(?:please )?(?:just )?`;
const lead = new RegExp(`^${LEAD}`);

/** `Set` and `switch` ask for a change only with the value to change to, unlike `Switch to the other topic`. */
const SET_TO = /^(?:set\s+(?!(?:up|out|off|aside)\b)\S.*?\s+(?:back )?to|switch\s+(?!to\b)\S.*?\s+to)\s+\S/;
const REQUEST = new RegExp(`^(?:${CHANGE})\\s+\\S|${SET_TO.source}`);
/** Idioms that start with a verb of change and ask for none. */
const IDIOM = /^(?:make (?:sense|sure)|move on|update me|correct me|handle with|drop me|use your)\b/;
const LOOKING = new RegExp(`^(?:${LOOK})\\b`);
const TELLING = new RegExp(`^(?:${TELL})\\b`);

/** The go-ahead for a change an earlier reply described, with nothing after it that names other work. */
const GO_AHEAD = /^(?:go ahead(?: (?:and|then) (?:do|make|apply|change) (?:it|that|this|so))?|(?:do|apply) (?:it|that|this|so)|make (?:it|that|this|the) change)\b/;
/** `Go ahead and …` says nothing itself. The words after it do. */
const GO_AHEAD_AND = /^go ahead(?:,? (?:and|then)|,)(?: then| please)? (?=\S)/;
/** Picks a change an earlier reply offered, as in `Do the first one you mentioned`. */
const PICK = /^(?:do|apply|make|take) (?:the |your )?(?:same|first|second|third|last|latter|former|other|both|option \w+|(?:change|fix|rename|removal)(?= (?:that )?you ))(?: (?:one|option|change|suggestion|fix|of (?:them|those)))?(?: (?:that )?you (?:just )?(?:mentioned|suggested|described|proposed|listed|offered))?(?=$|[,.!\s])/;
/** What may follow a go-ahead and leave it one. */
const GO_AHEAD_REST = /^(?:[,\s]*(?:please|then|now|thanks|thank you|too|as well|here|everywhere|with (?:it|that|this|the (?:change|rename|fix|removal|first|second|third|last)(?: (?:one|option))?|option \w+)|for (?:the|this|that|both|all|every)\b.*|in (?:the|this|that|both|all|every)\b.*))*[.!]*$/;

const ASKED_NICELY = new RegExp(`\\b(?:can|could|would|will) (?:you|we) (?:please |just |also )?(?:${CHANGE})\\b`);
/** What softens a request, as in `Can you rename this?` and `Maybe remove it`, and leaves what is asked for. */
const NICELY = /^(?:(?:and|but|so|ok|okay|also|please|maybe|perhaps|possibly|probably|i think|i guess)[,\s]+)*(?:(?:can|could|would|will|should) (?:you|we) |(?:we|you) (?:should|could|might) |let's )?(?:(?:please|just|also|maybe|probably) )*/;
const QUESTION = /^(?:(?:and|but|so|ok|okay|hm+)[,\s]+)?(?:why|what|how|when|where|who|whose|which|is|are|am|was|were|does|did|can|could|should|would|will|has|have|had|isn't|aren't|doesn't|didn't|won't|shouldn't|do (?:we|you|i|they|these|those|the))\b/;

const EDIT = "chang|edit|touch|modif|writ|fix|commit|alter|updat|delet|remov|renam|refactor|appl|implement";
/** `Don't change anything else` keeps a request to what it names, so it forbids nothing. */
const ELSE = String.raw`(?! (?:else|other|besides|beyond|apart|except|unrelated)\b)`;
const ANYTHING = String.raw`(?:anything|any of (?:it|this|that)|any(?: code| files?)?|a thing|the code|code|the files?|files?|it|this|that|yet)\b${ELSE}`;
const CHANGES = String.raw`(?:(?:any|the|more|further|code|file|actual|real)\s+)*(?:changes?|edits?|modifications?)\b`;
/** A change of nothing the reader would notice is a limit on the work, as in `with no change to the API`. */
const SCOPE = String.raw`(?! (?:in|to|of) (?:(?:the|its|any|our|public|existing)\s+)*(?:behaviou?r|api|output|interface|semantics|signatures?|tests?)\b)`;
const NO_CHANGE = new RegExp(
  [
    String.raw`\b(?:read[- ]only|question only|just (?:asking|curious|wondering)|no (?:code |file )?(?:changes?|edits?)\b${SCOPE})`,
    String.raw`\b(?:don't|do not|never|without|avoid|not to|not going to|rather not|no need to|hold off(?: on)?|refrain from|stop)\s+(?:[\w']+ ){0,3}?(?:${EDIT})\w*\s+${ANYTHING}`,
    String.raw`\b(?:don't|do not|never|without|avoid|not to|rather not|no need to|hold off(?: on)?|refrain from|stop)\s+(?:[\w']+ ){0,2}?mak(?:e|ing)\s+${CHANGES}${SCOPE}`,
    String.raw`^(?:[\w' ]+[,;] )?(?:please )?(?:${CHANGE}|edit|touch|modify|write|commit)\s+(?:absolutely |literally )?(?:nothing\b${ELSE}|none of (?:it|this|that)\b)`,
    String.raw`\bleave (?:it|this|that|them|everything|things|all of (?:it|this)|the (?:code|files?))${ELSE} (?:all )?(?:alone|be|unchanged|untouched|as (?:it|they|that) (?:is|are|was|were)|as[- ]is)\b`,
    String.raw`\bkeep (?:it|this|that|everything|the code)${ELSE} (?:unchanged|untouched|as (?:it|that) (?:is|was)|as[- ]is)\b`,
  ].join("|"),
  "m",
);

const HEDGED = /\b(?:maybe|perhaps|possibly|probably|might|not sure|unsure|not certain|i wonder|wondering|consider|thinking (?:about|of)|i think|i guess|i suppose|either|tempted|in theory|hypothetically|suppose|imagine|pretend|let's say|(?:for (?:example|instance)|e\.g\.?|say)(?=[.!]*$)|would be (?:nice|better|good)|could be)\b/;
/** Somebody whose say a change may wait for. `If the user confirms` is a condition the code meets, so users are none. */
const PERSON = "(?:owners?|leads?|managers?|designers?|architects?|maintainers?|reviewers?|authors?|stakeholders?|colleagues?|legal|security|design|product|team|teams)";
/** A condition on the request itself, not one the code should meet, as in `Add a warning if the list is empty`. */
const GATED = new RegExp(
  String.raw`\b(?:if|unless|until|till|once|when|whenever|after|before|assuming|provided|as (?:long|soon) as|in case)\s+(?:that )?(?:we|you|i|it|this|that|they|he|she|everyone|someone|anyone|nobody|possible|needed|necessary|required|appropriate|approved|agreed|safe|ok|okay|so|not|the (?:team|author|reviewers?|tests?|build|ci|others?)|[\w']+ (?:agrees?|approves?|confirms?|says?|decides?|signs? off)|(?:(?:the|our|your|my|a|an)\s+)?(?:[\w-]+ ){0,2}${PERSON} (?:(?:is|are) (?:happy|fine|ok|okay)|agrees?|approves?|confirms?|says?|decides?|wants?|likes?|prefers?|signs? off))\b|\bsubject to\b|\bpending (?:[\w']+ ){0,2}?(?:approval|sign-?off|confirmation|agreement)\b|\bdepending on (?:what|whether|how)\b`,
);
/** With these verbs any condition is on the request, since what they do has none of its own. */
const GATED_VERB = /^(?:delete|drop|inline|merge|move|remove|rename|reorder|restore|revert|undo|swap|split)\b.*\b(?:if|unless|until|once|assuming|provided|as long as|in case|depending)\b/;
const DEFERRED = /\b(?:not (?:yet|now)|hold (?:off|on)|don't (?:start|begin|do (?:it|that|this|so|anything))|do not (?:start|begin|do (?:it|that|this|so|anything))|eventually|some ?day|at some point|later(?: on)?[.!]*$|let's (?:discuss|talk|agree|decide|think)|wait (?:for|until|till|before))\b|^(?:wait|later)\b/;

/** What a reply is made of, when a message asks for one with a verb of change. */
const ANSWER = "list|table|summary|overview|diagram|sketch|comparison|timeline|analogy|explanation|walkthrough|outline|example|case|argument|note|breakdown|picture|story|metaphor|estimate|guess|recommendation|suggestion|plan|proposal|shortlist|checklist|inventory";
const MAKES_ANSWER = new RegExp(String.raw`^(?:add|create|make|use|introduce|extract|convert|update|change)\b(?: (?:me|us))?(?: (?:it|that|this|them|your answer))?(?: (?:in)?to)? (?:(?:a|an|the|some|your|another|one|me|any|more|few|small|short|quick|simple|simpler|rough|little|brief|full|complete|concrete|existing|real|worked|tiny|basic|numbered|bulleted|markdown|step-by-step|two|three|pros and cons)\s+)*(?:${ANSWER})s?\b(?=$|[.,;:!]|\s+(?:of|for|comparing|showing|explaining|describing|listing|that|which|with|from|to|and|about|between|on|so|here|please|instead|i|we|covering|only)\b)`);
/** A change to the explanation itself, or to how it is told. */
const OF_ANSWER = /\b(?:explanation|your (?:(?:previous|last|earlier|first|second|own) )?(?:answer|reply|response|wording|reasoning|point|summary|examples?|diagram|list|outline|sketch|analysis|comparison|suggestions?)|the (?:answer|reply)|analog(?:y|ies)|jargon|plain(?:er)? (?:language|english|words|terms)|simpler (?:language|words|terms)|simple (?:language|words|terms)|layman\S*|in (?:one|a|two|a few) (?:sentences?|lines?|words?)|key points|pros and cons|trade-?offs?|(?:use|in) (?:(?:plain|simple) )?(?:english|german|french|spanish|dutch|italian|portuguese)(?=$|[.,;!]| (?:please|instead|only|here))|my (?:understanding|confusion|question|mental model)|for me|to me|more (?:detail|context)|easier to (?:understand|follow))\b/;
/** The purpose is to be told something, whatever the verb says. */
const TO_TELL = new RegExp(`\\b(?<!\\b(?:easier|simpler|harder|quicker) )(?:to|and|then|that|which|so (?:that )?(?:i|we) can|so (?:that )?(?:i|we)) (?:help (?:me )?)?(?:(?:better|also|then|just|briefly|clearly|quickly) )?(?:${TELL}|answer|demonstrate|justify|understand|see|learn|teach|convince)\\b`);
const WOULD = /\b(?:what|which|who|whatever|everything that|anything that|things that)\b[^.]*\b(?:would|could|might)\b|\bwould (?:break|happen|change|fail|look like)\b/;
/** Somewhere words are written in the code, which makes `Add a comment to explain b` a change. */
const WRITTEN = /\b(?:comments?|docs?|documentation|read ?me|doc ?strings?|js ?docs?|changelog|release notes|messages?|captions?|tooltips?|labels?|headings?|sections?|paragraphs?|guides?|pages?|screens?|components?|dialogs?|log(?:s|ging)?|tests?|files?|folder|module|class|function|api|\S+\.(?:md|txt|tsx?|jsx?|py|go|rs|html|css))\b/;
const USE = /^use\b/;
/** `Add a table to the settings page` says where it goes, so it is no part of a reply. */
const ADDED_TO = new RegExp(`^add\\b.*\\bto (?:(?:the|our|its|this|that|a|an|each|every) )?(?:\\S+ )?(?:${WRITTEN.source}|\\b(?:sidebar|header|footer|toolbar|menu|nav(?:bar)?|panel|forms?|modal|view|settings)\\b)`);
/** Verbs that can be all about a reply. After any other, `and tell me …` is a second thing asked. */
const FOR_REPLY = /^(?:use|make|create|apply|add)\b/;

/** An account of the change itself, once it is made, which leaves a request one: `Fix the form and explain what changed`. */
const REPORT = /(?:^|,? (?:and|then|and then) )(?:please )?(?:then )?(?:explain|describe|list|summari[sz]e|outline|show me|tell me)(?: to me)? (?:what (?:has |was |you(?:'ve| have)? )?(?:changed|did|done)|(?:the|your) changes(?: you (?:made|make))?)(?: and why)?[.!]*$/;
/** Work that is about the explanation, or sets the code beside it, whatever the verb says. */
const THINKING = /^(?:apply|use|extend) (?:(?:the|that|this|your) )?(?:(?:same )?(?:reasoning|critique|scrutiny|line of thought)|same (?:analysis|argument|question))\b|^use\b.*\bas (?:(?:an?|the|your) )?(?:examples?|illustration|evidence|context|background|reference)\b|\b(?:rather than|instead of) (?:making (?:any |code )?(?:changes|edits)|(?:chang|edit|modify|touch)ing (?:the |any )?(?:code|anything|files?))[.!]*$/;
/** An example made more telling. Only nouns the code under review seldom names, since `Make the list sortable` is a change. */
const BETTER_EXAMPLE = /^make (?:the|your|that|this) (?:examples?|explanation|argument|analogy|comparison|answer|reply|diagram|sketch) (?:(?:more|less|much|a bit|a little) )*(?:clear|concrete|specific|detailed|realistic|relevant|general|visual|short|simple|long|brief|shorter|longer|simpler|clearer|briefer)\b/;
/** Things made up for the reader. Where the words after them name a place in the code, they are for the code. */
const MADE_UP = /^(?:add|create|make|use|give me)\b(?: me| us)? (?:(?:an?|the|some|one|two|three|another)\s+)?(?:[\w-]+ ){0,2}?(?:(?:sample|toy|worked|hypothetical|made-up|dummy) [\w-]+|diagram|flow ?chart|call graph|walkthrough|pseudo-?code|repro(?:duction)?|demo|thought experiment|(?:test|migration|rollout|release|refactoring|implementation) plan)(?=$|[.,;:!]|\s+(?:of|for|that|which|with|from|to|in|and|about|showing|comparing|so|i|we|here|please|instead)\b)/;

const madeUp = (words: string): boolean => {
  const made = MADE_UP.exec(words);
  return made !== null && !WRITTEN.test(words.slice(made[0].length));
};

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

type Sentence =
  | "question"
  /** Asks to be shown or told. `look` may also follow a change it checks. */
  | "tell"
  | "look"
  | "change"
  | "go-ahead"
  /** A verb of change about the answer, or one whose object is unclear. */
  | "unsure"
  | "other";

function sentenceOf(words: string): Sentence {
  if (words.endsWith("?")) return "question";
  const bare = words.replace(lead, "").replace(REPORT, "");
  if (bare === "") return "look";
  const pick = PICK.exec(bare);
  if (pick !== null && GO_AHEAD_REST.test(bare.slice(pick[0].length))) return "go-ahead";
  if (QUESTION.test(words)) return "question";
  const ahead = GO_AHEAD_AND.exec(bare);
  if (ahead !== null && !GO_AHEAD.exec(bare)?.[0].includes(" and ") && !GO_AHEAD.exec(bare)?.[0].includes(" then ")) {
    const rest = sentenceOf(bare.slice(ahead[0].length));
    return rest === "other" ? "unsure" : rest;
  }
  const go = GO_AHEAD.exec(bare);
  if (go !== null) {
    const rest = bare.slice(go[0].length);
    if (TO_TELL.test(rest) || OF_ANSWER.test(rest)) return "unsure";
    return GO_AHEAD_REST.test(rest) ? "go-ahead" : "unsure";
  }
  if (TELLING.test(bare)) return "tell";
  if (LOOKING.test(bare)) return "look";
  if (IDIOM.test(bare) || !REQUEST.test(bare)) return "other";
  const written = !USE.test(bare) && WRITTEN.test(bare);
  if (THINKING.test(bare) || BETTER_EXAMPLE.test(bare) || madeUp(bare)) return TO_TELL.test(bare) ? "tell" : "unsure";
  if (TO_TELL.test(bare) && !written) return FOR_REPLY.test(bare) ? "tell" : "unsure";
  if (MAKES_ANSWER.test(bare) && !ADDED_TO.test(bare)) return WOULD.test(bare) ? "tell" : "unsure";
  if (WOULD.test(bare)) return "unsure";
  return OF_ANSWER.test(bare) && !written ? "unsure" : "change";
}

const sentencesOf = (own: string): string[] => own.split(/(?<=[.!?])\s+|\n+/).map((sentence) => sentence.replace(/^[-*•\d.)\s]+/, "").trim()).filter((sentence) => sentence !== "");

/** Whether the user's words rule a change out, whatever else they say. */
export const forbidsChange = (text: string): boolean => NO_CHANGE.test(ownWords(text));

/**
 * Whether the words ask for a change to the code, however unsure or however much else they ask. A reply to them leaves
 * something to decide, even one that answers every question in them.
 */
export function asksForChange(text: string): boolean {
  if (forbidsChange(text)) return false;
  return sentencesOf(ownWords(text)).some((sentence) => {
    const asked = sentence.replace(NICELY, "").replace(/\?$/, "");
    const kind = sentenceOf(asked);
    if (kind === "change") return !sentence.endsWith("?") || asked.length < sentence.length - 1;
    const bare = asked.replace(lead, "");
    return kind === "go-ahead" || (kind === "unsure" && REQUEST.test(bare) && !FOR_REPLY.test(bare) && !OF_ANSWER.test(bare) && !WOULD.test(bare));
  });
}

/** Where a message goes. `followsReply` says the conversation already has an answer, which "do that" can point at. */
export function routeWords(text: string, access: Access, followsReply = false): Route {
  if (access === "read-only") return { kind: "investigate", why: "You asked for an answer with no changes." };
  if (access === "change") return { kind: "change", why: "You asked for a change." };
  const own = ownWords(text);
  if (own === "") return { kind: "clarify", why: "The message only quotes other text." };
  if (NO_CHANGE.test(own)) return { kind: "investigate", why: "The message says to change nothing." };
  const sentences = sentencesOf(own);
  const kinds = sentences.map(sentenceOf);
  const has = (...wanted: readonly Sentence[]): boolean => kinds.some((kind) => wanted.includes(kind));
  if (has("change") || (has("go-ahead") && followsReply)) {
    if (has("question")) return { kind: "clarify", why: "The message both asks a question and asks for a change." };
    if (has("tell")) return { kind: "clarify", why: "The message asks for an explanation and for a change." };
    if (has("unsure")) return { kind: "clarify", why: "It isn't clear which part of the message is a change to the code." };
    if (HEDGED.test(own)) return { kind: "clarify", why: "The message isn't certain about the change." };
    if (GATED.test(own) || DEFERRED.test(own) || sentences.some((sentence) => GATED_VERB.test(sentence.replace(lead, "")))) return { kind: "clarify", why: "The message puts a condition on the change." };
    return { kind: "change", why: "The message asks for a change." };
  }
  if (has("go-ahead")) return { kind: "clarify", why: "Nothing in the conversation says which change is meant." };
  if (ASKED_NICELY.test(own)) return { kind: "clarify", why: "The message could be a question or a request." };
  if (has("question", "tell", "look")) return { kind: "investigate", why: "The message asks a question." };
  if (has("unsure")) return { kind: "clarify", why: "The message may be about the answer, not the code." };
  return { kind: "clarify", why: "The message doesn't say whether to change anything." };
}
