import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Quote, Trash2 } from "lucide-react";
import { OverlayPanel } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ChatCitation } from "../../core/learning/chat";
import { confirmShortcut } from "../navigation/keys";
import { focused, isHTMLElement, paintWords, useAppWindows, windowOfNode } from "../panes/windows";
import { useUnsaved } from "../closing";

export type Editing = { citation: ChatCitation; anchor: Range | HTMLElement; selection?: readonly Range[]; offset?: number };

export function Citation({ editing, close, save, busy }: {
  editing: Editing;
  close: () => void;
  save: (quote?: ChatCitation, send?: boolean) => void;
  busy: boolean;
}) {
  const { citation, anchor, selection, offset } = editing;
  const [note, change] = useState(citation.note);
  const [discard, confirm] = useState(false);
  // Until it is saved into the message, which is a kept draft, the comment is only here. A new citation has no saved comment, so any words count.
  useUnsaved(note.trim() !== citation.note);
  const ref = useRef<HTMLDivElement>(null);
  // It opens over the words it cites, which can be in another window than Chat, and stays in that one: the words leave a window that closes.
  const [home] = useState(() => windowOfNode(isHTMLElement(anchor) ? anchor : anchor.startContainer));
  const { view, document } = home;
  const there = useAppWindows().includes(home);
  const input = useRef<HTMLTextAreaElement>(null);
  const cancel = () => {
    if (discard) { confirm(false); input.current?.focus(); }
    else if (note.trim() !== citation.note) confirm(true);
    else close();
  };
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    return paintWords("chat-source", selection ?? []);
  }, [selection]);
  useLayoutEffect(() => {
    const box = ref.current!;
    const position = () => {
      const r = Array.from(anchor.getClientRects()).at(-1) ?? anchor.getBoundingClientRect();
      const top = r.bottom + 6 + box.offsetHeight > view.innerHeight - 8 || offset !== undefined ? r.top - 6 - box.offsetHeight : r.bottom + 6;
      box.style.left = Math.max(8, Math.min(view.innerWidth - box.offsetWidth - 8, r.right - box.offsetWidth)) + "px";
      box.style.top = Math.max(8, Math.min(view.innerHeight - box.offsetHeight - 8, top)) + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(box);
    const outside = (event: PointerEvent) => {
      if (box.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    view.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      observer.disconnect();
      view.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  });
  const apply = (send: boolean) => save({ ...citation, note: note.trim() }, send);
  // Its window closed with a note half written. The citation joins the draft in Chat with what there is of it, to finish there.
  useEffect(() => {
    if (there) return;
    if (note.trim() !== citation.note) apply(false);
    else close();
  }, [there]);
  return createPortal(<OverlayPanel size="md" role="dialog" aria-label="Citation" data-chat-citation ref={ref}
    style={{ position: "fixed" }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); cancel(); }
      if (e.key === "Tab") {
        const list = [...ref.current!.querySelectorAll<HTMLElement>("textarea,button:enabled")];
        const index = list.indexOf(focused(ref.current) as HTMLElement);
        e.preventDefault();
        list[(index + (e.shiftKey ? -1 : 1) + list.length) % list.length]?.focus();
      }
      if (!discard && e.target === input.current && e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat && (!busy || !(e.metaKey || e.ctrlKey))) apply(e.metaKey || e.ctrlKey);
      }
    }}>
    {(offset !== undefined || isHTMLElement(anchor)) && <div className="max-h-shot overflow-auto px-1 text-xs text-fg-muted wrap-anywhere"><Quote aria-hidden className="mr-1 inline size-3" />{citation.quote}</div>}
    <Textarea ref={input} value={note} aria-label="Citation comment" placeholder="Add an optional comment…" maxLength={4000}
      rows={2} className="max-h-menu min-h-12 resize-none border-0 bg-transparent shadow-none" onChange={e => { change(e.target.value); confirm(false); }} />
    <div className="flex items-center justify-end gap-1">
      {discard ? <>
        <Button variant="ghost" onClick={close}>Discard</Button>
        <Button variant="accent" onClick={cancel}>Keep editing</Button>
      </> : <>
        {offset !== undefined && <Button variant="ghost" size="icon" className="mr-auto" aria-label="Remove citation" onClick={() => save()}><Trash2 /></Button>}
        <Button variant="ghost" onClick={cancel}>Cancel</Button>
        <Button variant="accent" onClick={() => apply(false)}>Save <span aria-hidden>↵</span></Button>
        <Button disabled={busy} onClick={() => apply(true)}>Send <span className="text-xs text-fg-muted" aria-hidden>{confirmShortcut.replace("Enter","↵")}</span></Button>
      </>}
    </div>
  </OverlayPanel>, document.body);
}
