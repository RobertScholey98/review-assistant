import { useSyncExternalStore } from "react";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Three letters each, where en-GB's Intl gives September four, so a column of dates keeps one shape. */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Local wall time for saved decisions and run evidence, including the year. */
export function localTimestamp(iso: string, precision: "minute" | "second" = "minute") {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "Time unknown";
  const two = (n: number) => String(n).padStart(2, "0");
  const clock = two(date.getHours()) + ":" + two(date.getMinutes());
  const seconds = precision === "second" ? ":" + two(date.getSeconds()) : "";
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()} · ${clock}${seconds}`;
}

/** The local time of day alone, for something that happens within minutes. */
export function localClock(iso: string): string {
  return localTimestamp(iso).split(" · ").at(-1)!;
}

/**
 * How long ago `iso` was, in the one format every surface uses: now, 5m, 3h, 2d, then the date past a week, with
 * the year only when it is not this one.
 */
export function age(iso: string, now: number): string {
  const then = Date.parse(iso);
  const ms = Math.max(0, now - then);
  if (ms < MINUTE) return "now";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`;
  if (ms < 7 * DAY) return `${Math.floor(ms / DAY)}d`;
  const date = new Date(then);
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return date.getFullYear() === new Date(now).getFullYear() ? day : `${day} ${date.getFullYear()}`;
}

/** `age` in a sentence: "just now", "5m ago", or "on 12 Nov" once it is a date. */
export function ago(iso: string, now: number): string {
  const a = age(iso, now);
  return a === "now" ? "just now" : /^\d+[mhd]$/.test(a) ? `${a} ago` : `on ${a}`;
}

const readers = new Set<() => void>();
let current = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  current = Date.now();
  for (const read of readers) read();
}

/**
 * The one clock every age reads. It ticks once a minute while anything reads it, and a new reader brings every reader
 * up to date, so a sidebar row and a card never show one brainstorm at two ages.
 */
export const clock = {
  now: () => current,
  subscribe(read: () => void): () => void {
    readers.add(read);
    timer ??= setInterval(tick, MINUTE);
    tick();
    return () => {
      readers.delete(read);
      if (readers.size > 0) return;
      clearInterval(timer);
      timer = undefined;
    };
  },
};

/** The current time, fresh every minute so ages stay true while the window is open. */
export function useNow(): number {
  return useSyncExternalStore(clock.subscribe, clock.now);
}
