// The pure half of the reading walk's measures: what the page's boxes add up to, and whether the reading rules hold.
// scripts/verify/reading.mjs collects the boxes from the window; this turns them into numbers without a browser.

/** The blocks that must lead an item's page, in this order, right after its title. */
export const LEAD = ["summary", "why", "evidence"];
/** The characters a line of the item's what and its why may run, every line but the last. */
export const LINE = { min: 55, max: 80 };
/** The most font sizes the first screen may use. */
export const MAX_SIZES = 5;

/**
 * The lines a paragraph's characters fall on, as each line's text with its edges trimmed. `chars` are in reading order,
 * each `{ ch, top, height }` in pixels. A character starts a new line when its top is more than half a line below the
 * line it would join, so a code chip's padding does not split a line.
 */
export function linesOf(chars) {
  const lines = [];
  let line = null;
  for (const { ch, top, height } of chars) {
    if (line === null || top - line.top > Math.max(line.height, height) / 2) {
      line = { top, height, text: "" };
      lines.push(line);
    }
    line.text += ch;
  }
  return lines.map((l) => l.text.trim()).filter((text) => text !== "");
}

/** Whether a box overlaps the view. Both are `{ top, bottom }`, and a box with no height is nowhere. */
const overlaps = (box, view) => box.bottom > box.top && box.bottom > view.top + 1 && box.top < view.bottom - 1;

/**
 * What the screen in view holds: its words, and the words set at each font size. `texts` are `{ top, bottom, px, words }`,
 * one per text node, and a node counts whole when any of it is in view.
 */
export function screenOf(texts, view) {
  const sizes = {};
  let words = 0;
  for (const text of texts) {
    if (!overlaps(text, view)) continue;
    words += text.words;
    const px = Math.round(text.px);
    sizes[px] = (sizes[px] ?? 0) + text.words;
  }
  return { words, sizes };
}

/** The blocks that start the page, in order, after the title: the blocks no other block holds. A page with no title has none. */
export function afterTitle(blocks) {
  const top = blocks.filter((b) => b.inside === null);
  const title = top.findIndex((b) => b.id === "title");
  return title === -1 ? [] : top.slice(title + 1);
}

/** The reading rules a scenario can name. */
export const RULES = ["lead", "line", "why", "sizes", "sideways"];

/** Whether a paragraph's lines, as counts of characters, run within LINE on every line but the last. */
function lineRule(lines, name) {
  if (lines.length === 0) return { holds: false, says: `the page has no ${name}` };
  const full = lines.length === 1 ? lines : lines.slice(0, -1);
  const [least, most] = [Math.min(...full), Math.max(...full)];
  const holds = most <= LINE.max && (lines.length === 1 || least >= LINE.min);
  return { holds, says: `the ${name} runs ${least === most ? most : `${least} to ${most}`} characters a line, against ${LINE.min} to ${LINE.max}` };
}

/**
 * Each reading rule this scenario names, as `{ rule, holds, says }`. `m` is a scenario's measures: `blocks`, `view`,
 * `firstParagraph`, `why`, `sizes` and `sideways`.
 */
export function rulesOf(m, names) {
  const sizes = Object.keys(m.sizes).map(Number).sort((a, b) => a - b);
  const check = {
    lead() {
      const first = afterTitle(m.blocks).slice(0, LEAD.length);
      const ids = first.map((b) => b.id);
      const below = first.filter((b) => b.y >= m.view.height).map((b) => b.id);
      const inOrder = ids.join() === LEAD.join();
      return {
        holds: inOrder && below.length === 0,
        says: inOrder ? (below.length === 0 ? `${LEAD.join(", ")} lead the page` : `${below.join(", ")} ${below.length === 1 ? "starts" : "start"} below the first screen`) : `after the title come ${ids.join(", ") || "no blocks"}, not ${LEAD.join(", ")}`,
      };
    },
    line() {
      return lineRule(m.firstParagraph?.lines ?? [], "first paragraph");
    },
    why() {
      return lineRule(m.why?.lines ?? [], "why");
    },
    sizes() {
      return { holds: sizes.length <= MAX_SIZES, says: `the first screen has ${sizes.length} font sizes (${sizes.join(", ")} px), against at most ${MAX_SIZES}` };
    },
    sideways() {
      return { holds: !m.sideways, says: m.sideways ? "the page scrolls sideways" : "the page does not scroll sideways" };
    },
  };
  return names.map((rule) => ({ rule, ...check[rule]() }));
}

/** The middle of a list of numbers, or the mean of its two middles. */
export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
