import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import type { ItemView } from "../core/types";
import { blockCaptions, changeBlocks, DIFF_CAP, diffRows } from "./diff";
import { Unified } from "./DiffView";
import { Prose } from "./page";
import { plainProse } from "../core/voice";
import { useReading } from "./readingState";

type Positions = RefObject<Map<string, [number, number]>>;

/** The full Git comparison, with unchanged lines intact. Decisions belong to this version of the file. */
export function FullFile({ text, path, fingerprint, item, wrap, positions, positionKey }: {
  text: string;
  path: string;
  fingerprint?: string;
  item: ItemView | null;
  wrap: boolean;
  positions: Positions;
  positionKey: string;
}) {
  const { decisions, save } = useReading();
  const rows = useMemo(() => diffRows(text).filter((r) => r.kind !== "hunk"), [text]);
  const blocks = useMemo(() => changeBlocks(rows), [rows]);
  const captions = useMemo(() => blockCaptions(rows, blocks, item?.content.excerpts.filter((x) => x.file === path) ?? []), [rows, blocks, item?.content.excerpts, path]);
  const [index, setIndex] = useState(() => positions.current.get(positionKey)?.[1] ?? 0);
  const [limit, setLimit] = useState(() => Math.max(DIFF_CAP, (blocks[index]?.start ?? 0) + 20));
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLDivElement>(null);
  const prior = decisions.get(path);
  const stale = prior && prior.fingerprint !== fingerprint;
  const marked = useMemo(() => stale || !prior ? new Set<number>() : prior.value === "all" ? "all" : new Set(prior.value), [prior, stale]);
  const checked = (i: number) => marked === "all" || marked.has(i);
  const all = marked === "all" || (blocks.length > 0 && blocks.every((_, i) => checked(i)));
  const complete = rows.length <= limit;

  const note = item?.content.fileNotes[path];
  const toggle = async (whole: boolean, target = index) => {
    if (!fingerprint || busy) return;
    setBusy(true);
    const selected = blocks.flatMap((_, i) => (i === target ? !checked(i) : checked(i)) ? [i] : []);
    const value = whole ? (all ? [] : "all") : selected.length === blocks.length ? "all" : selected;
    await save({ kind: "file", path, fingerprint, value });
    setBusy(false);
  };
  const jump = (i: number) => {
    const target = blocks[i];
    if (!target) return;
    setIndex(i);
    setLimit((old) => Math.max(old, target.end + 10));
    requestAnimationFrame(() => file.current?.querySelector<HTMLElement>(`[data-block="${i}"]`)?.scrollIntoView({ block: "center", inline: "nearest" }));
  };
  useLayoutEffect(() => {
    const body = file.current?.closest<HTMLElement>("[data-viewer-body]");
    if (!body) return;
    const before = positions.current.get(positionKey);
    if (before) {
      setIndex(before[1]);
      body.scrollTop = before[0];
    } else {
      const first = file.current?.querySelector<HTMLElement>("[data-block]");
      body.scrollTop = first ? Math.max(0, first.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - body.clientHeight / 3) : 0;
    }
    const remember = () => {
      const active = body.querySelector<HTMLElement>("[data-block][aria-current=true]");
      positions.current.set(positionKey, [body.scrollTop, Number(active?.dataset.block ?? 0)]);
    };
    body.addEventListener("scroll", remember);
    return () => { body.removeEventListener("scroll", remember); remember(); };
  }, [positions, positionKey]);
  const markers = useMemo(() => new Map(blocks.map((b, i) => [b.start, i])), [blocks]);
  return (
    <div ref={file} className="min-w-full" data-diff-view data-full-file>
      <div className="sticky top-0 left-0 z-sticky flex flex-wrap items-center gap-1 border-b border-border bg-card px-2 py-1.5 text-xs" data-no-dive>
        <Button size="icon-xs" variant="ghost" aria-label="Previous change" disabled={index === 0} onClick={() => jump(index - 1)}><ChevronUp aria-hidden /></Button>
        <Button size="icon-xs" variant="ghost" aria-label="Next change" disabled={index + 1 >= blocks.length} onClick={() => jump(index + 1)}><ChevronDown aria-hidden /></Button>
        <span className="text-fg-muted tabular-nums">{index + 1} / {blocks.length}</span>
        {fingerprint && (
          <Button className="ml-auto" size="xs" variant="outline" disabled={busy || !complete} aria-pressed={all} onClick={() => void toggle(true)} data-approve-file>
            <Check aria-hidden />{all ? "File approved" : "Approve file"}
          </Button>
        )}
      </div>
      {fingerprint && stale && <p className="px-3 py-2 text-sm text-warning" data-no-dive>This file changed. Review it again.</p>}
      {note && <details className="border-b border-border px-3 py-2 text-sm" data-no-dive><summary className="cursor-pointer font-medium text-accent">Why this file changed</summary><Prose text={note} /></details>}
      <div className="tab-2 min-w-full font-mono text-xs/relaxed">
        <Unified rows={complete ? rows : rows.slice(0, limit)} wrap={wrap} full marker={(line) => {
          const i = markers.get(line);
          if (i === undefined) return null;
          const b = blocks[i]!;
          const caption = captions.get(line);
          return (
            <div className="change-marker sticky left-0 flex items-center gap-2 border-y border-border bg-muted px-3 py-1 font-sans" data-no-dive data-block={i} aria-current={i === index}>
              <button type="button" className="min-w-0 text-left text-xs font-medium wrap-anywhere text-fg-muted hover:text-fg" onClick={() => jump(i)}>
                {caption ? <span data-block-purpose>{caption.map((text) => plainProse(text)).join(" ")}</span> : `Change ${i + 1} · +${b.added} −${b.removed}`}
              </button>
              {fingerprint && <Button className="ml-auto" size="xs" variant="ghost" disabled={busy || b.end > limit} aria-pressed={checked(i)} onClick={() => { setIndex(i); void toggle(false, i); }} data-approve-block={i}>
                <Check aria-hidden />{checked(i) ? "Approved" : "Approve block"}
              </Button>}
            </div>
          );
        }} />
      </div>
      {!complete && <Button className="m-2" onClick={() => setLimit(rows.length)} data-diff-all>Show remaining {rows.length - limit} lines</Button>}
    </div>
  );
}
