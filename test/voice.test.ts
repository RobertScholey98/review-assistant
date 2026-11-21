import { describe, expect, it } from "vitest";
import type { ChapterN, ItemContent } from "../src/core/types";
import { plainProse, proseSpans, sentenceCount, styleFindings, voiceIssues, WHY_WORDS, wordCount } from "../src/core/voice";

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
      ["over_limit", "/open", "the item asks 4 open questions, over the limit of 3; keep the ones Rob must answer, or split the item"],
    ]);
  });

  it("warns about more than 3 excerpts", () => {
    expect(found({ excerpts: [1, 2, 3].map(excerpt) })).toEqual([]);
    expect(found({ excerpts: [1, 2, 3, 4].map(excerpt) })).toEqual([
      ["over_limit", "/excerpts", "the item has 4 excerpts, over the limit of 3; keep the ones that carry the change, or split the item"],
    ]);
  });

  it("is a warning that names the item's file", () => {
    expect(voiceIssues(item({ title: "a".repeat(91) }), FILE)).toEqual([
      { code: "over_limit", severity: "warning", message: "the title is 91 characters, over the limit of 90; cut it", file: FILE, pointer: "/title" },
    ]);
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

  it("skips Rob's own words, code, paths, names and a diagram's source", () => {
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
