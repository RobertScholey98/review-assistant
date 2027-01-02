import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ItemId, PrivateNote, Reminder, ReviewId, ReviewView, WorkspaceMark } from "../core/types";
import type { Api } from "./api";
import type { Notice } from "./notice";
import { ReviewMarks } from "./workspace/marks";

export { markAsk, markKey, removalUnsettled } from "./workspace/marks";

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
  /** Whether what is stored of an item's note or park is what this page sent in a save of its own that had no answer. */
  ownSave: (kind: "note" | "park", item: ItemId) => boolean;
};

export const ReadingContext = createContext<Reading | null>(null);
export function useReading() {
  const value = useContext(ReadingContext);
  if (!value) throw new Error("Reading state needs an open review");
  return value;
}

/** `turn` changes whenever the marks may have changed elsewhere, and they are read again. */
export function useReviewReading(api: Api, id: ReviewId, item: ItemId | undefined, notify: (n: Notice) => void, view?: ReviewView | null, turn = "", refreshView?: () => void): Reading {
  const tell = useRef(notify);
  tell.current = notify;
  // One for each review that is opened: the workspace is mounted anew for another review.
  const [store] = useState(() => new ReviewMarks(api, id, (notice) => tell.current(notice), refreshView));
  const { ready, marks } = useSyncExternalStore(store.subscribe, store.state, store.state);
  const { save, ownSave } = store;
  useEffect(() => store.open(), [store]);
  const read = useRef(turn);
  useEffect(() => {
    if (read.current === turn) return;
    read.current = turn;
    store.reload();
  }, [store, turn]);
  useEffect(() => {
    if (view) store.project(view.files);
  }, [store, view]);
  useEffect(() => store.visit(item), [store, item]);
  return useMemo(() => {
    const result: Reading = { ready, read: new Set(), parked: new Set(), reminders: new Map(), notes: new Map(), noteSources: new Map(), decisions: new Map(), save, ownSave };
    for (const mark of marks.values()) {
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
  }, [ready, marks, save, ownSave]);
}
