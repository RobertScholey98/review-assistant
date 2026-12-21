import { Check, ChevronDown, ChevronUp, LocateFixed, Pencil } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import type { FileChange, ItemView, ReviewId } from "../core/types";
import { DIFF_CAP, type DiffRow } from "./diff";
import { Split, Unified } from "./DiffView";
import { GapDecision, type DirectReview } from "./inspection/GapDecision";
import { FileDetails } from "./inspection/FileDetails";
import { FileName } from "./inspection/FileName";
import { modifier } from "./inspection/identity";
import { Block, type ItemActions } from "./inspection/Block";
import { comparison, coverage, editLine, initialLocation, inspectionWindow, metadataFor, purposes, type InspectionDiff, type Layout } from "./inspection/model";
import { reveal, revealBlock, savePosition, useInspectionViewport, type Positions } from "./inspection/position";
import { useWriting, writeOnce } from "./inspection/writes";
import { Prose } from "./page";
import { useReading } from "./readingState";
import "./inspection/inspection.css";

type Props = Pick<InspectionDiff, "path" | "text" | "objects" | "metadata" | "fingerprint" | "annotations" | "changedSinceApproval" | "focusBlock"> & ItemActions & {
  item: ItemView | null;
  wrap: boolean;
  /** The live pane owns a fixed footer. Read-only history keeps navigation above its patch. */
  direct?:DirectReview;
  footer?: HTMLDivElement | null;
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
  onConflict?: () => void;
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
  text, path, objects, fingerprint, annotations, changedSinceApproval, focusBlock, focusLine, retained, item, wrap, direct, footer, positions, positionKey,
  layout = "file", from = "", to = "", change, metadata = metadataFor(change), reviewId, onItem, describeItem, onApproveItem, onEdit, onCompare, onConflict, draft,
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
    const outside = block.start < start || block.start >= end;
    // Re-centering the current block won't trigger a state change. Don't move it on a normal tab visit.
    if (!outside && index === i && file.current) return revealBlock(file.current, i);
    if (outside) setAnchor(block.start);
    jumping.current = true;
    setIndex(i);
  };
  useLayoutEffect(() => {
    const root = file.current;
    const body = root?.closest<HTMLElement>("[data-viewer-body]");
    if (!root || !body) return;
    if (!mounted.current) body.scrollLeft = initial.left;
    const cited = !mounted.current && initial.line ? root.querySelector<HTMLElement>(`[data-new="${initial.line}"]`) : null;
    if (jumping.current) revealBlock(root, index);
    else if (!mounted.current && initial.top === undefined) {
      const target = cited ?? root.querySelector<HTMLElement>(`[data-block="${index}"]`);
      if (target) reveal(body, target);
      else body.scrollTop = 0;
    } else if (!mounted.current) body.scrollTop = initial.top ?? 0;
    mounted.current = true;
    jumping.current = false;

    const remember = () => savePosition(positions, positionKey, body, index, rows.length > DIFF_CAP ? anchor : 0);
    remember();
    body.addEventListener("scroll", remember);
    const keys = (event: KeyboardEvent) => {
      if (event.isComposing || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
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
    void decide(async () => {
      const saved = await reading.save({ kind: "file", path, fingerprint, ...marks.decision(i) });
      if (!saved) onConflict?.();
      return saved;
    });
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
        describeItem={describeItem} onItem={onItem} onApproveItem={fingerprint && onApproveItem ? (id, token) => decide(() => onApproveItem(id, token)) : undefined}
      />
    );
  };
  const note = item?.content.fileNotes[path];
  const stale = fingerprint && !marks.all && (marks.stale || changedSinceApproval);
  const hintSide = footer ? "top" : "bottom";
  const navigation = (blocks.length > 0 || onEdit || fingerprint) && (
    <div className="flex min-h-10 flex-wrap items-center gap-1 px-2 py-1 text-xs" data-change-nav data-no-dive>
      {blocks.length > 1 && (
        <>
          <Hint label="Previous change" shortcut={modifier + " ↑"} side={hintSide}>
            <Button size="icon-xs" variant="ghost" aria-label="Previous change" aria-keyshortcuts="Alt+ArrowUp" disabled={index === 0} onClick={() => jump(index - 1)}><ChevronUp aria-hidden /></Button>
          </Hint>
          <Hint label="Next change" shortcut={modifier + " ↓"} side={hintSide}>
            <Button size="icon-xs" variant="ghost" aria-label="Next change" aria-keyshortcuts="Alt+ArrowDown" disabled={index + 1 >= blocks.length} onClick={() => jump(index + 1)}><ChevronDown aria-hidden /></Button>
          </Hint>
        </>
      )}
      {blocks.length > 0 && (
        <Hint label={`Go to change ${index + 1} of ${blocks.length}`} side={hintSide}>
          <Button size="xs" variant="ghost" onClick={() => jump(index)} data-go-to-change
            aria-label={`Go to change ${index + 1} of ${blocks.length}`}>
            <LocateFixed aria-hidden />
            <span className="tabular-nums" aria-live="polite">
              {blocks.length === 1 ? "Go to change" : <><span data-change-word>Change </span>{index + 1} / {blocks.length}</>}
            </span>
          </Button>
        </Hint>
      )}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
        {fingerprint && !marks.all && !metadata.length && !stale && marks.approved > 0 && (
          <span className="mr-1 flex items-center gap-1 text-fg-muted tabular-nums" data-block-count
            role="status" aria-label={`${marks.approved} of ${blocks.length} blocks inspected`}>
            <Check className="size-3.5 text-success" aria-hidden />
            <span>{marks.approved}/{blocks.length} <span data-block-unit>blocks </span><span data-block-state>inspected</span></span>
          </span>
        )}
        {onEdit && <Button variant="ghost" size="xs" disabled={busy} onClick={() => onEdit(editLine(model, index))} data-edit-source><Pencil aria-hidden />{draft ? "Resume draft" : "Edit"}</Button>}
        {fingerprint && (
          <Hint side={hintSide} label={marks.all ? "Undo inspection for this file" :
            metadata.length ? "Mark all changes inspected, including file metadata" : "Mark all changes inspected in this file"}>
            <Button
              size="xs" variant="outline" disabled={busy || (!complete && !marks.all)} aria-pressed={marks.all}
              aria-description={metadata.length ? "Covers text and file metadata" : undefined}
              aria-label={marks.all ? "Undo file inspection" : "Mark file inspected"} onClick={() => toggle()} data-approve-file
            >
              <Check aria-hidden />{marks.all ? "File inspected" : "Mark file inspected"}
            </Button>
          </Hint>
        )}
      </div>
    </div>
  );
  return (
    <div ref={file} className={layout !== "split" && !wrap && text ? "w-max min-w-full" : undefined} data-diff-view data-inspection={text ? layout : "metadata"} data-full-file={layout === "file" ? "" : undefined}>
      {footer && navigation && createPortal(navigation, footer)}
      <div className="sticky top-0 left-0 z-sticky bg-card text-xs" data-no-dive data-inspection-controls>
        {initial.line && <span role="status" className="sr-only">Showing line {initial.line} in {path}</span>}
        {footer === undefined && navigation}
        {stale && (
          <div className="flex flex-wrap items-center gap-x-2 px-3 py-1" role="status" data-file-stale>
            <FileName path={path} />
            <span className="text-warning">This file changed. Review it again.</span>
            {!metadata.length && marks.approved > 0 && <span>{marks.approved} of {blocks.length} text blocks inspected.</span>}
            {onCompare && <Button size="xs" variant="outline" onClick={onCompare} data-changes-since>Changes since approval</Button>}
          </div>
        )}
        {metadata.length > 0 && fingerprint && !marks.all && (
          <p data-metadata-pending className="px-3 py-1 text-fg-muted">
            {blocks.length > 0 && <>{marks.approved}/{blocks.length} text {blocks.length === 1 ? "block" : "blocks"} inspected · </>}
            <span className="text-warning">Metadata pending</span>{!blocks.length && " · Mark file inspected to include it"}
          </p>
        )}
        {error && <p className="px-3 py-1 text-danger" role="alert">{error}</p>}
        {!complete && (
          <div className="flex flex-wrap items-center gap-1 px-3 py-1 text-fg-muted">
            Showing {start + 1}–{end} of {rows.length} lines
            <Button size="xs" variant="ghost" onClick={() => { jumping.current = start > 0; setAnchor(rows.length); }} data-diff-all>Show all lines</Button>
          </div>
        )}
      </div>
      {direct && <GapDecision key={direct.gap.key} review={direct} path={path}/>}
      <FileDetails path={path} change={change} objects={objects} metadata={metadata} />
      {note && <details className="sticky left-0 border-b border-border px-3 py-2 text-sm" data-no-dive><summary className="cursor-pointer font-medium text-accent">Why this file changed</summary><Prose text={note} /></details>}
      {text === null || rows.length === 0 ? <NoText change={change} /> : (
        <div className="tab-2 min-w-full bg-card font-mono text-sm/relaxed">
          {layout === "split"
            ? <Split path={path} rows={shown} from={from} to={to} marker={marker} />
            : <Unified path={path} rows={shown} currentLine={initial.line} wrap={wrap} full={layout === "file"} marker={(i) => marker(shown[i]!)} />}
        </div>
      )}
    </div>
  );
}
