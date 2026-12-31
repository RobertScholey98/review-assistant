import { confirming, NO_ANSWER } from "./closing";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ItemId, PrivateNote, Reminder, Result, ReviewId, ReviewView, WorkspaceMark } from "../core/types";
import { answered, type Api } from "./api";
import type { Notice } from "./notice";

type FileMark = Extract<WorkspaceMark, { kind: "file" }>;
type Reading = {
  ready: boolean;
  read: Set<ItemId>;
  parked: Set<ItemId>;
  reminders: Map<ItemId, Reminder>;
  notes: Map<ItemId, string>;
  noteSources: Map<ItemId, readonly PrivateNote[]>;
  decisions: Map<string, FileMark>;
  save: (mark: WorkspaceMark) => Promise<boolean>;
};

export const ReadingContext = createContext<Reading | null>(null);
export function useReading() {
  const value = useContext(ReadingContext);
  if (!value) throw new Error("Reading state needs an open review");
  return value;
}

export function markKey(mark: WorkspaceMark): string {
  return mark.kind + ":" + (mark.kind === "file" ? mark.path : mark.item);
}

/**
 * What a mark asks for, by which one that succeeds answers for one that had no answer. A block's mark owns that block
 * only, whatever else was marked when it was made. A note and a reminder are stored whole, so a later one on the same
 * item takes the place of the one before it.
 */
export function markAsk(id: ReviewId, mark: WorkspaceMark): string {
  const what = mark.kind !== "file" ? []
    : mark.block === undefined ? [mark.value]
    : [mark.block, mark.value === "all" || mark.value.includes(mark.block)];
  return JSON.stringify(["mark", id, markKey(mark), ...what]);
}

export function useReviewReading(api: Api, id: ReviewId, item: ItemId | undefined, notify: (n: Notice) => void, view?: ReviewView | null, turn = ""): Reading {
  const [marks, setMarks] = useState<Map<string, WorkspaceMark> | null>(null);
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    let current = true;
    void answered(() => api.workspace(id), () => current, (detail) => notify({ title: "Couldn't read your review progress", detail })).then((saved) => {
      if (saved !== null) setMarks((current) => new Map([...saved.map((m) => [markKey(m), m] as const), ...(current ?? [])]));
    });
    return () => { current = false; };
  }, [api, id, notify]);
  // An item approval, an edit, or another window can change coverage without this hook making a write.
  // Use the same projection as the guide. Keep private local state (and an obsolete mark for its banner).
  useEffect(() => {
    if (!view) return;
    setMarks((current) => {
      if (!current) return current;
      const next = new Map(current);
      for (const { path, coverage, fingerprint } of view.files) {
        if (!coverage || !fingerprint) continue;
        if (coverage.selection.length) {
          next.set("file:" + path, { kind: "file", path, fingerprint, value: coverage.selection === "all" ? "all" : [...coverage.selection] });
        } else if (!coverage.changed) next.delete("file:" + path);
      }
      return next;
    });
  }, [view, marks === null]);
  const save = useCallback((mark: WorkspaceMark) => {
    // A mark that threw on its way had no answer, like one the server never got.
    const sent = writes.current.then(() => api.mark(id, mark)).catch((): Result<WorkspaceMark> => NO_ANSWER);
    // Counted from here and not from its turn, or a close would pass a mark that waits behind another. The app marks an
    // item read by itself when it opens, which is nothing the user would miss.
    const request = mark.kind === "read" ? sent : confirming(markAsk(id, mark), sent);
    writes.current = request.then(() => {});
    return request.then((r) => {
      if (!r.ok) {
        notify({ review: id, title: "Couldn't save your review progress", detail: r.error.message });
        return false;
      }
      setMarks((old) => {
        const next = new Map(old).set(markKey(mark), r.data);
        if (r.data.kind === "file" && !r.data.value.length) next.delete(markKey(mark));
        return next;
      });
      return true;
    });
  }, [api, id, notify]);
  const ready = marks !== null;
  const reading = useMemo(() => {
    const result: Reading = { ready, read: new Set(), parked: new Set(), reminders: new Map(), notes: new Map(), noteSources: new Map(), decisions: new Map(), save };
    for (const mark of marks?.values() ?? []) {
      if (mark.kind === "file") result.decisions.set(mark.path, mark);
      else if (mark.kind === "note") {
        if (mark.value) result.notes.set(mark.item, mark.value);
        if (mark.notes) result.noteSources.set(mark.item, mark.notes);
      }
      else if (mark.value && mark.kind === "park") {
        result.parked.add(mark.item);
        if (mark.reminder) result.reminders.set(mark.item, mark.reminder);
      } else if (mark.value) result.read.add(mark.item);
    }
    return result;
  }, [ready, marks, save]);
  const read = item !== undefined && reading.read.has(item);
  useEffect(() => {
    if (ready && item !== undefined && !read) void save({ kind: "read", item, value: true });
  }, [item, read, ready, save]);
  return reading;
}
