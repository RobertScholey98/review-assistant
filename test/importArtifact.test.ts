import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readArtifact } from "../src/core/importArtifact";
import type { ImportFile } from "../src/core/types";

const guide = readFileSync(new URL("fixtures/guide.html", import.meta.url), "utf8");

const textOf = (file: ImportFile | undefined): string => {
  if (file === undefined || !("text" in file)) throw new Error("expected a text file");
  return file.text;
};
const jsonOf = (file: ImportFile | undefined): unknown => JSON.parse(textOf(file));

/** A page with the guide's two kinds of block, for the cases the fixture doesn't hold. */
const page = (index: unknown, chapters: Record<string, unknown> = {}): string =>
  [
    "<title>Odd guide</title>",
    `<script id="gi" type="application/json">${JSON.stringify(index)}</script>`,
    ...Object.entries(chapters).map(([id, detail]) => `<script type="application/json" id="${id}">${JSON.stringify(detail)}</script>`),
  ].join("\n");

const listing = (id: string, ch = 1) => ({ id, ch, title: `Item ${id}`, visible: true, ruling: "not-ruled", partly: false });
const detail = (over: Record<string, unknown> = {}) => ({ summary: "What changed.", files: [["src/a.ts", 1, 0, "ch01"]], ...over });
const oneChapter = { base: "aaa1111", tip: "bbb2222", chapters: [{ n: 1, title: "Only", blurb: "One chapter." }] };

describe("readArtifact", () => {
  const review = readArtifact(guide);

  it("names the review by the page's title and the two commits it compared", () => {
    expect(review.title).toBe("Checkout & Basket Review Guide");
    expect(review.baseSha).toBe("aaa1111");
    expect(review.tipSha).toBe("bbb2222");
    expect(review.items).toBe(3);
  });

  it("writes review.json with the chapters and the items in the guide's order", () => {
    expect(jsonOf(review.files["review.json"])).toEqual({
      format: 1,
      review: "r_import",
      title: "Checkout & Basket Review Guide",
      base: "aaa1111",
      tip: "bbb2222",
      chapters: [
        { n: 1, title: "Basket", blurb: "The basket's total and how it reaches the API." },
        { n: 2, title: "Payment", blurb: "What a failed payment does next." },
      ],
      items: ["basket-total", "basket-layers", "pay-retry"],
    });
  });

  it("writes one folder per item, holding its item.json and its images", () => {
    expect(Object.keys(review.files).sort()).toEqual([
      "items/basket-layers/arch-after.dark.svg",
      "items/basket-layers/arch-after.light.svg",
      "items/basket-layers/item.json",
      "items/basket-total/item.json",
      "items/basket-total/shot-1-after.webp",
      "items/basket-total/shot-1-before.webp",
      "items/basket-total/shot-2-after.webp",
      "items/basket-total/shot-2-before.webp",
      "items/pay-retry/item.json",
      "review.json",
    ]);
  });

  it("carries an item's words over, with empty text as null and each file as its path", () => {
    expect(jsonOf(review.files["items/basket-total/item.json"])).toEqual({
      chapter: 1,
      title: "The total counts a discount once",
      visible: true,
      ruling: "ruled",
      partly: true,
      summary: "A basket with a voucher and a sale price used to take the discount off twice. Now the total takes it off once.",
      history: null,
      quotes: [
        { question: "Should a voucher stack with a sale price?", answer: "No, the better of the two", date: "2026-10-02", source: "docs/basket/decisions.md" },
        { question: "Totals round to the penny at the end, not per line.", answer: null, date: "2026-10-03", source: "notes of the basket thread" },
      ],
      notRuled: ["Which of two equal discounts is named on the receipt."],
      pros: ["One place works out the total."],
      cons: ["The receipt still lists both discounts."],
      open: ["Should the receipt name only the discount that applied?"],
      excerpts: [
        { file: "src/basket/total.ts", caption: "The better discount wins.", before: "total -= voucher;\ntotal -= sale;", after: "total -= Math.max(voucher, sale);" },
        { file: "src/basket/total.test.ts", caption: "A new test pins it.", before: null, after: "expect(total(basket)).toBe(900);" },
      ],
      tests: [
        { file: "src/basket/total.test.ts", name: "takes the better discount once", kind: "unit", proves: "A voucher and a sale price never stack.", mutation: "subtracting both again fails it" },
        { file: "e2e/basket.spec.ts", name: "shows the discounted total", kind: "e2e", proves: "The page shows the same total the API charges.", mutation: null },
      ],
      arch: null,
      shots: [
        { label: "The basket with a voucher and a sale item.", before: "shot-1-before.webp", after: "shot-1-after.webp", same: false, note: "The total drops by the voucher only." },
        { label: "The empty basket, which did not move.", before: "shot-2-before.webp", after: "shot-2-after.webp", same: true, note: null },
      ],
      noShots: null,
      why: null,
      steps: null,
      evidenceLead: null,
      noEvidence: null,
      fileNotes: {},
      sections: [],
      // Its own two, then the one only the guide's file map gives it.
      files: ["src/basket/total.ts", "src/basket/total.test.ts", "src/basket/api.ts"],
    });
  });

  it("names each screenshot by the file the guide keeps beside it", () => {
    expect(review.files["items/basket-total/shot-1-before.webp"]).toEqual({ asset: "shots/0a1b2c.webp" });
    expect(review.files["items/basket-total/shot-1-after.webp"]).toEqual({ asset: "shots/3d4e5f.webp" });
    expect(review.files["items/basket-total/shot-2-before.webp"]).toEqual({ asset: "shots/778899.webp" });
    expect(review.files["items/basket-total/shot-2-after.webp"]).toEqual({ asset: "shots/778899.webp" });
  });

  it("turns a drawn diagram side into SVG files and a text side into its text", () => {
    const item = jsonOf(review.files["items/basket-layers/item.json"]) as { arch: unknown; history: unknown; noShots: unknown; visible: unknown; ruling: unknown };
    expect(item.arch).toEqual({
      caption: "Before, each screen called fetch itself.",
      before: { kind: "text", src: "BasketPage -> fetch\nMiniBasket -> fetch" },
      after: { kind: "svg", light: "arch-after.light.svg", dark: "arch-after.dark.svg" },
    });
    expect(review.files["items/basket-layers/arch-after.light.svg"]).toEqual({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#fff"/></svg>',
    });
    expect(review.files["items/basket-layers/arch-after.dark.svg"]).toEqual({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#111"/></svg>',
    });
    expect(item.history).toBe("The client moved twice on this branch before it settled in src/basket.");
    expect(item.noShots).toBe("Nothing a user sees changed.");
    expect(item.visible).toBe(false);
    expect(item.ruling).toBe("attributed");
  });

  it("reads an empty history as none, and lists a repeated file once", () => {
    const item = jsonOf(review.files["items/pay-retry/item.json"]) as { chapter: unknown; history: unknown; noShots: unknown; arch: unknown; shots: unknown; files: unknown };
    expect(item.chapter).toBe(2);
    expect(item.history).toBeNull();
    expect(item.noShots).toBeNull();
    expect(item.arch).toBeNull();
    expect(item.shots).toEqual([]);
    expect(item.files).toEqual(["src/pay/retry.tsx"]);
  });

  it("says what the guide holds that a review has no place for", () => {
    expect(review.warnings).toEqual([
      "The guide names a third commit, ccc3333 (m1). A review compares two refs, so it is not carried over.",
      "The guide's baked diffs (1 block) and the line counts in its file map (5 files) are left out. The app reads diffs and line counts from git; each item keeps the files the map gave it.",
      'Each item\'s "rev" fingerprint is left out. The app works out its own from git, so "changed since you approved" starts from the import.',
      'The guide has "mood" on 1 item (such as basket-layers), which a review has no field for. It is left out.',
    ]);
  });

  it("refuses a page that is not a guide", () => {
    expect(() => readArtifact("<html><title>Notes</title><p>Nothing here.</p></html>")).toThrow(
      'This page is not a review guide: it has no <script id="gi"> block listing chapters and items.',
    );
    expect(() => readArtifact('<script id="gi" type="application/json">{ not json</script>')).toThrow(/its index \(the gi block\) is not JSON/);
  });

  it("says where a guide's shape is wrong", () => {
    const wrong = page({ ...oneChapter, items: [{ ...listing("a"), ruling: "maybe" }] }, { "d-ch01": { items: { a: detail() } } });
    expect(() => readArtifact(wrong)).toThrow(/its index \(the gi block\) has another shape \(items\.0\.ruling: /);
    const noSummary = page({ ...oneChapter, items: [listing("a")] }, { "d-ch01": { items: { a: { files: [] } } } });
    expect(() => readArtifact(noSummary)).toThrow(/chapter 1's detail \(the d-ch01 block\) has another shape \(items\.a\.summary: /);
  });

  it("refuses an item in a chapter the guide doesn't list, and a listed chapter with no detail", () => {
    expect(() => readArtifact(page({ ...oneChapter, items: [listing("a", 7)] }))).toThrow("item a is in chapter 7, which it doesn't list");
    expect(() => readArtifact(page({ ...oneChapter, items: [listing("a")] }))).toThrow("it lists 1 item in chapter 1 and has no d-ch01 block for them");
  });

  it("leaves out a picture that is not a file beside the guide", () => {
    const shots = [
      { label: "Climbs out of the folder", before: "../../secrets/key.webp", after: "shots/ok.webp", same: false, note: "" },
      { label: "On the web", before: "https://example.com/a.webp", after: "C:\\Users\\user\\a.webp", same: false, note: "" },
      { label: "Not an image", before: "shots/notes.txt", after: "shots/ok.png", same: false, note: "" },
    ];
    const odd = readArtifact(page({ ...oneChapter, items: [listing("a")] }, { "d-ch01": { items: { a: detail({ shots }) } } }));
    expect(Object.keys(odd.files).sort()).toEqual(["items/a/item.json", "items/a/shot-1-after.webp", "items/a/shot-3-after.png", "review.json"]);
    expect((jsonOf(odd.files["items/a/item.json"]) as { shots: unknown }).shots).toEqual([
      { label: "Climbs out of the folder", before: null, after: "shot-1-after.webp", same: false, note: null },
      { label: "Not an image", before: null, after: "shot-3-after.png", same: false, note: null },
    ]);
    expect(odd.warnings).toEqual([
      'Item a: screenshot 1\'s before picture is "../../secrets/key.webp", which is not a file beside the guide. It is left out.',
      'Item a: screenshot 2\'s before picture is "https://example.com/a.webp", which is not a file beside the guide. It is left out.',
      'Item a: screenshot 2\'s after picture is "C:\\Users\\user\\a.webp", which is not a file beside the guide. It is left out.',
      "Item a: screenshot 2 has no picture on either side. It is left out.",
      'Item a: screenshot 3\'s before picture is "shots/notes.txt", which is not an image type a review holds. It is left out.',
    ]);
  });

  it("leaves out an item it can't hold and a chapter still to come, and says so", () => {
    const index = {
      base: "aaa1111",
      tip: "bbb2222",
      chapters: [
        { n: 1, title: "Written", blurb: "Has items." },
        { n: 2, title: "To come", blurb: "Not written yet.", ready: false },
      ],
      items: [listing("kept"), listing("Bad_Id"), listing("undescribed"), listing("silent")],
    };
    const chapters = { "d-ch01": { items: { kept: detail(), Bad_Id: detail(), silent: detail({ summary: "  " }), stray: detail() } } };
    const part = readArtifact(page(index, chapters));
    expect(part.items).toBe(1);
    expect((jsonOf(part.files["review.json"]) as { items: unknown; chapters: unknown }).items).toEqual(["kept"]);
    expect((jsonOf(part.files["review.json"]) as { chapters: unknown }).chapters).toEqual([
      { n: 1, title: "Written", blurb: "Has items." },
      { n: 2, title: "To come", blurb: "Not written yet." },
    ]);
    expect(part.warnings).toEqual([
      "The d-ch01 block describes stray, which the guide's index doesn't list. It is left out.",
      'Chapter 2, "To come", has no items yet in the guide. It comes over empty.',
      'Item "Bad_Id" has an id a review can\'t use (lower-case letters, digits and hyphens, starting with a letter). It is left out.',
      "Item undescribed is listed in the guide and has no detail. It is left out.",
      "Item silent has no summary. It is left out.",
    ]);
  });

  it("keeps a diagram's light drawing when its dark one is not SVG, and drops a side with nothing to show", () => {
    const arch = { caption: "", before: { light: "<svg xmlns='http://www.w3.org/2000/svg'/>", dark: "<p>not a drawing</p>" }, after: {} };
    const odd = readArtifact(page({ ...oneChapter, items: [listing("a")] }, { "d-ch01": { items: { a: detail({ arch }) } } }));
    expect((jsonOf(odd.files["items/a/item.json"]) as { arch: unknown }).arch).toEqual({
      caption: null,
      before: { kind: "svg", light: "arch-before.light.svg", dark: null },
      after: null,
    });
    expect(odd.warnings).toEqual([
      "Item a: the before diagram's dark drawing is not SVG. The light one is used in both themes.",
      "Item a: the after diagram has neither a drawing nor text. It is left out.",
    ]);
  });
});
