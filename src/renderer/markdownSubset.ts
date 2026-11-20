/**
 * The markdown an agent's reply uses, read into plain data: paragraphs, headings, `-` and numbered lists, fenced code,
 * bold, italic, inline code and links. `Markdown.tsx` draws it as elements, so nothing an agent wrote is ever parsed as
 * HTML. A link keeps only its words: the window opens no address an agent chose.
 */
export type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong"; readonly children: readonly Inline[] }
  | { readonly kind: "em"; readonly children: readonly Inline[] }
  | { readonly kind: "code"; readonly text: string };

export type MarkdownBlock =
  | { readonly kind: "paragraph"; readonly inline: readonly Inline[] }
  | { readonly kind: "heading"; readonly inline: readonly Inline[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly (readonly Inline[])[] }
  | { readonly kind: "code"; readonly text: string };

const BULLET = /^\s*[-*+]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;
const HEADING = /^\s{0,3}#{1,6}\s+/;
const FENCE = /^\s*(`{3,}|~{3,})/;

export function parseMarkdown(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  let items: string[] = [];
  let ordered = false;
  let fence: { mark: string; lines: string[] } | null = null;
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", inline: parseInline(paragraph.join(" ")) });
    if (items.length > 0) blocks.push({ kind: "list", ordered, items: items.map(parseInline) });
    paragraph = [];
    items = [];
  };
  for (const raw of source.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence !== null) {
      if (raw.trim().startsWith(fence.mark)) {
        blocks.push({ kind: "code", text: fence.lines.join("\n") });
        fence = null;
      } else fence.lines.push(raw);
      continue;
    }
    const opened = FENCE.exec(raw);
    if (opened !== null) {
      flush();
      fence = { mark: opened[1]!, lines: [] };
      continue;
    }
    const line = raw.trim();
    const bullet = BULLET.test(raw);
    const numbered = NUMBER.test(raw);
    if (line === "") {
      flush();
    } else if (HEADING.test(raw)) {
      flush();
      blocks.push({ kind: "heading", inline: parseInline(raw.replace(HEADING, "").replace(/\s+#+\s*$/, "").trim()) });
    } else if (bullet || numbered) {
      if (paragraph.length > 0 || (items.length > 0 && ordered !== numbered)) flush();
      ordered = numbered;
      items.push(raw.replace(numbered ? NUMBER : BULLET, "").trim());
    } else if (items.length > 0) {
      const last = items.length - 1;
      items[last] = `${items[last]} ${line}`;
    } else {
      paragraph.push(line);
    }
  }
  // An agent's reply cut mid-fence still shows what it had.
  if (fence !== null) blocks.push({ kind: "code", text: fence.lines.join("\n") });
  flush();
  return blocks;
}

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** The index of the delimiter that closes one opened at `from`, or -1. A closer can't follow a space. */
function closer(text: string, delimiter: string, from: number): number {
  for (let end = text.indexOf(delimiter, from); end !== -1; end = text.indexOf(delimiter, end + 1)) {
    if (end > from && text[end - 1] !== " " && (delimiter !== "_" || !isWordChar(text[end + 1]))) return end;
  }
  return -1;
}

const LINK = /^\[([^\]\n]+)\]\(([^)\s]+)\)/;

function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  const push = (node: Inline) => {
    if (plain !== "") out.push({ kind: "text", text: plain });
    plain = "";
    out.push(node);
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        push({ kind: "code", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (c === "[") {
      const link = LINK.exec(text.slice(i));
      if (link !== null) {
        plain += link[1];
        i += link[0].length;
        continue;
      }
    }
    const delimiter = text.startsWith("**", i) ? "**" : c === "*" || (c === "_" && !isWordChar(text[i - 1])) ? c : null;
    if (delimiter !== null && text[i + delimiter.length] !== " ") {
      const start = i + delimiter.length;
      const end = closer(text, delimiter, start);
      if (end !== -1) {
        const children = parseInline(text.slice(start, end));
        push(delimiter === "**" ? { kind: "strong", children } : { kind: "em", children });
        i = end + delimiter.length;
        continue;
      }
    }
    plain += c;
    i += 1;
  }
  if (plain !== "") out.push({ kind: "text", text: plain });
  return out;
}

const inlineText = (nodes: readonly Inline[]): string =>
  nodes.map((n) => (n.kind === "text" || n.kind === "code" ? n.text : inlineText(n.children))).join("");

/** The same text with the markup removed, for places that take only a string, such as one cut line of a reply. */
export function markdownText(source: string): string {
  return parseMarkdown(source)
    .map((b) => (b.kind === "code" ? b.text : b.kind === "list" ? b.items.map((item) => `- ${inlineText(item)}`).join("\n") : inlineText(b.inline)))
    .join("\n\n");
}
