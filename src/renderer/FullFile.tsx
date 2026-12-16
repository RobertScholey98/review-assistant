import { Check, ChevronDown, ChevronUp, Pencil } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import type { FileChange, ItemView, ReviewId } from "../core/types";
import type { DiffRow } from "./diff";
import { Split, Unified } from "./DiffView";
import { Block, type ItemActions } from "./inspection/Block";
import { comparison, coverage, editLine, inspectionWindow, purposes, type InspectionDiff, type Layout } from "./inspection/model";
import { useWriting, writeOnce } from "./inspection/writes";
import { Prose } from "./page";
import { useReading } from "./readingState";
import "./inspection/inspection.css";

type Positions = RefObject<Map<string, [number, number]>>;
type Props = Pick<InspectionDiff, "path" | "text" | "fingerprint" | "annotations" | "changedSinceApproval" | "focusBlock"> & ItemActions & {
  item: ItemView | null;
  wrap: boolean;
  positions: Positions;
  positionKey: string;
  layout?: Layout;
  from?: string;
  to?: string;
  change?: FileChange | null;
  reviewId?: ReviewId;
  onEdit?: (line: number) => void;
  onCompare?: () => void;
  draft?: boolean;
};

function NoText({ change }: { change?: FileChange | null }) {
  return (
    <div className="sticky left-0 grid gap-1 p-4 text-sm text-fg-muted" data-no-dive data-diff-none>
      {change?.from && <p className="wrap-anywhere">Renamed from <span className="font-mono text-fg">{change.from}</span></p>}
      <p>{change?.binary ? "Binary file. No text preview is available."
        : change?.from && !change.added && !change.removed ? "The contents are unchanged."
        : "No text changes to display."}</p>
    </div>
  );
}

/** The comparison owns its decisions and position. Only the rows below the controls vary by layout. */
export function FullFile({
  text, path, fingerprint, annotations, changedSinceApproval, focusBlock, item, wrap, positions, positionKey,
  layout = "file", from = "", to = "", change, reviewId, onItem, onApproveItem, onEdit, onCompare, draft,
}: Props) {
  const reading = useReading();
  const scope = reviewId ?? positionKey;
  const writing = useWriting(scope);
  const busy = writing || !reading.ready;
  const model = useMemo(() => comparison(text), [text]);
  const { blocks, rows, markers } = model;
  const labels = useMemo(() => purposes(model, annotations, item?.content.excerpts.filter((x) => x.file === path) ?? []),
    [model, annotations, item?.content.excerpts, path]);
  const prior = reading.decisions.get(path);
  const marks = useMemo(() => coverage(blocks.length, fingerprint, prior, changedSinceApproval), [blocks.length, fingerprint, prior, changedSinceApproval]);
  const [error, setError] = useState<string>();
  const [index, setIndex] = useState(() => {
    const i = focusBlock ?? positions.current.get(positionKey)?.[1] ?? 0;
    return blocks[i] ? i : 0;
  });
  const [showAll, setShowAll] = useState(false);
  // Focusing an already visible marker must not move its rows between pointer-down and click.
  const [windowIndex, setWindowIndex] = useState(index);
  const { start, end, complete } = inspectionWindow(model, windowIndex, showAll);
  const shown = useMemo(() => complete ? rows : rows.slice(start, end), [rows, complete, start, end]);
  const file = useRef<HTMLDivElement>(null);
  const jumping = useRef(false);
  const mounted = useRef(false);

  const jump = (i: number) => {
    const block = blocks[i];
    if (!block) return;
    if (block.start < start || block.start >= end) setWindowIndex(i);
    jumping.current = true;
    setIndex(i);
  };
  useLayoutEffect(() => {
    const root = file.current;
    const body = root?.closest<HTMLElement>("[data-viewer-body]");
    if (!root || !body) return;
    const before = positions.current.get(positionKey);
    if (jumping.current || (!mounted.current && (!before || before[1] !== index))) {
      const target = root.querySelector<HTMLElement>(`[data-block="${index}"]`);
      // Move only this pane. A horizontally panned split stays on the same side.
      if (target) {
        const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
        body.scrollTop = Math.max(0, top - Math.max(72, body.clientHeight / 3));
        if (jumping.current) target.querySelector("button")?.focus({ preventScroll: true });
      } else body.scrollTop = 0;
    } else if (!mounted.current && before) body.scrollTop = before[0];
    mounted.current = true;
    jumping.current = false;

    const remember = () => positions.current.set(positionKey, [body.scrollTop, index]);
    remember();
    body.addEventListener("scroll", remember);
    const keys = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("textarea,input,select,[contenteditable],[data-dive-chat],[data-chain-box]")) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      jump(index + (event.key === "ArrowDown" ? 1 : -1));
    };
    const viewer = body.closest<HTMLElement>("[data-viewer]") ?? body;
    viewer.addEventListener("keydown", keys);
    return () => {
      body.removeEventListener("scroll", remember);
      viewer.removeEventListener("keydown", keys);
      remember();
    };
  }, [positions, positionKey, index, blocks, start, end]);

  const decide = (action: () => Promise<unknown>) => writeOnce(scope, async () => {
    setError(undefined);
    try {
      const result = await action();
      if (result === false || result === null) setError("Couldn’t save that decision. Please try again.");
    } catch {
      setError("Couldn’t save that decision. Please try again.");
    }
  });
  const toggle = (i?: number) => {
    if (!fingerprint || busy) return;
    if (i !== undefined) setIndex(i);
    void decide(() => reading.save({ kind: "file", path, fingerprint, value: marks.toggle(i) }));
  };
  const marker = (row: DiffRow) => {
    const i = markers.get(row);
    if (i === undefined) return null;
    const block = blocks[i]!;
    return (
      <Block
        index={i} current={i === index} added={block.added} removed={block.removed} {...labels[i]!}
        verified={annotations !== undefined} approved={marks.checked(i)} busy={busy || block.end > end}
        onSelect={() => setIndex(i)} onToggle={fingerprint ? () => toggle(i) : undefined}
        onItem={onItem} onApproveItem={fingerprint && onApproveItem ? (id, token) => decide(() => onApproveItem(id, token)) : undefined}
      />
    );
  };
  const note = item?.content.fileNotes[path];
  const stale = fingerprint && !marks.all && (marks.stale || changedSinceApproval);
  return (
    <div ref={file} className={layout !== "split" && !wrap && text ? "w-max min-w-full" : undefined} data-diff-view data-inspection={text ? layout : "metadata"} data-full-file={layout === "file" ? "" : undefined}>
      <div className="sticky top-0 left-0 z-sticky border-b border-border bg-card text-xs" data-no-dive>
        <div className="flex flex-wrap items-center gap-1 px-2 py-1.5">
          {blocks.length > 0 && (
            <>
              <Hint label="Previous change" shortcut="Alt ↑" side="bottom">
                <Button size="icon-xs" variant="ghost" aria-label="Previous change" aria-keyshortcuts="Alt+ArrowUp" disabled={index === 0} onClick={() => jump(index - 1)}><ChevronUp aria-hidden /></Button>
              </Hint>
              <Hint label="Next change" shortcut="Alt ↓" side="bottom">
                <Button size="icon-xs" variant="ghost" aria-label="Next change" aria-keyshortcuts="Alt+ArrowDown" disabled={index + 1 >= blocks.length} onClick={() => jump(index + 1)}><ChevronDown aria-hidden /></Button>
              </Hint>
              <span className="text-fg-muted tabular-nums" aria-live="polite">Change {index + 1} / {blocks.length}</span>
            </>
          )}
          <div className="ml-auto flex items-center gap-1">
            {onEdit && <Button variant="ghost" size="xs" disabled={busy} onClick={() => onEdit(editLine(model, index))} data-edit-source><Pencil aria-hidden />{draft ? "Resume draft" : "Edit"}</Button>}
            {fingerprint && (
              <Button
                size="xs" variant="outline" disabled={busy || (!complete && !marks.all)} aria-pressed={marks.all}
                aria-label={marks.all ? "Undo file approval" : "Approve file"} onClick={() => toggle()} data-approve-file
              >
                <Check aria-hidden />{marks.all ? "File approved" : "Approve file"}
              </Button>
            )}
          </div>
        </div>
        {stale && (
          <p className="px-3 pb-2 text-warning" role="status">
            <span>This file changed. Review it again.</span>
            {marks.approved > 0 && <> {marks.approved} of {blocks.length} changes approved.</>}
            {onCompare && <Button size="xs" variant="ghost" onClick={onCompare} data-changes-since>Changes since approval</Button>}
          </p>
        )}
        {error && <p className="px-3 pb-2 text-danger" role="alert">{error}</p>}
        {!complete && (
          <div className="flex flex-wrap items-center gap-1 px-3 pb-1.5 text-fg-muted">
            Showing {start + 1}–{end} of {rows.length} lines
            <Button size="xs" variant="ghost" onClick={() => { jumping.current = start > 0; setShowAll(true); }} data-diff-all>Show all lines</Button>
          </div>
        )}
      </div>
      {note && <details className="sticky left-0 border-b border-border px-3 py-2 text-sm" data-no-dive><summary className="cursor-pointer font-medium text-accent">Why this file changed</summary><Prose text={note} /></details>}
      {text === null || rows.length === 0 ? <NoText change={change} /> : (
        <div className="tab-2 min-w-full bg-card font-mono text-xs/relaxed">
          {layout === "split"
            ? <Split rows={shown} from={from} to={to} marker={marker} />
            : <Unified rows={shown} wrap={wrap} full={layout === "file"} marker={(i) => marker(shown[i]!)} />}
        </div>
      )}
    </div>
  );
}
