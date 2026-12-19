import { ChevronDown, ChevronRight, ChevronUp, Files, FlaskConical, MessagesSquare, type LucideIcon } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Truncate } from "@/components/ui/truncate";
import { Hint } from "@/components/ui/tooltip";
import type { ItemId, ItemView, ReviewView } from "../../core/types";
import { arrowFocus } from "../arrowFocus";
import { nameParts } from "../inspection/identity";
import { Lines, Prose } from "../page";
import { useReading } from "../readingState";
import { FileMark, fileApproval } from "../status";
import { fileDecisionState } from "../tree";
import { plainLabel } from "./copy";
import { contextComments, contextFiles } from "./itemDetails";

type Detail = "files" | "tests" | "comments";
const row = "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm";
const action = "outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function Section({ name, label, icon: Icon, count, open, toggle, children }: {
  name: Detail; label: string; icon: LucideIcon; count: number; open: boolean; toggle: () => void; children: ReactNode;
}) {
  const id = useId();
  const content = <>
    <Icon aria-hidden className="size-4 shrink-0 text-fg-muted" />
    <span className="min-w-0 flex-1">{label}</span>
    <span className="text-fg-muted tabular-nums">{count}</span>
  </>;
  if (!count) return <div data-item-fact={name} className={cn(row, "text-fg-muted")}>{content}<span className="size-3.5" /></div>;
  return <>
    <button type="button" data-item-fact={name} className={cn(row, action, open && "font-medium")}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
      {content}
      {open ? <ChevronDown aria-hidden className="size-3.5 text-fg-muted" /> : <ChevronRight aria-hidden className="size-3.5 text-fg-muted" />}
    </button>
    {open && <ul id={id} data-item-detail={name} aria-label={label + " on this item"}
      className="overflow-y-auto overscroll-contain rounded-md text-sm wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      tabIndex={name === "files" ? undefined : 0}
      onKeyDown={e => {
        if (name !== "files") return;
        const selector = "[data-context-file]";
        if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          const rows = e.currentTarget.querySelectorAll<HTMLElement>(selector);
          rows[e.key === "Home" ? 0 : rows.length - 1]?.focus();
        } else arrowFocus(e, selector);
      }}>
      {children}
    </ul>}
  </>;
}

function FileList({ files, active, onFile }: {
  files: ReturnType<typeof contextFiles>["files"]; active: string | null; onFile: (path: string, from: HTMLElement) => void;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  const { decisions } = useReading();
  useLayoutEffect(() => {
    const button = selected.current;
    const list = button?.closest("ul");
    if (!button || !list) return;
    const reveal = () => {
      const rect = button.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (rect.top < bounds.top) list.scrollTop += rect.top - bounds.top;
      else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(button);
    return () => observer.disconnect();
  }, [active]);
  return files.map(({ path, change, label, reason }) => {
    const { folder, stem, tail } = nameParts(label);
    const state = change && fileDecisionState(change, decisions.get(path));
    const approval = fileApproval(state, change?.coverage?.covered);
    const detail = reason ?? (change ? approval.label : "Unchanged");
    return <li key={path}>
      <Hint label={<span data-scope-hint>{path}<span className="block">{detail}</span></span>} side="right">
        <button type="button" ref={path === active ? selected : undefined} data-context-file={path}
          className={cn(row, action, "aria-current:bg-selected aria-current:font-semibold")}
          aria-current={path === active || undefined} aria-disabled={!!reason || undefined}
          aria-label={reason ? path + " · " + reason : change
            ? "Open " + path + " in Diff, " + detail + ", " + (change.binary ? "binary" : change.added + " added, " + change.removed + " removed")
            : "Open unchanged file " + path}
          onClick={e => { if (!reason) onFile(path, e.currentTarget); }}>
          <FileMark state={approval.mark} />
          <Truncate dir="ltr" className="flex-1 text-fg-muted" tail={tail}>{folder + stem}</Truncate>
          {change ? <Lines change={change} /> : <span className="text-xs text-fg-muted">{reason ? "Unavailable" : "Unchanged"}</span>}
        </button>
      </Hint>
    </li>;
  });
}

/** Keep disclosure choices local to the item and this open review. */
export function useItemContext({ item, review, active, onFile }: {
  item: ItemView | null; review: ReviewView | null; active: string | null; onFile: (path: string, from: HTMLElement) => void;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const [choices, setChoices] = useState(() => new Map<ItemId, Detail>());
  const data = useMemo(() => item && review && contextFiles(item, review), [item, review]);
  const comments = useMemo(() => item ? contextComments(item) : [], [item]);
  if (!item || !data) return null;
  const selected = choices.get(item.id);
  const toggle = (name: Detail) => setChoices(previous => {
    const next = new Map(previous);
    if (previous.get(item.id) === name) next.delete(item.id);
    else next.set(item.id, name);
    return next;
  });
  const tests = item.content.tests;
  return (
    <section data-item-context={item.id} aria-label="This item" className="min-w-0 rounded-xl border border-border bg-card p-1.5">
      <button type="button" className={cn(row, action, "font-medium text-fg-muted")} data-context-toggle onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed}>
        <span className="flex-1">This item</span>
        {data.total && <Lines change={data.total} />}
        {collapsed ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronUp className="size-3.5" aria-hidden />}
      </button>
      {!collapsed && <div className="mt-1 border-t border-border pt-1">
        <Section name="files" label="Files" icon={Files} count={data.files.length} open={selected === "files"} toggle={() => toggle("files")}>
          <FileList files={data.files} active={active} onFile={onFile} />
        </Section>
        <Section name="tests" label="Linked tests" icon={FlaskConical} count={tests.length} open={selected === "tests"} toggle={() => toggle("tests")}>
          {selected === "tests" && tests.map((test, i) => <li key={i} className="px-2 py-1.5">
            <span className="font-medium">{test.name}</span>{test.kind && <span className="text-fg-muted"> · {test.kind}</span>}
            <div className="text-fg-muted"><Prose text={test.proves} /></div>
          </li>)}
        </Section>
        <Section name="comments" label="Comments" icon={MessagesSquare} count={comments.length} open={selected === "comments"} toggle={() => toggle("comments")}>
          {selected === "comments" && comments.map((comment, i) => <li key={i} className="px-2 py-1.5">
            <div className="font-medium">{comment.by}</div>
            <div className="text-fg-muted">{plainLabel(comment.text)}</div>
          </li>)}
        </Section>
      </div>}
    </section>
  );
}
