import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { sourceLine } from "../SourceTokens";
import { MAX_CHARS, MAX_LINES, tokenize, type Token } from "./syntax";

export const largeInput = (value: string) => value.length > MAX_CHARS || value.split("\n", MAX_LINES + 1).length > MAX_LINES;

const Row = memo(function Row({ n, text, tokens }: { n: number; text: string; tokens?: Token[] }) {
  return (
    <div data-edit-line={n}>
      <span data-edit-number>{n}</span>
      <span data-edit-code>{sourceLine(text, tokens)}</span>
    </div>
  );
});

/** Native input owns focus, IME, selections, scrolling and the undo stack. Only paint
 * syntax when the colours match the current value. The gutter never enters the selection. */
export function CodeInput({ input, path, value, line, wrap, large, hidden, readOnly, onChange }: {
  input: RefObject<HTMLTextAreaElement | null>;
  path: string;
  value: string;
  line: number;
  wrap: boolean;
  large: boolean;
  hidden: boolean;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const [composing, setComposing] = useState(false);
  const [settled, setSettled] = useState(value);
  const lines = useMemo(() => large ? [] : value.split("\n"), [value, large]);
  const soft = wrap && !large;
  useEffect(() => {
    if (large || composing || hidden || settled === value) return;
    const timer = setTimeout(() => setSettled(value), 160);
    return () => clearTimeout(timer);
  }, [value, settled, large, composing, hidden]);
  const paint = useMemo(() => {
    if (largeInput(settled)) return;
    const source = settled.split("\n");
    const tokens = tokenize(path, source);
    if (tokens) return { source, tokens };
  }, [path, settled]);

  useLayoutEffect(() => {
    const field = input.current;
    const mirror = layer.current;
    if (!field || !mirror || hidden) return;
    // For generated files render just the visible gutter. No token tree or DOM per line.
    let count = lines.length;
    if (large) {
      count = 1;
      for (let i = value.indexOf("\n"); i >= 0; i = value.indexOf("\n", i + 1)) count++;
    }
    let height = 0;
    const sync = () => {
      if (large) {
        const first = Math.floor(field.scrollTop / height);
        const length = Math.min(count - first, Math.ceil(field.clientHeight / height) + 1);
        mirror.textContent = Array.from({ length }, (_, i) => first + i + 1).join("\n");
        mirror.style.transform = `translateY(${first * height - field.scrollTop}px)`;
      } else {
        mirror.scrollTop = field.scrollTop;
        // Sticky positioning stops at the width of a short line. Keep the
        // entire gutter fixed, even when panning past several screens of code.
        const pan = field.scrollLeft;
        mirror.scrollLeft = pan;
        mirror.style.setProperty("--editor-pan", pan ? `translateX(${pan}px)` : "none");
      }
    };
    const measure = () => {
      height = parseFloat(getComputedStyle(field).lineHeight);
      // Match the textarea's inner box even with non-overlay scrollbars.
      mirror.style.width = field.clientWidth + field.offsetLeft + "px";
      mirror.style.height = (large ? field.clientHeight + height : field.clientHeight) + "px";
      sync();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(field);
    field.addEventListener("scroll", sync);
    return () => {
      observer.disconnect();
      field.removeEventListener("scroll", sync);
    };
  }, [input, lines, value, large, hidden, soft]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const body = field.value;
    let offset = 0;
    for (let i = 1; i < line; i++) {
      const end = body.indexOf("\n", offset);
      if (end < 0) { offset = body.length; break; }
      offset = end + 1;
    }
    field.setSelectionRange(offset, offset);
    const row = layer.current?.querySelector<HTMLElement>(`[data-edit-line="${line}"]`);
    field.scrollTop = (row?.offsetTop ?? (line - 1) * parseFloat(getComputedStyle(field).lineHeight)) - field.clientHeight / 3;
  }, [input, line]);

  return (
    <div data-code-input data-wrap={soft} data-coloured={!large && !!paint && !composing} hidden={hidden}
      className="tab-2 relative min-h-shot min-w-0 flex-1 overflow-hidden bg-card font-mono text-sm">
      <div key={String(large)} ref={layer} aria-hidden="true" data-edit-layer data-large={large}>
        {!large && lines.map((text, i) => <Row key={i} n={i + 1} text={text} tokens={paint?.source[i] === text ? paint.tokens[i] : undefined} />)}
      </div>
      <textarea ref={input} aria-label="Working copy" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
        className="resize-none outline-none"
        wrap={soft ? "soft" : "off"} value={value} readOnly={readOnly}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
        onChange={event => onChange(event.currentTarget.value)}
      />
    </div>
  );
}
