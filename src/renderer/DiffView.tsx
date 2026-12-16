import { Fragment, useMemo, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { DIFF_CAP, diffRows, marked, splitRows, type DiffRow, type RowKind } from "./diff";

const FILL: Record<RowKind, string> = { ctx: "bg-card", add: "diff-add", del: "diff-del", hunk: "diff-hunk", meta: "bg-card text-fg-muted" };
const SIGN: Record<RowKind, string> = { ctx: "", add: "+", del: "−", hunk: "", meta: "" };

/** A changed line with the part that differs from its pair marked. An empty line still holds its row. */
function Changed({ mine, other, mark }: { mine: string; other: string | null; mark: string }): ReactNode {
  const m = marked(mine, other);
  if (m.mid === "") return mine === "" ? " " : mine;
  return (
    <>
      {m.head}
      <mark className={mark}>{m.mid}</mark>
      {m.tail}
    </>
  );
}

function More({ hidden, unit, onShow }: { hidden: number; unit: string; onShow: () => void }) {
  return (
    <p className="p-3 font-sans">
      <Button onClick={onShow} data-diff-all>
        Show the other {hidden.toLocaleString("en-GB")} {unit}
      </Button>
    </p>
  );
}

/**
 * What a dive reads off a line of the diff: its numbers on the side or sides it shows on, and which column it is in
 * side by side. A hunk's header and git's notes hold no code, so a selection leaves them out.
 */
function lineAttrs(row: DiffRow, old: number | null, now: number | null, side?: "before" | "after"): Record<`data-${string}`, string | number | undefined> {
  if (row.kind === "hunk" || row.kind === "meta") return { "data-no-dive": "" };
  return { "data-diff-line": "", "data-old": old ?? undefined, "data-new": now ?? undefined, "data-side": side };
}

/** One file's diff in one column, as git prints it: both line numbers, the sign, the line. It scrolls sideways unless `wrap`. */
export function Unified({ rows, wrap, full, marker }: { rows: readonly DiffRow[]; wrap: boolean; full?: boolean; marker?: (index: number) => ReactNode }) {
  return (
    <div className={cn("pb-2 align-top", wrap ? "block" : "inline-block min-w-full")} data-diff="unified" data-wrap={wrap}>
      {rows.map((r, i) => (
        <Fragment key={i}>
        {marker?.(i)}
        <div className={cn("flex", FILL[r.kind])} data-row={r.kind}>
          <span className="sticky left-0 flex shrink-0 bg-inherit text-fg-muted tabular-nums select-none" data-no-dive>
            {!full && <span className="w-10 pr-2 text-right">{r.old ?? ""}</span>}
            <span className="min-w-10 pr-2 text-right">{r.new ?? (full ? r.old : null) ?? ""}</span>
            <span className="w-4 text-center">{SIGN[r.kind]}</span>
          </span>
          <span className={cn("pr-4", wrap ? "min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere" : "flex-1 whitespace-pre")} {...lineAttrs(r, r.old, r.new)}>
            {r.text === "" ? " " : r.text}
          </span>
        </div>
        </Fragment>
      ))}
    </div>
  );
}

const NUMBER = "min-w-10 px-2 text-right text-fg-muted tabular-nums select-none";
const TEXT = "min-w-0 px-2 whitespace-pre-wrap wrap-anywhere";

/** One half of a side-by-side row: its number and its line, or the hatched blank of a side with nothing on it. */
function Half({ row, pair, side }: { row: DiffRow | null; pair: DiffRow | null | undefined; side: "old" | "new" }) {
  const edge = side === "new" ? "border-l border-border" : "";
  if (row === null) {
    return (
      <>
        <span className={cn("diff-none", edge)} />
        <span className="diff-none" />
      </>
    );
  }
  const fill = pair === undefined ? "bg-card" : side === "old" ? "diff-del" : "diff-add";
  return (
    <>
      <span className={cn(NUMBER, fill, edge)} data-no-dive>
        {side === "old" ? row.old : row.new}
      </span>
      <span className={cn(TEXT, fill)} {...(side === "old" ? lineAttrs(row, row.old, null, "before") : lineAttrs(row, null, row.new, "after"))}>
        {pair === undefined ? row.text === "" ? " " : row.text : <Changed mine={row.text} other={pair?.text ?? null} mark={side === "old" ? "diff-del-mark" : "diff-add-mark"} />}
      </span>
    </>
  );
}

/** Side by side: a removed line stands against the added line that replaced it, with the part that differs marked. */
function Split({ rows, from, to }: { rows: readonly DiffRow[]; from: string; to: string }) {
  const [all, setAll] = useState(false);
  const pairs = useMemo(() => splitRows(rows), [rows]);
  const shown = all ? pairs : pairs.slice(0, DIFF_CAP);
  const head = "sticky top-0 z-raised col-span-2 border-b border-border bg-card px-3 py-1.5 font-sans text-xs font-medium text-fg-muted";
  return (
    <>
      <div
        className="grid-split grid pb-2"
        data-diff="split"
        // The column a press lands in is the one a selection may take, which styles.css holds the other column to.
        onPointerDown={(e) => {
          const side = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-side]")?.dataset.side : undefined;
          if (side === undefined) delete e.currentTarget.dataset.selecting;
          else e.currentTarget.dataset.selecting = side;
        }}
      >
        <span className={head} data-no-dive>
          Before · {from}
        </span>
        <span className={cn(head, "border-l")} data-no-dive>
          After · {to}
        </span>
        {shown.map((p, i) =>
          p.kind === "pair" ? (
            <Fragment key={i}>
              <Half row={p.del} pair={p.add} side="old" />
              <Half row={p.add} pair={p.del} side="new" />
            </Fragment>
          ) : p.kind === "ctx" ? (
            <Fragment key={i}>
              <Half row={p.row} pair={undefined} side="old" />
              <Half row={p.row} pair={undefined} side="new" />
            </Fragment>
          ) : (
            <span key={i} className={cn("col-span-full px-3 py-0.5", p.kind === "hunk" ? "diff-hunk" : "text-fg-muted")} data-row={p.kind} data-no-dive>
              {p.row.text}
            </span>
          ),
        )}
      </div>
      {pairs.length > shown.length && <More hidden={pairs.length - shown.length} unit="rows" onShow={() => setAll(true)} />}
    </>
  );
}

/**
 * One file's diff, drawn from git's own text. Nothing in it is parsed as HTML: each line is a text node. A diff longer
 * than `DIFF_CAP` rows shows its start and a button for the rest, so a generated file can't stall the window.
 */
export function DiffView({ text, layout, wrap, from, to }: { text: string; layout: "split" | "unified"; wrap: boolean; from: string; to: string }) {
  const rows = useMemo(() => diffRows(text), [text]);
  const [all, setAll] = useState(false);
  if (rows.length === 0) return <p className="p-4 text-sm text-fg-muted">The two sides are the same.</p>;
  return (
    <div className="tab-2 min-w-full bg-card font-mono text-xs/relaxed" data-diff-view>
      {layout === "split" ? (
        <Split rows={rows} from={from} to={to} />
      ) : (
        <>
          <Unified rows={all ? rows : rows.slice(0, DIFF_CAP)} wrap={wrap} />
          {!all && rows.length > DIFF_CAP && <More hidden={rows.length - DIFF_CAP} unit="lines" onShow={() => setAll(true)} />}
        </>
      )}
    </div>
  );
}
