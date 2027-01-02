import { useEffect, useRef, useState } from "react";
import { ArrowRight, Bookmark, Pencil, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ItemListing } from "../../core/types";
import type { StatusProps } from "../ReviewStatus";
import { useReading } from "../readingState";
import { NoteDialog } from "../feedback/Promotion";
import { savedNotes, type PickedNote } from "../feedback/notes";
import { targetName } from "../feedback/conversation";
import { comparisonLabel } from "../feedback/evidence";
import { reminderLink, reminderStatus } from "../feedback/reminders";
import type { Progress } from "./Changes";
import { progressLabel } from "./labels";
import { requestOutcome } from "./work";

export type RevisitProps = Pick<StatusProps, "noteHost" | "onOrigin" | "revisit"> & {
  progress: Progress;
  items: readonly ItemListing[];
};

/** Private note text stays in the window. Only an explicit preview inside
 * NoteDialog can ever turn selected words into feedback for another person. */
export function Revisit({ progress: p, items, noteHost, onOrigin, revisit }: RevisitProps) {
  const { parked, reminders, notes, noteSources } = useReading();
  // Kept by what names the note and not as the object drawn, which the next reading of the marks replaces.
  const [selected, setSelected] = useState<PickedNote>();
  const [query, search] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!revisit) return;
    const frame = requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [revisit]);
  const flagged = items.filter(i => parked.has(i.id) || notes.has(i.id) || i.approval.state === "stale");
  if (!flagged.length && !selected) return null;
  const term = query.trim().toLocaleLowerCase();
  const rows = flagged.flatMap(i => {
    const reminder = reminders.get(i.id);
    const linked = reminder && reminderLink(reminder, p.review);
    const request = linked?.question.kind === "request" && p.review.coordination?.assignments.flatMap(a => a.requests)
      .find(r => r.review === p.review.review.id && r.chain === linked.chain.n && r.seq === linked.question.seq);
    const status = request && request.outcome ? requestOutcome(request) + " · " + request.text : reminder && reminderStatus(reminder, p.review);
    const title = progressLabel(i.title);
    const sources = savedNotes(i.id, notes.get(i.id) ?? "", noteSources.get(i.id));
    if (term && ![title, status, reminder?.text, ...sources.flatMap(({ text, about }) =>
      [text, targetName(about, p.review), "quote" in about && about.quote])].some(s => s && s.toLocaleLowerCase().includes(term))) return [];
    return [{ i, title, sources, status, linked, reminder }];
  });

  return <section className="grid min-w-0 gap-2 border-t border-border pt-3" data-revisit>
    <h3 ref={heading} tabIndex={-1} className="scroll-mt-3 rounded-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring" data-revisit-heading>
      Revisit · {term && rows.length + " of "}{flagged.length}
    </h3>
    {(flagged.length > 5 || query) && <Input type="search" value={query} onChange={e => search(e.currentTarget.value)}
      placeholder="Find an item, note or reminder" aria-label="Find an item, note or reminder" data-revisit-search />}
    {term && !rows.length && <p className="text-fg-muted" role="status">No matching items.</p>}
    {rows.map(({ i, title, sources, status, linked, reminder }) => (
      <div key={i.id} className="grid min-w-0 gap-1" data-revisit-item={i.id}>
        <Button variant="ghost" size="choice" onClick={() => p.item(i.id)} data-revisit-open>
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className="flex flex-wrap items-center gap-1 text-xs">
              {parked.has(i.id) && <><Bookmark aria-hidden className="text-warning" />Parked</>}
              {!!sources.length && <><StickyNote aria-hidden className="text-fg-muted" />{sources.length > 1 ? sources.length + " private notes" : "Private note"}</>}
              {i.approval.state === "stale" && <span className="text-warning">Changed since approval</span>}
            </span>
            {title}
            {reminder && <span className="block font-normal whitespace-pre-wrap text-fg-muted" data-status-reminder>
              {status}{reminder.text && " · " + reminder.text}
            </span>}
          </span>
          <ArrowRight aria-hidden />
        </Button>
        {linked && <Button size="xs" className="ml-2 justify-self-start" onClick={() => p.chain(linked.chain.n)} data-status-reminder-link>
          {linked.chain.ask?.clarification?.question === linked.question.seq ? "Reply to clarification" : linked.reply ? "Open linked reply" : "Open linked conversation"} <ArrowRight aria-hidden />
        </Button>}
        {sources.map((note, index) => {
          const { about, seen, text } = note;
          const current = seen && p.review.git.kind === "ok" && seen.tip === p.review.git.tipSha;
          const open = about.kind === "diff" ? (current ? "Open code" : "Open current file") : "Show passage";
          return <div key={index} className="mx-2 grid min-w-0 gap-1 wrap-anywhere" data-status-note={index}>
            <p className="text-xs text-fg-muted">
              {about.kind !== "item" ? targetName(about, p.review) : seen ? "Whole item" : "Original selection unknown"}
              {seen && <> · <code>{seen.tip.slice(0, 8)}</code> · {comparisonLabel(seen, p.review.git)}</>}
            </p>
            {"quote" in about && <blockquote className="line-clamp-2 text-xs whitespace-pre-wrap text-fg-muted">{about.quote}</blockquote>}
            <p className="whitespace-pre-wrap">{text}</p>
            <div className="flex flex-wrap gap-x-1">
              {noteHost && <Button size="xs" variant="ghost" onClick={() => setSelected({ note, at: index })} data-status-note-edit>
                <Pencil aria-hidden />Edit note <span className="sr-only">{index + 1} on {title}</span>
              </Button>}
              {onOrigin && about.kind !== "item" && <Button size="xs" variant="ghost" onClick={() => onOrigin(note)} data-status-note-origin>
                {open} <ArrowRight aria-hidden />
              </Button>}
            </div>
          </div>;
        })}
      </div>
    ))}
    {noteHost && selected && <NoteDialog host={noteHost} about={selected.note.about} selected={selected} close={() => setSelected(undefined)} />}
  </section>;
}
