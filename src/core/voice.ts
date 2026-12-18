/**
 * The length and voice rules an item's words are held to, and the voice rules a chapter's title and blurb are held to,
 * as pure checks on text. `review validate` and `review commit` report what they find as warnings.
 * `skills/use-review/references/voice.md` teaches the same rules.
 */
import { sectionWords } from "./addedSections";
import { repeatedExamples } from "./decisions/repeated";
import { toPointer } from "./parse";
import type { Story } from "./reading";
import { issue, type Chapter, type DiveContent, type Issue, type ItemContent, type PrDescription, type PrStanding } from "./types";

/** The words `style` warns about. `skills/use-review/references/voice.md` must list the same words. */
export const BANNED_WORDS: readonly string[] = [
  "additionally",
  "crucial",
  "delve",
  "enduring",
  "enhance",
  "facilitate",
  "foster",
  "garner",
  "interplay",
  "intricate",
  "leverage",
  "numerous",
  "pivotal",
  "showcase",
  "tapestry",
  "testament",
  "utilize",
  "vibrant",
];

/**
 * The limits `over_limit` warns about. Past `sections` an item is refused, since the page has room for no more. `prTitle`
 * and `prBodyWords` hold the review's PR description, whose title is counted in characters as it is pasted.
 */
export const LIMITS = { title: 90, summarySentences: 3, whySentences: 3, open: 3, excerpts: 3, sections: 3, prTitle: 72, prBodyWords: 150 } as const;

/** The most words the `why` of a reading-order group may hold. A longer one is an error, so the commit is refused. */
export const WHY_WORDS = 5;

/** The limits `over_limit` warns about in a dive. */
export const DIVE_LIMITS = { topicWords: 6, answerSentences: 2, detailWords: 150, snippets: 2 } as const;

/** A stretch of an item's prose: plain words, or what sat between a pair of backticks. */
export type ProseSpan = { readonly code: boolean; readonly text: string };

/**
 * `text` cut at each pair of backticks. What sits inside a pair is code or an exact UI string: the window draws it in
 * the code face, and no rule below reads it. A backtick with no partner, and a pair with nothing inside, are plain text.
 * Pairs are taken in turn from the left, so an empty pair never lends its second backtick to the words after it. Both
 * backticks of a pair sit on one line, so a stray one in each of two paragraphs never makes code of the words between.
 */
export function proseSpans(text: string): ProseSpan[] {
  const spans: ProseSpan[] = [];
  let end = 0;
  for (const match of text.matchAll(/`([^`\n]*)`/g)) {
    const code = match[1] ?? "";
    if (code === "") continue;
    if (match.index > end) spans.push({ code: false, text: text.slice(end, match.index) });
    spans.push({ code: true, text: code });
    end = match.index + match[0].length;
  }
  if (end < text.length) spans.push({ code: false, text: text.slice(end) });
  return spans;
}

/** `text` with the backticks taken off each piece of code, for a place that shows one plain line. */
export function plainProse(text: string): string {
  return proseSpans(text)
    .map((span) => span.text)
    .join("");
}

/** `text` with each piece of code taken out. Its backticks stay, so a sentence can still start or end at one. */
function withoutCode(text: string): string {
  return proseSpans(text)
    .map((span) => (span.code ? "``" : span.text))
    .join("");
}

/**
 * Where a sentence ends: at `.`, `!` or `?`, then any closing quote or bracket, then the end of the text or whitespace
 * and a capital letter, a digit, a quote or a backtick. So "e.g. the form" and "saveFailure.ts" end none. A run of
 * marks is matched from its first mark only, so a long run is read once.
 */
const SENTENCE_END = /(?<![.!?])[.!?]+["')\]\u201D\u2019]*(?=\s+[\p{Lu}\d"'`\u201C\u2018]|\s*$)/gu;

/**
 * The sentences `text` holds, each trimmed. A mark inside inline code ends no sentence, and the code stays in the
 * sentence it sits in. Text that ends without a full stop is one more.
 */
function sentences(text: string): string[] {
  const code: [number, number][] = [];
  let at = 0;
  for (const span of proseSpans(text)) {
    const length = span.code ? span.text.length + 2 : span.text.length;
    if (span.code) code.push([at, at + length]);
    at += length;
  }
  const found: string[] = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    if (code.some(([from, to]) => match.index >= from && match.index < to)) continue;
    const end = match.index + match[0].length;
    found.push(text.slice(start, end).trim());
    start = end;
  }
  const rest = text.slice(start).trim();
  return rest === "" ? found : [...found, rest];
}

/** How many sentences `text` holds, inline code aside. Text that ends without a full stop still counts as one. */
export function sentenceCount(text: string): number {
  return sentences(text).length;
}

/** How many words `text` holds, split on whitespace. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== "").length;
}

export type StyleRule = "em_dash" | "en_dash" | "curly_quote" | "banned_word" | "bold_label";

/** One thing `style` found in a piece of prose: the rule, the text that broke it, and the message that names it. */
export type StyleFinding = { readonly rule: StyleRule; readonly found: string; readonly message: string };

/**
 * A banned word with its plain endings: `s`, `es`, `d`, `ed` and `ing`. A word that ends in `e` drops it before `ing`, and one
 * that ends in `y` swaps it for `ies`.
 */
const forms = (word: string): string =>
  `${word}(?:s|es|d|ed|ing)?${word.endsWith("e") ? `|${word.slice(0, -1)}ing` : ""}${word.endsWith("y") ? `|${word.slice(0, -1)}ies` : ""}`;

/** Each rule finds the first text that breaks it and says so. `find` reads prose with its inline code already out. */
const STYLE_RULES: readonly { readonly rule: StyleRule; readonly find: RegExp; readonly say: (found: string) => string }[] = [
  { rule: "em_dash", find: /\u2014/u, say: (found) => `an em dash (${found}); use a full stop or a comma` },
  // A range such as 3 to 5 written with an en dash has no space beside the dash, and is left alone.
  { rule: "en_dash", find: /(?<=\s)\u2013|\u2013(?=\s)/u, say: (found) => `an en dash used as a dash (${found}); use a full stop or a comma` },
  { rule: "curly_quote", find: /[\u201C\u201D\u2018\u2019]/u, say: (found) => `a curly quote (${found}); use a straight one` },
  { rule: "banned_word", find: new RegExp(`\\b(?:${BANNED_WORDS.map(forms).join("|")})\\b`, "iu"), say: (found) => `"${found}" is a banned word; use a plain one` },
  // A line that opens, after any list marker, with a bold run that ends in a colon or has one straight after it.
  { rule: "bold_label", find: /(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?)\*\*[^*\n]*(?::\*\*|\*\*:)/mu, say: (found) => `a bold label opens a line (${found}); write a sentence` },
];

/** What `style` finds in one piece of prose: at most one finding for each rule, with inline code skipped. */
export function styleFindings(text: string): StyleFinding[] {
  const prose = withoutCode(text);
  return STYLE_RULES.flatMap(({ rule, find, say }) => {
    const found = find.exec(prose)?.[0];
    return found === undefined ? [] : [{ rule, found, message: say(found) }];
  });
}

/**
 * The fields of an item that hold prose an agent wrote, each with its JSON pointer. The user's own words in a quote's
 * `answer` are left out, and so are code, file paths, test names and a diagram's source.
 */
function proseFields(c: ItemContent<unknown>): { readonly pointer: string; readonly text: string }[] {
  const fields: (readonly [pointer: string, text: string | null])[] = [
    ["/title", c.title],
    ["/summary", c.summary],
    ["/history", c.history],
    ...c.quotes.map((q, i) => [`/quotes/${i}/question`, q.question] as const),
    ...c.notRuled.map((text, i) => [`/notRuled/${i}`, text] as const),
    ...c.pros.map((text, i) => [`/pros/${i}`, text] as const),
    ...c.cons.map((text, i) => [`/cons/${i}`, text] as const),
    ...c.open.map((text, i) => [`/open/${i}`, text] as const),
    ...c.excerpts.map((x, i) => [`/excerpts/${i}/caption`, x.caption] as const),
    ...c.tests.flatMap((t, i) => [[`/tests/${i}/proves`, t.proves] as const, [`/tests/${i}/mutation`, t.mutation] as const]),
    ["/arch/caption", c.arch?.caption ?? null],
    ...c.shots.flatMap((s, i) => [[`/shots/${i}/label`, s.label] as const, [`/shots/${i}/note`, s.note] as const]),
    ["/noShots", c.noShots],
    ["/why", c.why],
    ["/steps/setup", c.steps?.setup ?? null],
    ...(c.steps?.do ?? []).map((text, i) => [`/steps/do/${i}`, text] as const),
    ["/steps/see", c.steps?.see ?? null],
    ["/noEvidence", c.noEvidence],
    ...Object.entries(c.fileNotes).map(([path, text]) => [toPointer(["fileNotes", path]), text] as const),
    ...c.sections.flatMap((section, i) => sectionWords(section).map(({ pointer, text }) => [`/sections/${i}${pointer}`, text] as const)),
    ...storyWords(c.story).map(({ pointer, text }) => [pointer, text] as const),
  ];
  return fields.flatMap(([pointer, text]) => (text === null ? [] : [{ pointer, text }]));
}

/**
 * The prose of an item's story, each with its pointer under `/story`. Example inputs and states are illustrated values,
 * like code, so only their labels and explanations are read; documentation links are names and URLs, and are left out.
 */
function storyWords(story: Story | undefined): { readonly pointer: string; readonly text: string; readonly said: boolean }[] {
  const blocks = (story?.blocks ?? []).flatMap((block, i) => {
    const at = `/story/blocks/${i}`;
    switch (block.kind) {
      case "paragraph":
      case "inference":
        return [{ pointer: `${at}/text`, text: block.text, said: true }];
      case "detail":
        return [{ pointer: `${at}/title`, text: block.title, said: false }, { pointer: `${at}/text`, text: block.text, said: true }];
      case "concern":
        return [{ pointer: `${at}/text`, text: block.text, said: true }, ...(block.fix === undefined ? [] : [{ pointer: `${at}/fix`, text: block.fix, said: false }])];
      case "example":
        return [
          { pointer: `${at}/title`, text: block.title, said: false },
          ...block.cases.flatMap((c, j) => [
            { pointer: `${at}/cases/${j}/label`, text: c.label, said: false },
            ...(c.explanation === undefined ? [] : [{ pointer: `${at}/cases/${j}/explanation`, text: c.explanation, said: true }]),
          ]),
        ];
      case "excerpt":
        return [];
    }
  });
  const lists = (["learn", "cases", "knowledge"] as const).flatMap((field) => (story?.[field] ?? []).map((text, i) => ({ pointer: `/story/${field}/${i}`, text, said: false })));
  return [...blocks, ...lists];
}

/** A sentence as it is compared with another: its words in lower case, without the mark that ends it. */
const asSaid = (sentence: string): string =>
  sentence
    .toLowerCase()
    .replace(/[.!?"')\]]+$/, "")
    .replace(/\s+/g, " ")
    .trim();

/** Shorter sentences say too little for one to repeat another. */
const REPEAT_WORDS = 4;

/**
 * A `style` warning for the why, and for each added section, that says again a sentence of the summary, the why or a
 * section before it. Each place is named once, at the first sentence it repeats.
 */
function repeatIssues(c: ItemContent<unknown>, warn: (message: string, pointer: string) => Issue): Issue[] {
  const places: { readonly pointer: string; readonly name: string; readonly said: readonly string[] }[] = [
    { pointer: "/summary", name: "the summary", said: sentences(c.summary) },
    { pointer: "/why", name: "the why", said: c.why === null ? [] : sentences(c.why) },
    ...c.sections.map((section, i) => ({
      pointer: `/sections/${i}`,
      name: `the section at /sections/${i}`,
      // A title names the section, and a table cell is a value, so neither is a sentence that could repeat one.
      said: sectionWords(section).flatMap(({ pointer, text }) => (/^\/(?:title|columns|rows)\b/.test(pointer) ? [] : sentences(text))),
    })),
    // A story block's running prose; a title, label, fix or question names or asks rather than says.
    ...storyWords(c.story).flatMap(({ pointer, text, said }) => (said ? [{ pointer, name: `the story block at ${pointer.replace(/\/[^/]+$/, "")}`, said: sentences(text) }] : [])),
  ];
  const issues: Issue[] = [];
  places.forEach((place, i) => {
    for (const sentence of place.said) {
      if (wordCount(sentence) < REPEAT_WORDS) continue;
      const other = places.slice(0, i).find((p) => p.said.some((s) => asSaid(s) === asSaid(sentence)));
      if (other === undefined) continue;
      issues.push(warn(`"${sentence}" says again what ${other.name} says; say it once`, place.pointer));
      return;
    }
  });
  return issues;
}

/** The length and voice warnings for one item's words. `file` is the working copy path the issues name. */
export function voiceIssues(content: ItemContent<unknown>, file: string): Issue[] {
  const warn = (code: "over_limit" | "style", message: string, pointer: string): Issue => issue(code, message, { file, pointer, severity: "warning" });
  const issues: Issue[] = [];

  // A title is counted as the user reads it, so the backticks around its code cost nothing.
  const characters = Array.from(plainProse(content.title)).length;
  if (characters > LIMITS.title) issues.push(warn("over_limit", `the title is ${characters} characters, over the limit of ${LIMITS.title}; cut it`, "/title"));
  const sentences = sentenceCount(content.summary);
  if (sentences > LIMITS.summarySentences) {
    issues.push(warn("over_limit", `the summary is ${sentences} sentences, over the limit of ${LIMITS.summarySentences}; cut it, or split the item`, "/summary"));
  }
  const whySentences = content.why === null ? 0 : sentenceCount(content.why);
  if (whySentences > LIMITS.whySentences) {
    issues.push(warn("over_limit", `the why is ${whySentences} sentences, over the limit of ${LIMITS.whySentences}; keep the reason that decided it`, "/why"));
  }
  if (content.open.length > LIMITS.open) {
    issues.push(warn("over_limit", `the item asks ${content.open.length} open questions, over the limit of ${LIMITS.open}; keep the ones the user must answer, or split the item`, "/open"));
  }
  if (content.excerpts.length > LIMITS.excerpts && !repeatedExamples(content.files, content.excerpts, LIMITS.excerpts)) {
    issues.push(warn("over_limit", `the item has ${content.excerpts.length} excerpts, over the limit of ${LIMITS.excerpts}; keep the ones that carry the change, or split the item`, "/excerpts"));
  }

  for (const { pointer, text } of proseFields(content)) {
    for (const finding of styleFindings(text)) issues.push(warn("style", finding.message, pointer));
  }
  issues.push(...repeatIssues(content, (message, pointer) => warn("style", message, pointer)));
  return issues;
}

/**
 * The voice warnings for a review's chapters, in the order `review.json` lists them. A chapter's title and blurb are
 * prose an agent wrote, so `style` reads them. No limit applies to a chapter. `file` is the manifest's path.
 */
export function chapterVoiceIssues(chapters: readonly Chapter[], file: string): Issue[] {
  return chapters.flatMap((chapter, i) =>
    (["title", "blurb"] as const).flatMap((field) =>
      styleFindings(chapter[field]).map((finding) => issue("style", finding.message, { file, pointer: `/chapters/${i}/${field}`, severity: "warning" })),
    ),
  );
}

/**
 * `text` without its fenced code blocks, which hold code and not prose. A fence opens on a line of three backticks or
 * three tildes, and one that is never closed runs to the end.
 */
function withoutFences(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const mark = /^[ \t]*(```|~~~)/.exec(line)?.[1] ?? null;
    if (fence === null && mark !== null) fence = mark;
    else if (fence !== null && mark === fence) fence = null;
    else if (fence === null) kept.push(line);
  }
  return kept.join("\n");
}

/**
 * The length and voice warnings for a dive. Fenced code in `detail` is neither counted nor checked, inline code is not
 * checked, and no snippet's `code` is read. `file` is the path the issues name.
 */
export function diveIssues(content: DiveContent, file: string): Issue[] {
  const warn = (code: "over_limit" | "style", message: string, pointer: string): Issue => issue(code, message, { file, pointer, severity: "warning" });
  const issues: Issue[] = [];
  const detail = content.detail === null ? null : withoutFences(content.detail);

  const topicWords = wordCount(content.topic);
  if (topicWords > DIVE_LIMITS.topicWords) issues.push(warn("over_limit", `the topic is ${topicWords} words; a dive's topic is at most ${DIVE_LIMITS.topicWords}`, "/topic"));
  const sentences = sentenceCount(content.answer);
  if (sentences > DIVE_LIMITS.answerSentences) issues.push(warn("over_limit", `the answer is ${sentences} sentences; a dive's answer is at most ${DIVE_LIMITS.answerSentences}`, "/answer"));
  const detailWords = detail === null ? 0 : wordCount(detail);
  if (detailWords > DIVE_LIMITS.detailWords) issues.push(warn("over_limit", `the detail is ${detailWords} words; a dive's detail is at most ${DIVE_LIMITS.detailWords}`, "/detail"));
  if (content.snippets.length > DIVE_LIMITS.snippets) issues.push(warn("over_limit", `the dive has ${content.snippets.length} snippets; a dive has at most ${DIVE_LIMITS.snippets}`, "/snippets"));

  const prose: (readonly [pointer: string, text: string | null])[] = [
    ["/topic", content.topic],
    ["/answer", content.answer],
    ["/detail", detail],
    ...content.snippets.map((snippet, i) => [`/snippets/${i}/caption`, snippet.caption] as const),
  ];
  for (const [pointer, text] of prose) {
    for (const finding of text === null ? [] : styleFindings(text)) issues.push(warn("style", finding.message, pointer));
  }
  return issues;
}

/**
 * The length and voice warnings for a review's PR description. The title is counted as it is pasted, backticks and all.
 * Fenced code in the body is neither counted nor checked, and inline code is not checked. `file` is the manifest's path.
 */
export function prIssues(pr: PrDescription, file: string): Issue[] {
  const warn = (code: "over_limit" | "style", message: string, pointer: string): Issue => issue(code, message, { file, pointer, severity: "warning" });
  const issues: Issue[] = [];
  const body = withoutFences(pr.body);
  const characters = Array.from(pr.title).length;
  if (characters > LIMITS.prTitle) issues.push(warn("over_limit", `the PR title is ${characters} characters, over the limit of ${LIMITS.prTitle}; cut it`, "/pr/title"));
  const words = wordCount(body);
  if (words > LIMITS.prBodyWords) issues.push(warn("over_limit", `the PR body is ${words} words, over the limit of ${LIMITS.prBodyWords}; say what the branch does and why, then how it was checked`, "/pr/body"));
  for (const [pointer, text] of [["/pr/title", pr.title], ["/pr/body", body]] as const) {
    for (const finding of styleFindings(text)) issues.push(warn("style", finding.message, pointer));
  }
  return issues;
}

/** How a review's PR description stands for Tighten, from the stored words. `null` is a review whose author wrote none. */
export const prStanding = (pr: PrDescription | null): PrStanding => (pr === null ? "missing" : prIssues(pr, "review.json").length > 0 ? "warned" : "ok");

/**
 * The voice warnings for an agent's reply on a comment chain. No length limit applies, and fenced and inline code are not
 * checked. The issues name the reply as their file.
 */
export function replyIssues(text: string): Issue[] {
  return styleFindings(withoutFences(text)).map((finding) => issue("style", finding.message, { file: "reply", severity: "warning" }));
}
