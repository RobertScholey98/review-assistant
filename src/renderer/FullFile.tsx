import { Check, ChevronDown, ChevronUp, Pencil } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import type { FileChange, ItemView, ReviewId } from "../core/types";
import { DIFF_CAP, type DiffRow } from "./diff";
import { Split, Unified } from "./DiffView";
import { Block, type ItemActions } from "./inspection/Block";
import { comparison, coverage, editLine, initialLocation, inspectionWindow, metadataFor, purposes, type InspectionDiff, type Layout } from "./inspection/model";
import { reveal, savePosition, useInspectionViewport, type Positions } from "./inspection/position";
import { useWriting, writeOnce } from "./inspection/writes";
import { Prose } from "./page";
import { useReading } from "./readingState";
import "./inspection/inspection.css";

type Props = Pick<InspectionDiff, "path" | "text" | "metadata" | "fingerprint" | "annotations" | "changedSinceApproval" | "focusBlock"> & ItemActions & {
  item: ItemView | null;
  wrap: boolean;
  positions: Positions;
  positionKey: string;
  focusLine?: number;
  retained?: "all" | readonly number[];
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
      <p>{change?.binary ? "Binary file. No text preview is available."
        : change?.from && !change.added && !change.removed ? "The contents are unchanged."
        : "No text changes to display."}</p>
    </div>
  );
}

/** The comparison owns its decisions and position. Only the rows below the controls vary by layout. */
export function FullFile({
  text, path, fingerprint, annotations, changedSinceApproval, focusBlock, focusLine, retained, item, wrap, positions, positionKey,
  layout = "file", from = "", to = "", change, metadata = metadataFor(change), reviewId, onItem, onApproveItem, onEdit, onCompare, draft,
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
  const marks = useMemo(() => coverage(blocks.length, fingerprint, prior, changedSinceApproval, !!metadata.length),
    [blocks.length, fingerprint, prior, changedSinceApproval, metadata.length]);
  const [error, setError] = useState<string>();
  const [initial] = useState(() => {
    const saved = positions.current.get(positionKey);
    // View coverage may already have been revalidated while the private reading state is still loading.
    const subset = new Set(retained === "all" ? [] : retained);
    const approved = retained === undefined ? marks.checked : (i: number) => retained === "all" || subset.has(i);
    const location = initialLocation(model, {
      line: focusLine, focusBlock, saved: saved?.[1],
      changed: !!fingerprint && (marks.stale || !!changedSinceApproval), checked: approved,
    });
    const restore = !location.line && saved?.[1] === location.index;
    const window = restore ? positions.current.get(positionKey + ":window") : undefined;
    return { ...location, top: restore ? saved[0] : undefined, left: window?.[0] ?? 0, anchor: window?.[1] ?? location.row };
  });
  const [index, setIndex] = useState(initial.index);
  // Focusing an already visible marker must not move its rows between pointer-down and click.
  const [anchor, setAnchor] = useState(initial.anchor);
  const { start, end, complete } = inspectionWindow(model, index, anchor === rows.length, anchor);
  const shown = useMemo(() => complete ? rows : rows.slice(start, end), [rows, complete, start, end]);
  const file = useRef<HTMLDivElement>(null);
  useInspectionViewport(file);
  const jumping = useRef(false);
  const mounted = useRef(false);

  const jump = (i: number) => {
    const block = blocks[i];
    if (!block) return;
    if (block.start < start || block.start >= end) setAnchor(block.start);
    jumping.current = true;
    setIndex(i);
  };
  useLayoutEffect(() => {
    const root = file.current;
    const body = root?.closest<HTMLElement>("[data-viewer-body]");
    if (!root || !body) return;
    if (!mounted.current) body.scrollLeft = initial.left;
    const cited = !mounted.current && initial.line ? root.querySelector<HTMLElement>(`[data-new="${initial.line}"]`) : null;
    cited?.setAttribute("aria-current", "location");
    if (jumping.current || (!mounted.current && initial.top === undefined)) {
      const target = cited ?? root.querySelector<HTMLElement>(`[data-block="${index}"]`);
      if (target) {
        reveal(body, target);
        if (jumping.current) target.querySelector("button")?.focus({ preventScroll: true });
      } else body.scrollTop = 0;
    } else if (!mounted.current) body.scrollTop = initial.top ?? 0;
    mounted.current = true;
    jumping.current = false;

    const remember = () => savePosition(positions, positionKey, body, index, rows.length > DIFF_CAP ? anchor : 0);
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
      cited?.removeAttribute("aria-current");
      remember();
    };
  }, [positions, positionKey, index, blocks, rows.length, start, end, anchor, initial]);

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
      <div className="sticky top-0 left-0 z-sticky border-b border-border bg-card text-xs" data-no-dive data-inspection-controls>
        {initial.line && <span role="status" className="sr-only">Showing line {initial.line} in {path}</span>}
        <div className="flex flex-wrap items-center gap-1 px-2 py-1.5">
          {blocks.length > 0 && (
            <>
              <Hint label="Previous change" shortcut="Alt ↑" side="bottom">
                <Button size="icon-xs" variant="ghost" aria-label="Previous change" aria-keyshortcuts="Alt+ArrowUp" disabled={index === 0} onClick={() => jump(index - 1)}><ChevronUp aria-hidden /></Button>
              </Hint>
              <Hint label="Next change" shortcut="Alt ↓" side="bottom">
                <Button size="icon-xs" variant="ghost" aria-label="Next change" aria-keyshortcuts="Alt+ArrowDown" disabled={index + 1 >= blocks.length} onClick={() => jump(index + 1)}><ChevronDown aria-hidden /></Button>
              </Hint>
              {blocks[index] && (blocks[index].start < start || blocks[index].start >= end) ? (
                <Button size="xs" variant="ghost" onClick={() => jump(index)}>Go to change {index + 1} / {blocks.length}</Button>
              ) : <span className="text-fg-muted tabular-nums" aria-live="polite">Change {index + 1} / {blocks.length}</span>}
            </>
          )}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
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
        {metadata.length > 0 && (
          <div data-file-metadata className="grid gap-0.5 px-3 pb-2 wrap-anywhere">
            {metadata.map((label) => <p key={label} className="font-mono">{label}</p>)}
            {fingerprint && !marks.all && blocks.length > 0 && <p className="text-fg-muted">Approve the file to include these changes.</p>}
          </div>
        )}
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
            <Button size="xs" variant="ghost" onClick={() => { jumping.current = start > 0; setAnchor(rows.length); }} data-diff-all>Show all lines</Button>
          </div>
        )}
      </div>
      {note && <details className="sticky left-0 border-b border-border px-3 py-2 text-sm" data-no-dive><summary className="cursor-pointer font-medium text-accent">Why this file changed</summary><Prose text={note} /></details>}
      {text === null || rows.length === 0 ? <NoText change={change} /> : (
        <div className="tab-2 min-w-full bg-card font-mono text-xs/relaxed">
          {layout === "split"
            ? <Split path={path} rows={shown} from={from} to={to} marker={marker} />
            : <Unified path={path} rows={shown} wrap={wrap} full={layout === "file"} marker={(i) => marker(shown[i]!)} />}
        </div>
      )}
    </div>
  );
}
