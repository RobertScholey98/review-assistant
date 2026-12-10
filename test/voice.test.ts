import { describe, expect, it } from "vitest";
import type { ChapterN, DiveContent, DiveSnippet, ItemContent } from "../src/core/types";
import { DIVE_LIMITS, diveIssues, plainProse, proseSpans, sentenceCount, styleFindings, voiceIssues, WHY_WORDS, wordCount } from "../src/core/voice";

const FILE = "items/order-save-banner/item.json";

const item = (fields: Partial<ItemContent<string>> = {}): ItemContent<string> => ({
  chapter: 1 as ChapterN,
  title: "A failed save shows on the order form",
  visible: true,
  ruling: "not-ruled",
  partly: false,
  summary: "The form keeps what you typed.",
  history: null,
  quotes: [],
  notRuled: [],
  pros: [],
  cons: [],
  open: [],
  excerpts: [],
  tests: [],
  arch: null,
  shots: [],
  noShots: null,
  why: null,
  steps: null,
  evidenceLead: null,
  noEvidence: null,
  fileNotes: {},
  sections: [],
  files: ["src/orders/OrderForm.tsx"],
  ...fields,
});

/** What the checks say of an item, as the lines an agent reads: the code, where, and the message. */
const found = (fields: Partial<ItemContent<string>>) => voiceIssues(item(fields), FILE).map((i) => [i.code, i.pointer, i.message]);
const excerpt = (n: number) => ({ file: `src/orders/part${n}.ts`, caption: `Part ${n}.`, before: null, after: `export const part = ${n};` });

describe("over_limit", () => {
  it("warns about a title over 90 characters, counted in code points", () => {
    expect(found({ title: "a".repeat(90) })).toEqual([]);
    expect(found({ title: "\uD83D\uDE00".repeat(90) })).toEqual([]);
    expect(found({ title: "a".repeat(91) })).toEqual([["over_limit", "/title", "the title is 91 characters, over the limit of 90; cut it"]]);
  });

  it("counts a title as it shows, without the backticks around its code", () => {
    expect(found({ title: `\`Toast\` is renamed \`Notice\` ${"a".repeat(66)}` })).toEqual([]);
    expect(found({ title: `\`Toast\` is renamed \`Notice\` ${"a".repeat(67)}` })).toEqual([["over_limit", "/title", "the title is 91 characters, over the limit of 90; cut it"]]);
  });

  it("warns about a summary over 3 sentences", () => {
    expect(found({ summary: "A save can fail. The form stays. A banner says why." })).toEqual([]);
    expect(found({ summary: "A save can fail. The form stays. A banner says why. Save works again." })).toEqual([
      ["over_limit", "/summary", "the summary is 4 sentences, over the limit of 3; cut it, or split the item"],
    ]);
  });

  it("warns about more than 3 open questions", () => {
    expect(found({ open: ["One?", "Two?", "Three?"] })).toEqual([]);
    expect(found({ open: ["One?", "Two?", "Three?", "Four?"] })).toEqual([
      ["over_limit", "/open", "the item asks 4 open questions, over the limit of 3; keep the ones the user must answer, or split the item"],
    ]);
  });

  it("warns about more than 3 excerpts", () => {
    expect(found({ excerpts: [1, 2, 3].map(excerpt) })).toEqual([]);
    expect(found({ excerpts: [1, 2, 3, 4].map(excerpt) })).toEqual([
      ["over_limit", "/excerpts", "the item has 4 excerpts, over the limit of 3; keep the ones that carry the change, or split the item"],
    ]);
  });

  it("warns about a why over 3 sentences", () => {
    expect(found({ why: "One. Two. Three." })).toEqual([]);
    expect(found({ why: "One. Two. Three. Four." })).toEqual([["over_limit", "/why", "the why is 4 sentences, over the limit of 3; keep the reason that decided it"]]);
  });

  it("is a warning that names the item's file", () => {
    expect(voiceIssues(item({ title: "a".repeat(91) }), FILE)).toEqual([
      { code: "over_limit", severity: "warning", message: "the title is 91 characters, over the limit of 90; cut it", file: FILE, pointer: "/title" },
    ]);
  });
});

describe("a repeated sentence", () => {
  const summary = "The form keeps what you typed. A failed save shows a banner.";

  it("warns when the why says again a sentence of the summary, in any case and spacing", () => {
    expect(found({ summary, why: "A failed  save shows a BANNER! Nothing typed should be lost." })).toEqual([
      ["style", "/why", '"A failed  save shows a BANNER!" says again what the summary says; say it once'],
    ]);
  });

  it("warns when a section says again a sentence of the summary, the why or a section before it, once for each section", () => {
    const why = "Retyping an order is what users complained about most.";
    expect(
      found({
        summary,
        why,
        sections: [
          { type: "Note", key: "aside", title: "Aside", text: `${why} It came up twice.` },
          { type: "BeforeAfter", key: "change", title: "Change", before: "The form cleared itself.", after: "The form keeps what you typed." },
          { type: "Points", key: "points", title: "Points", points: ["It came up twice in support tickets.", "The form cleared itself."] },
        ],
      }),
    ).toEqual([
      ["style", "/sections/0", `"${why}" says again what the why says; say it once`],
      ["style", "/sections/1", '"The form keeps what you typed." says again what the summary says; say it once'],
      ["style", "/sections/2", '"The form cleared itself." says again what the section at /sections/1 says; say it once'],
    ]);
  });

  it("splits a sentence as sentenceCount does, so a full stop inside code ends none", () => {
    const said = "The banner reads `Save failed. Try again` in red.";
    expect(sentenceCount(said)).toBe(1);
    expect(found({ summary: said, why: said })).toEqual([["style", "/why", `"${said}" says again what the summary says; say it once`]]);
  });

  it("leaves a short sentence, a title, a table cell and a different sentence alone", () => {
    expect(
      found({
        summary: "It works. The form keeps what you typed.",
        why: "It works. The banner says what failed.",
        sections: [
          { type: "Note", key: "aside", title: "The form keeps what you typed.", text: "Nothing else changed here." },
          { type: "Table", key: "cases", title: "Cases", columns: ["Case", "What happens"], rows: [["A failed save", "The form keeps what you typed."]] },
        ],
      }),
    ).toEqual([]);
  });
});

describe("sentenceCount", () => {
  it("counts a sentence at each full stop, question mark or exclamation mark that a new sentence follows", () => {
    expect(sentenceCount("Does it save? Yes! It does.")).toBe(3);
    expect(sentenceCount("It waits 3.2 s. 4 tries follow.")).toBe(2);
    expect(sentenceCount("")).toBe(0);
  });

  it("reads past a full stop inside an abbreviation or a file name", () => {
    expect(sentenceCount("Open a form, e.g. the form for orders, and save.")).toBe(1);
    expect(sentenceCount("saveFailure.ts builds the message. The form shows it.")).toBe(2);
    expect(sentenceCount("It waits... then it goes.")).toBe(1);
    expect(sentenceCount("It waits... Then it goes.")).toBe(2);
  });

  it("ends a sentence at a closing quote or bracket", () => {
    expect(sentenceCount('The banner reads "Saved." The form stays.')).toBe(2);
    expect(sentenceCount("It retries (three times.) Then it stops.")).toBe(2);
  });

  it("counts text that ends without a full stop", () => {
    expect(sentenceCount("It saves the order")).toBe(1);
    expect(sentenceCount("It saves. Then it closes")).toBe(2);
  });

  it("skips a full stop inside inline code, and starts a sentence at a backtick", () => {
    expect(sentenceCount("The catch block calls `form.reset(). Then` once.")).toBe(1);
    expect(sentenceCount("It calls `reset()`. `submit()` follows.")).toBe(2);
  });
});

describe("a long run of marks", () => {
  it("is counted in one pass", () => {
    const started = performance.now();
    expect(sentenceCount(`${".".repeat(200_000)} then save`)).toBe(1);
    expect(sentenceCount(`It saves${"!".repeat(200_000)} Then it closes.`)).toBe(2);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("wordCount", () => {
  it("counts words split on whitespace, however much of it there is", () => {
    expect(wordCount("Back keeps your place")).toBe(4);
    expect(wordCount("  Same   failed-save\tpath ")).toBe(3);
    expect(wordCount("   ")).toBe(0);
    expect(WHY_WORDS).toBe(5);
  });
});

describe("proseSpans", () => {
  it("cuts prose at each pair of backticks", () => {
    expect(proseSpans("It calls `form.reset()` and shows `Couldn't save`.")).toEqual([
      { code: false, text: "It calls " },
      { code: true, text: "form.reset()" },
      { code: false, text: " and shows " },
      { code: true, text: "Couldn't save" },
      { code: false, text: "." },
    ]);
    expect(proseSpans("`reset()` runs first")).toEqual([
      { code: true, text: "reset()" },
      { code: false, text: " runs first" },
    ]);
  });

  it("leaves a backtick with no partner, and an empty pair, as plain text", () => {
    expect(proseSpans("A lone ` stays")).toEqual([{ code: false, text: "A lone ` stays" }]);
    expect(proseSpans("An empty `` pair")).toEqual([{ code: false, text: "An empty `` pair" }]);
    expect(proseSpans("An empty `` pair, then `reset()`")).toEqual([
      { code: false, text: "An empty `` pair, then " },
      { code: true, text: "reset()" },
    ]);
    expect(proseSpans("")).toEqual([]);
  });

  it("keeps a pair on one line, so a stray backtick in each of two paragraphs makes no code", () => {
    expect(proseSpans("A stray ` opens here.\n\nIt stays as it was.\n\nAnother ` ends there.")).toEqual([
      { code: false, text: "A stray ` opens here.\n\nIt stays as it was.\n\nAnother ` ends there." },
    ]);
    expect(proseSpans("A stray ` opens here.\r\nAnother ` ends there.")).toEqual([{ code: false, text: "A stray ` opens here.\r\nAnother ` ends there." }]);
    expect(proseSpans("A stray ` opens here.\nThen `reset()` runs, and a last ` stays.")).toEqual([
      { code: false, text: "A stray ` opens here.\nThen " },
      { code: true, text: "reset()" },
      { code: false, text: " runs, and a last ` stays." },
    ]);
  });

  it("gives one plain line with the backticks off", () => {
    expect(plainProse("`describeSaveFailure` names the cause")).toBe("describeSaveFailure names the cause");
    expect(plainProse("No code here")).toBe("No code here");
  });
});

describe("style", () => {
  it("warns about an em dash", () => {
    expect(found({ summary: "The form stays \u2014 nothing is lost." })).toEqual([["style", "/summary", "an em dash (\u2014); use a full stop or a comma"]]);
    expect(found({ summary: "The form stays, and nothing is lost." })).toEqual([]);
  });

  it("warns about an en dash used as a dash, and leaves a range alone", () => {
    expect(found({ cons: ["It is slower \u2013 by a second."] })).toEqual([["style", "/cons/0", "an en dash used as a dash (\u2013); use a full stop or a comma"]]);
    expect(found({ cons: ["It is slower\u2013 by a second."] })).toEqual([["style", "/cons/0", "an en dash used as a dash (\u2013); use a full stop or a comma"]]);
    expect(found({ cons: ["It retries 3\u20135 times."] })).toEqual([]);
  });

  it("warns about a curly quote", () => {
    expect(found({ pros: ["It\u2019s kept."] })).toEqual([["style", "/pros/0", "a curly quote (\u2019); use a straight one"]]);
    expect(found({ pros: ["The banner reads \u201CSaved\u201D."] })).toEqual([["style", "/pros/0", "a curly quote (\u201C); use a straight one"]]);
    expect(found({ pros: ["It's kept, and the banner reads \"Saved\"."] })).toEqual([]);
  });

  it("warns about a banned word as a whole word, in any case, with its plain endings", () => {
    expect(found({ summary: "The page showcased the banner." })).toEqual([["style", "/summary", '"showcased" is a banned word; use a plain one']]);
    expect(found({ summary: "Two stores are interplaying." })).toEqual([["style", "/summary", '"interplaying" is a banned word; use a plain one']]);
    expect(found({ summary: "Additionally, the form stays." })).toEqual([["style", "/summary", '"Additionally" is a banned word; use a plain one']]);
    expect(found({ summary: "The form is leveraging the store." })).toEqual([["style", "/summary", '"leveraging" is a banned word; use a plain one']]);
    expect(found({ summary: "Two tapestries hang there." })).toEqual([["style", "/summary", '"tapestries" is a banned word; use a plain one']]);
    expect(found({ summary: "The delvers praised its robustness and its enhancement." })).toEqual([]);
  });

  it("warns about a bold label that opens a line, and leaves other bold alone", () => {
    expect(found({ history: "**Why:** it failed" })).toEqual([["style", "/history", "a bold label opens a line (**Why:**); write a sentence"]]);
    expect(found({ history: "It failed twice.\n- **Why**: the date was in the past" })).toEqual([["style", "/history", "a bold label opens a line (**Why**:); write a sentence"]]);
    expect(found({ history: "It failed, and the **why:** is below." })).toEqual([]);
    expect(found({ history: "**The first version.** It kept the toast." })).toEqual([]);
  });

  it("reads every field that holds an agent's prose", () => {
    const mark = "It stays \u2014 as it was.";
    const issues = voiceIssues(
      item({
        title: mark,
        summary: mark,
        history: mark,
        quotes: [{ question: mark, answer: null, date: null, source: null }],
        notRuled: [mark],
        pros: [mark],
        cons: ["A plain cost.", mark],
        open: [mark],
        excerpts: [{ file: "src/a.ts", caption: mark, before: null, after: null }],
        tests: [{ file: "test/a.test.ts", name: "keeps the form", kind: null, proves: mark, mutation: mark }],
        arch: { caption: mark, before: null, after: null },
        shots: [{ label: mark, before: null, after: "after.png", same: false, note: mark }],
        noShots: mark,
      }),
      FILE,
    );
    expect(issues.map((i) => [i.code, i.pointer])).toEqual([
      ["style", "/title"],
      ["style", "/summary"],
      ["style", "/history"],
      ["style", "/quotes/0/question"],
      ["style", "/notRuled/0"],
      ["style", "/pros/0"],
      ["style", "/cons/1"],
      ["style", "/open/0"],
      ["style", "/excerpts/0/caption"],
      ["style", "/tests/0/proves"],
      ["style", "/tests/0/mutation"],
      ["style", "/arch/caption"],
      ["style", "/shots/0/label"],
      ["style", "/shots/0/note"],
      ["style", "/noShots"],
    ]);
  });

  it("reads the why, the steps, the evidence fields and the words of each added section", () => {
    const mark = "Stays — put.";
    const issues = voiceIssues(
      item({
        why: mark,
        steps: { setup: mark, do: ["Open the form.", mark], see: mark },
        noEvidence: mark,
        files: ["src/orders/OrderForm.tsx"],
        fileNotes: { "src/orders/OrderForm.tsx": mark },
        sections: [
          { type: "Costs", key: "costs", cons: null },
          { type: "BeforeAfter", key: "change", title: mark, before: mark, after: "Plain." },
          { type: "Table", key: "names", title: "Names", columns: ["Old", mark], rows: [["a", mark]] },
          { type: "Points", key: "points", title: "Points", points: [mark] },
          { type: "Note", key: "aside", title: "Aside", text: mark },
        ],
      }),
      FILE,
    );
    expect(issues.map((i) => [i.code, i.pointer])).toEqual([
      ["style", "/why"],
      ["style", "/steps/setup"],
      ["style", "/steps/do/1"],
      ["style", "/steps/see"],
      ["style", "/noEvidence"],
      ["style", "/fileNotes/src~1orders~1OrderForm.tsx"],
      ["style", "/sections/1/title"],
      ["style", "/sections/1/before"],
      ["style", "/sections/2/columns/1"],
      ["style", "/sections/2/rows/0/1"],
      ["style", "/sections/3/points/0"],
      ["style", "/sections/4/text"],
    ]);
  });

  it("skips the user's own words, code, paths, names and a diagram's source", () => {
    const marks = "Yes \u2014 it\u2019s crucial \u2013 really.\n**Now:** go";
    expect(
      found({
        quotes: [{ question: "Should the form stay?", answer: marks, date: marks, source: marks }],
        excerpts: [{ file: "src/a.ts", caption: "The catch block.", before: marks, after: marks }],
        tests: [{ file: "test/a.test.ts", name: marks, kind: marks, proves: "The form stays.", mutation: null }],
        arch: { caption: null, before: { kind: "text", src: marks }, after: { kind: "text", src: marks } },
      }),
    ).toEqual([]);
    // The same words in a field an agent writes draw every rule.
    expect(styleFindings(marks).map((f) => [f.rule, f.found])).toEqual([
      ["em_dash", "\u2014"],
      ["en_dash", "\u2013"],
      ["curly_quote", "\u2019"],
      ["banned_word", "crucial"],
      ["bold_label", "**Now:**"],
    ]);
  });

  it("skips text between backticks", () => {
    expect(found({ summary: "The banner reads `Couldn\u2019t save \u2014 leverage the form`." })).toEqual([]);
    expect(found({ summary: "The banner reads Couldn\u2019t save." })).toEqual([["style", "/summary", "a curly quote (\u2019); use a straight one"]]);
  });

  it("reads the words between two stray backticks on different lines", () => {
    expect(found({ history: "A stray ` opens here.\n\nIt stays \u2014 as it was.\n\nAnother ` ends there." })).toEqual([["style", "/history", "an em dash (\u2014); use a full stop or a comma"]]);
    expect(sentenceCount("A stray ` opens here.\nIt stays. It goes.\nAnother ` ends there.")).toBe(4);
  });

  it("gives at most one issue for each rule in each field", () => {
    expect(found({ summary: "It stays \u2014 as it was \u2014 and they leverage it. They utilize it, and it\u2019s \u201Cfine\u201D." })).toEqual([
      ["style", "/summary", "an em dash (\u2014); use a full stop or a comma"],
      ["style", "/summary", "a curly quote (\u2019); use a straight one"],
      ["style", "/summary", '"leverage" is a banned word; use a plain one'],
    ]);
    expect(found({ cons: ["It stays \u2014 as it was.", "It goes \u2014 at once."] })).toEqual([
      ["style", "/cons/0", "an em dash (\u2014); use a full stop or a comma"],
      ["style", "/cons/1", "an em dash (\u2014); use a full stop or a comma"],
    ]);
  });
});

describe("a dive's warnings", () => {
  const DASH = "an em dash (—); use a full stop or a comma";
  const dive = (fields: Partial<DiveContent> = {}): DiveContent => ({
    topic: "No-reason failures",
    answer: "The banner falls back to a generic message. That happens when the error has no body.",
    detail: null,
    snippets: [],
    ...fields,
  });
  const snippet = (caption = "The fallback branch", code = "return reason === null ? GENERIC : reason;"): DiveSnippet => ({ file: "src/orders/saveFailure.ts", caption, code });
  /** What the checks say of a dive, as the lines an agent reads: the code, where, and the message. */
  const warned = (fields: Partial<DiveContent>) => diveIssues(dive(fields), "dive.json").map((i) => [i.code, i.pointer, i.message]);
  const words = (count: number) => Array.from({ length: count }, () => "word").join(" ");

  it("says nothing of a dive inside every limit", () => {
    expect(warned({ detail: "It reads the body first.\n\n- Then the status.", snippets: [snippet(), snippet("Where the banner reads it")] })).toEqual([]);
  });

  it("warns about a topic over 6 words", () => {
    expect(warned({ topic: "Why saves fail with no reason" })).toEqual([]);
    expect(warned({ topic: "Why a save fails with no reason" })).toEqual([["over_limit", "/topic", "the topic is 7 words; a dive's topic is at most 6"]]);
  });

  it("warns about an answer over 2 sentences", () => {
    expect(warned({ answer: "It falls back. The body is empty." })).toEqual([]);
    expect(warned({ answer: "It falls back. The body is empty. Nothing else reads it." })).toEqual([["over_limit", "/answer", "the answer is 3 sentences; a dive's answer is at most 2"]]);
  });

  it("warns about a detail over 150 words, counting no word of a fenced code block", () => {
    expect(warned({ detail: words(150) })).toEqual([]);
    expect(warned({ detail: words(151) })).toEqual([["over_limit", "/detail", "the detail is 151 words; a dive's detail is at most 150"]]);
    expect(warned({ detail: `${words(150)}\n\n\`\`\`ts\n${words(40)}\n\`\`\`\n\n~~~\n${words(40)}\n~~~` })).toEqual([]);
    // A fence that never closes hides the rest, as the window draws it.
    expect(warned({ detail: `${words(150)}\n\`\`\`\n${words(40)}` })).toEqual([]);
  });

  it("warns about more than 2 snippets", () => {
    expect(warned({ snippets: [snippet(), snippet()] })).toEqual([]);
    expect(warned({ snippets: [snippet(), snippet(), snippet()] })).toEqual([["over_limit", "/snippets", "the dive has 3 snippets; a dive has at most 2"]]);
  });

  it("checks the voice of the topic, the answer, the detail and each caption", () => {
    expect(warned({ topic: "Failures — no reason" })).toEqual([["style", "/topic", DASH]]);
    expect(warned({ answer: "It falls back — always." })).toEqual([["style", "/answer", DASH]]);
    expect(warned({ detail: "It reads the body — then the status." })).toEqual([["style", "/detail", DASH]]);
    expect(warned({ snippets: [snippet(), snippet("The branch — as written")] })).toEqual([["style", "/snippets/1/caption", DASH]]);
    expect(warned({ answer: "The code leverages the store." })).toEqual([["style", "/answer", '"leverages" is a banned word; use a plain one']]);
  });

  it("reads no code: a fenced block, inline code, or a snippet's lines", () => {
    expect(warned({ detail: "It reads the body.\n\n```ts\n// a — b, robustly leveraged\n```\n\nThen the status." })).toEqual([]);
    expect(warned({ detail: "The key is `a — b`." })).toEqual([]);
    expect(warned({ snippets: [snippet("The fallback branch", "const label = 'a — b'; // delve")] })).toEqual([]);
    // The words around a fenced block are still read.
    expect(warned({ detail: "```\ncode\n```\nIt reads the body — then the status." })).toEqual([["style", "/detail", DASH]]);
  });

  it("gives every warning at once, each a warning that names the dive's file", () => {
    const issues = diveIssues(dive({ topic: "Why a save fails with no reason", answer: "One. Two. Three — and more.", detail: words(151), snippets: [snippet(), snippet(), snippet()] }), "dive.json");
    expect(issues.map((i) => [i.code, i.pointer])).toEqual([
      ["over_limit", "/topic"],
      ["over_limit", "/answer"],
      ["over_limit", "/detail"],
      ["over_limit", "/snippets"],
      ["style", "/answer"],
    ]);
    expect(issues.every((i) => i.severity === "warning" && i.file === "dive.json")).toBe(true);
    expect(DIVE_LIMITS).toEqual({ topicWords: 6, answerSentences: 2, detailWords: 150, snippets: 2 });
  });
});
