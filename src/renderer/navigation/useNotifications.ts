import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReviewId, ReviewListing, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { activityFacts, type Fact } from "./notifications";
import { strings } from "./state";
import type { NavigationStore, ReviewMemory } from "./storage";
import { appWindows, find, inFront, listen, outOfSight } from "../panes/windows";

type Row = { facts: Fact[]; memory: ReviewMemory };

export function useNotifications(api: Api, store: NavigationStore, reviews: readonly ReviewListing[] | null, current: ReviewId | null) {
  const [rows, setRows] = useState(new Map<ReviewId, Row>());
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const active = useRef(current);
  active.current = current;
  const receive = useCallback((memory: ReviewMemory, facts: Fact[]) => {
    // Carry old dismissals forward before a clarification or fix becomes
    // ordinary conversation history and loses its former classification.
    const dismissed = new Set(strings(memory.fields.dismissed));
    if (dismissed.size) markRead(memory, facts.filter(f => f.previousKey && dismissed.has(f.previousKey)).map(f => f.key));
    setRows((old) => new Map(old).set(memory.id, { memory, facts }));
  }, []);

  // view() can involve Git. Reuse the active workspace, coalesce bursts and
  // read only one inactive review at a time.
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
        if (result.ok && result.data.review.id === id) receive(memory, activityFacts(result.data));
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
  // Populate the badge on Home as well, without waiting for a click. A
  // routine refresh of the review list must not rescan every checkout.
  const known = useRef(new Set<ReviewId>());
  useEffect(() => {
    if (!reviews) return;
    const live = new Set(reviews.filter(r => r.settledAt === null).map(r => r.id));
    for (const id of live) if (!known.current.has(id)) changed(id);
    for (const id of queue.current) if (!live.has(id)) queue.current.delete(id);
    known.current = live;
  }, [reviews, changed]);
  // Opening the bell refreshes even a review whose events went by during a disconnected stream.
  const show = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setFailed(false);
    for (const review of reviews ?? []) if (review.settledAt === null && review.id !== current) queue.current.add(review.id);
    void drain();
  };
  const read = (id: ReviewId, key: string) => {
    const memory = rows.get(id)?.memory;
    if (!memory) return;
    if (!markRead(memory, [key])) return;
    memory.flush();
    setRows(old => new Map(old));
  };
  const inbox = useMemo(() => notificationFeed(reviews ?? [], rows), [reviews, rows]);
  return { open, show, inbox, pending, failed, read, changed, receive };
}

/** Unread belongs to a specific event in a specific review. Reading it never
 * acknowledges, answers or dismisses the work it describes. */
export function notificationFeed(reviews: readonly ReviewListing[], rows: ReadonlyMap<ReviewId, Row>) {
  return reviews.flatMap(review => {
    const row = rows.get(review.id);
    if (!row || review.settledAt !== null) return [];
    const { notificationReads, dismissed } = row.memory.fields;
    const read = new Set([...strings(notificationReads), ...strings(dismissed)]);
    return row.facts.map(fact => ({
      review, fact, unread: !read.has(fact.key), time: Date.parse(fact.at ?? "") || 0,
    }));
  }).sort((a, b) => b.time - a.time || a.review.id.localeCompare(b.review.id) || a.fact.key.localeCompare(b.fact.key));
}

/** Keep the feed's newest-first order both between types and inside them.
 * A type contains individual links, never one combined notification. */
export function activitySections(inbox: ReturnType<typeof notificationFeed>, scope: ReviewId | null) {
  const sections = new Map<Fact["kind"], typeof inbox>();
  for (const entry of inbox) {
    if (scope && entry.review.id !== scope) continue;
    const kind = entry.fact.kind;
    const section = sections.get(kind);
    if (section) section.push(entry);
    else sections.set(kind, [entry]);
  }
  return [...sections];
}

function markRead(memory: ReviewMemory, keys: string[]) {
  if (!keys.length) return false;
  const seen = new Set(strings(memory.fields.notificationReads));
  const size = seen.size;
  for (const key of keys) seen.add(key);
  if (seen.size === size) return false;
  memory.patch({ notificationReads: [...seen] });
  return true;
}

/** A reply must be in plain sight to count as read in the document. Opening
 * a review, restoring a window or scrolling a list cannot clear other dots. */
function visibleReply({ chain, seq }: Fact["target"]) {
  if (!chain || !seq) return false;
  const el = find('[data-chain-seq="' + chain + '-' + seq + '"]');
  if (!el || !el.ownerDocument.hasFocus()) return false;
  const rect = el.getBoundingClientRect();
  return rect.height > 0 && el.contains(el.ownerDocument.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(10, rect.height / 2)));
}

export type Notifications = ReturnType<typeof useNotifications>;

/** Returning to the app never opens a sheet or consumes the first batch of
 * background events. A subsequent reply arriving in plain sight is read. */
export function useActivity(memory: ReviewMemory, review: ReviewView | null, receive: Notifications["receive"]) {
  const previousEvents = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    if (!review) return;
    const events = activityFacts(review);
    const known = previousEvents.current;
    previousEvents.current = new Set(events.map(e => e.key));
    if (known && inFront() && !outOfSight() && !find("[data-notification-list], [role=dialog]")) {
      markRead(memory, events.filter(e => !known.has(e.key) && visibleReply(e.target)).map(e => e.key));
    }
    receive(memory, events);
  }, [memory, review, receive]);
  useLayoutEffect(() => {
    const leave = () => {
      previousEvents.current = null;
      memory.flush();
    };
    // Moving between panes in different windows keeps the review in front.
    let step: ReturnType<typeof setTimeout> | undefined;
    const blur = () => {
      clearTimeout(step);
      if (appWindows().length === 1) leave();
      else step = setTimeout(() => { if (!inFront()) leave(); }, 100);
    };
    const stops = [
      listen("window", "blur", blur),
      listen("document", "visibilitychange", () => { if (outOfSight()) leave(); }),
    ];
    return () => {
      clearTimeout(step);
      for (const stop of stops) stop();
      leave();
    };
  }, [memory]);
  // A deliberate visit reads only the particular message we just revealed.
  // Activity uses different keys from the outstanding decisions in the guide.
  return useCallback((entry: string) => {
    if (!review) return;
    const events = activityFacts(review);
    const match = events.find(({ target }) => target.chain + "-" + target.seq === entry);
    if (match && visibleReply(match.target) && markRead(memory, [match.key])) {
      memory.flush();
      receive(memory, events);
    }
  }, [review, memory, receive]);
}
