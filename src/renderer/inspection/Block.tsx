import { ArrowUpRight, Check, ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import type { ItemId } from "../../core/types";
import { plainProse } from "../../core/voice";
import { Prose } from "../page";
import type { Annotation, linkedDecision } from "./model";

export type ItemActions = {
  describeItem?: (link: Annotation) => ReturnType<typeof linkedDecision>;
  onItem?: (item: ItemId) => void;
  /** The parent validates this specific item revision and refreshes both review and reading state. */
  onApproveItem?: (item: ItemId, decisionToken: string) => Promise<unknown>;
};

export function Block({
  index, current, added, removed, links, captions, verified, approved, busy, onSelect, onToggle, onItem, onApproveItem, describeItem,
}: ItemActions & {
  index: number;
  current: boolean;
  added: number;
  removed: number;
  links: readonly Annotation[];
  captions: readonly string[];
  verified: boolean;
  approved: boolean;
  busy: boolean;
  onSelect: () => void;
  onToggle?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const first = links[0];
  const multiple = links.length > 1;
  const caption = first ? plainProse(first.caption || first.title) : captions.map((text) => plainProse(text)).join(" ");
  const label = caption
    ? <span data-block-purpose>{first?.historical && <span className="text-warning">Previously linked · </span>}{caption}</span>
    : <span>{verified ? "No linked item" : `Change ${index + 1}`}</span>;

  return (
    <div
      className="change-marker sticky left-0 col-span-full border-y border-border bg-muted px-2 py-1 font-sans text-xs"
      data-no-dive data-block={index} aria-current={current}
      onFocus={onSelect}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button
          type="button"
          className="flex min-w-0 flex-1 basis-menu items-center gap-1 rounded-sm px-1 py-0.5 text-left font-medium wrap-anywhere outline-none hover:text-accent focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={first ? expanded : undefined}
          onClick={() => { onSelect(); if (first) setExpanded(!expanded); }}
        >
          {first && (expanded ? <ChevronDown className="size-3.5 shrink-0" aria-hidden /> : <ChevronRight className="size-3.5 shrink-0" aria-hidden />)}
          <span className={first && !expanded ? "min-w-0 line-clamp-2" : undefined}>{label}</span>
          {multiple && <span className="shrink-0 text-fg-muted" data-block-links><span>· </span>{links.length} items</span>}
        </button>
        <span className="flex shrink-0 gap-1 tabular-nums" data-block-lines>
          <span className="text-success">+{added}</span>
          <span className="text-danger">−{removed}</span>
        </span>
        {onToggle && (
          <Hint side="bottom" label={approved ? `Undo inspection of block ${index + 1}` : `Inspect only block ${index + 1}`}>
            <Button
              className="ml-auto" size="xs" variant="ghost" disabled={busy} aria-pressed={approved}
              aria-label={approved ? `Undo inspection of block ${index + 1}` : `Mark block inspected ${index + 1}`}
              onClick={onToggle} data-approve-block={index}
            >
              <Check aria-hidden />{approved ? "Block inspected" : "Mark block inspected"}
            </Button>
          </Hint>
        )}
      </div>
      {expanded && links.map((link, i) => {
        const identity = describeItem?.(link);
        // Tokenless links show the guide's current verdict while the diff reloads.
        // A token from an older comparison must not advertise its old approval.
        const staleVerdict = link.approved && link.decisionToken && identity?.unavailable;
        const item = identity?.number ? "Item " + identity.number : "Item";
        const title = plainProse(link.title);
        const heading = <>{identity?.number && <span className="font-medium text-fg-muted">{item} · </span>}<Prose text={link.title} /></>;
        return (
          <section key={`${link.item}:${i}`} className="mx-1 grid gap-0.5 border-t border-border py-1.5 text-sm wrap-anywhere text-fg" data-block-item={link.item}>
            <h3 className="font-semibold">
              {onItem ? <button type="button" className="rounded-sm text-left wrap-anywhere hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                aria-label={`Open ${item.toLowerCase()} · ${title}`} onClick={() => onItem(link.item)}>
                {heading} <ArrowUpRight className="inline size-3.5 text-fg-muted" aria-hidden />
              </button> : heading}
            </h3>
            {i > 0 && link.caption && <p data-block-purpose><Prose text={link.caption} /></p>}
            {link.summary && <p className="text-fg-muted"><Prose text={link.summary} /></p>}
            {link.historical && <p className="text-xs text-warning">This item covered an earlier version. Check the current change separately.</p>}
            {!link.historical && link.partial && <p className="text-xs text-warning">The excerpt covers part of this change. Review the block separately.</p>}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="mr-auto text-xs text-fg-muted" data-item-scope>
                {!link.historical && link.decisionToken && identity?.scope}
              </span>
              {link.historical || staleVerdict ? null : link.approved ? (
                <span className="flex items-center gap-1 text-xs text-success"><Check className="size-3.5" aria-hidden />{item} approved</span>
              ) : onApproveItem && link.decisionToken && (
                <Button size="xs" disabled={busy || !identity || identity.unavailable} data-approve-item={link.item}
                  aria-label={`Approve ${item.toLowerCase()} · ${title}`} aria-description={identity?.scope}
                  onClick={() => void onApproveItem(link.item, link.decisionToken)}>
                  <Check aria-hidden />Approve {item.toLowerCase()}
                </Button>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
