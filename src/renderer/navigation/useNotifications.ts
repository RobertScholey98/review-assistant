import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReviewId, ReviewListing, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { catchUp, groupedFacts, statusFacts, type Fact, type Group } from "./notifications";
import { strings } from "./state";
import type { NavigationStore, ReviewMemory } from "./storage";
import { appWindows, inFront, listen, outOfSight } from "../panes/windows";

type Row = { facts: Fact[]; memory: ReviewMemory };

export function useNotifications(api: Api, store: NavigationStore, reviews: readonly ReviewListing[] | null, current: ReviewId | null) {
  const [rows, setRows] = useState(new Map<ReviewId, Row>());
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const active = useRef(current);
  active.current = current;
  const receive = useCallback((memory: ReviewMemory, facts: Fact[]) => {
    setRows((old) => new Map(old).set(memory.id, { memory, facts }));
  }, []);

  // view() can involve Git. Reuse the active workspace, and read inactive reviews only on demand
  // or after a change event. A set coalesces bursts and only one background read runs at a time.
  const queue = useRef(new Set<ReviewId>());
  const running = useRef(false);
  const mounted = useRef(true);
  const drain = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setPending(true);
    while (queue.current.size && mounted.current) {
      const id = queue.current.values().next().value!;
      queue.current.delete(id);
      if (id === active.current) continue;
      try {
        const [memory, result] = await Promise.all([store.load(id), api.view(id)]);
        if (!mounted.current || id === active.current || queue.current.has(id)) continue;
        if (result.ok && result.data.review.id === id) receive(memory, statusFacts(result.data));
        else setFailed(true);
      } catch {
        if (mounted.current) setFailed(true);
      }
    }
    running.current = false;
    if (mounted.current) setPending(false);
  }, [api, store, receive]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const changed = useCallback((id: ReviewId) => {
    if (id === active.current) return;
    queue.current.add(id);
    timer.current ??= setTimeout(() => {
      timer.current = null;
      void drain();
    }, 500);
  }, [drain]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  // Opening the bell refreshes even a review whose events went by during a disconnected stream.
  const show = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setFailed(false);
    for (const review of reviews ?? []) if (review.settledAt === null && review.id !== current) queue.current.add(review.id);
    void drain();
  };
  const dismiss = (id: ReviewId, group: Group) => {
    const row = rows.get(id);
    if (!row) return;
    const { memory } = row;
    memory.patch({ dismissed: [...new Set([...strings(memory.fields.dismissed), ...group.keys])] });
    memory.flush();
    setRows((old) => new Map(old));
  };
  const inbox = useMemo(() => (reviews ?? []).flatMap((review) => {
    const row = rows.get(review.id);
    if (!row || review.settledAt !== null) return [];
    const groups = groupedFacts(row.facts, row.memory.fields.dismissed);
    return groups.length ? [{ review, groups }] : [];
  }), [reviews, rows]);
  return { open, show, inbox, pending, failed, dismiss, changed, receive };
}

export type Notifications = ReturnType<typeof useNotifications>;

/** Only foreground visits move the baseline. Background events must still be new when focus returns. */
export function useCatchUp(memory: ReviewMemory, review: ReviewView | null, direct: boolean, receive: Notifications["receive"]) {
  const [groups, setGroups] = useState<Group[]>([]);
  const latest = useRef<Fact[] | null>(null);
  const away = useRef(true);
  const foreground = useRef(inFront());
  const show = useRef(!direct);
  const record = useCallback(() => {
    if (latest.current) memory.patch({ visit: { at: Date.now(), keys: latest.current.map((f) => f.key) } });
  }, [memory]);
  const resume = useCallback(() => {
    if (outOfSight()) return;
    foreground.current = true;
    if (!latest.current || !away.current) return;
    if (show.current) setGroups(catchUp(latest.current, memory.fields.visit, memory.fields.dismissed, Date.now()));
    show.current = true;
    away.current = false;
    record();
  }, [memory, record]);

  useLayoutEffect(() => {
    if (!review) return;
    const before = latest.current;
    latest.current = statusFacts(review);
    receive(memory, latest.current);
    if (away.current) {
      if (foreground.current) resume();
    } else if (before?.length !== latest.current.length || latest.current.some((fact, i) => before[i]?.key !== fact.key)) record();
  }, [memory, review, receive, record, resume]);
  useLayoutEffect(() => {
    const leave = () => {
      if (!away.current) record();
      foreground.current = false;
      away.current = true;
      memory.flush();
    };
    // Focus already asks the service for a fresh view. Use that response to catch
    // events missed while the computer slept, before advancing the visit.
    const arrive = () => { foreground.current = !outOfSight(); };
    // Going from one of the app's windows to another is not leaving. The next window has the focus a moment later.
    let step: ReturnType<typeof setTimeout> | undefined;
    const blur = () => {
      clearTimeout(step);
      if (appWindows().length === 1) leave();
      else step = setTimeout(() => { if (!inFront()) leave(); }, 100);
    };
    const stops = [
      listen("window", "blur", blur),
      listen("window", "focus", arrive),
      listen("document", "visibilitychange", () => outOfSight() ? leave() : arrive()),
    ];
    window.addEventListener("pagehide", leave);
    return () => {
      clearTimeout(step);
      for (const stop of stops) stop();
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [memory, record]);
  const close = useCallback(() => setGroups([]), []);
  return { groups, close, remove: (group: Group) => setGroups((old) => old.filter((g) => g !== group)) };
}
