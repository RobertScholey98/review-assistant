import { FlashList, type FlashListRef, type ListRenderItemInfo } from "@shopify/flash-list";
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent, type TextStyle, type ViewStyle } from "react-native";
import { MONO, type Theme } from "../ui";
import type { Highlighter } from "./highlighter.ts";
import { useScrollMeters, type Drawn, type ScrollRecord } from "./meters.ts";
import type { DiffList, HeaderItem, HunkItem, Item, LineItem, RowKind } from "./rows.ts";
import type { Token, Tone } from "./syntax.ts";

const CODE_SIZE = 12;
const GUTTER_SIZE = 10;
const LINE_HEIGHT = 17;

/** Every style a row needs, made once for a theme and a gutter width, so rendering a row builds no style objects. */
export type Look = {
  readonly row: Record<RowKind, ViewStyle>;
  readonly gutter: Record<RowKind, TextStyle>;
  readonly code: TextStyle;
  readonly tone: Record<string, TextStyle>;
  readonly hunkRow: ViewStyle;
  readonly hunkText: TextStyle;
  readonly header: ViewStyle;
  readonly headerCount: TextStyle;
  readonly headerLine: ViewStyle;
  readonly headerPath: TextStyle;
  readonly added: TextStyle;
  readonly removed: TextStyle;
};

const palettes = {
  light: {
    add: "#e3f5e8", del: "#fde8e6", hunk: "#eceff6",
    tone: { keyword: "#8a3ffc", name: "#0b57b0", string: "#0a6b34", literal: "#9a4a00", comment: "#6f7377" },
  },
  dark: {
    add: "#12301d", del: "#3b1818", hunk: "#1b2231",
    tone: { keyword: "#d2a8ff", name: "#79c0ff", string: "#7ee787", literal: "#ffa657", comment: "#8b949e" },
  },
} satisfies Record<string, { add: string; del: string; hunk: string; tone: Record<Tone, string> }>;

/** The width of one character of the gutter's face, used until the screen has measured the real one. Menlo's is 0.602 of its size. */
export const GUTTER_CHARACTER = GUTTER_SIZE * 0.61;
/** The text the screen measures to learn that width, and its style. */
export const GUTTER_PROBE = { text: "0000000000", style: { fontFamily: MONO, fontSize: GUTTER_SIZE } satisfies TextStyle };

export function makeLook(theme: Theme, dark: boolean, gutterChars: number, characterWidth: number): Look {
  const palette = dark ? palettes.dark : palettes.light;
  const row: ViewStyle = { flexDirection: "row", minHeight: LINE_HEIGHT };
  const gutter: TextStyle = {
    width: Math.ceil(gutterChars * characterWidth) + 10,
    paddingLeft: 4,
    paddingRight: 6,
    fontFamily: MONO,
    fontSize: GUTTER_SIZE,
    lineHeight: LINE_HEIGHT,
    fontVariant: ["tabular-nums"],
    color: theme.muted,
  };
  const tone: Record<string, TextStyle> = {};
  for (const [name, color] of Object.entries(palette.tone)) tone[name] = { color };
  return {
    row: {
      ctx: row,
      add: { ...row, backgroundColor: palette.add },
      del: { ...row, backgroundColor: palette.del },
      hunk: row,
      meta: row,
    },
    gutter: { ctx: gutter, add: { ...gutter, color: theme.good }, del: { ...gutter, color: theme.bad }, hunk: gutter, meta: gutter },
    // `flex: 1` gives the text the width left beside the gutter, so it wraps there. A word longer than that width is
    // broken between characters by both platforms.
    code: { flex: 1, paddingRight: 8, fontFamily: MONO, fontSize: CODE_SIZE, lineHeight: LINE_HEIGHT, color: theme.text },
    tone,
    hunkRow: { backgroundColor: palette.hunk, paddingHorizontal: 8, paddingVertical: 4, marginTop: 6 },
    hunkText: { fontFamily: MONO, fontSize: GUTTER_SIZE, lineHeight: 14, color: theme.muted },
    header: {
      backgroundColor: theme.card,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    headerCount: { fontSize: 12, fontWeight: "600", color: theme.muted },
    headerLine: { flexDirection: "row", alignItems: "baseline", gap: 8 },
    headerPath: { flex: 1, fontFamily: MONO, fontSize: 13, color: theme.text },
    added: { fontFamily: MONO, fontSize: 12, fontVariant: ["tabular-nums"], color: theme.good },
    removed: { fontFamily: MONO, fontSize: 12, fontVariant: ["tabular-nums"], color: theme.bad },
  };
}

/** What every row is given through FlashList's `extraData`. A new object redraws every mounted row, so it is memoised. */
type Extra = { readonly look: Look; readonly highlighter: Highlighter };

// Which items have a mounted row, counted because a row can be mounted twice for a moment while FlashList moves it.
// Rows that have scrolled out stay mounted where they were until FlashList reuses them, so this is exactly what is
// drawn. The blank-space measurement reads it.
const mounted = new Map<number, number>();

function useMounted(index: number): void {
  useLayoutEffect(() => {
    mounted.set(index, (mounted.get(index) ?? 0) + 1);
    return () => {
      const left = (mounted.get(index) ?? 1) - 1;
      if (left > 0) mounted.set(index, left);
      else mounted.delete(index);
    };
  }, [index]);
}

/**
 * The unbroken run of mounted rows around what JavaScript believes is in view. FlashList gives the visible indices and
 * each row's layout; which rows are mounted is known from the rows themselves.
 */
function drawnAround(flash: FlashListRef<Item>, count: number, footer: number): Drawn | null {
  let visible: { startIndex: number; endIndex: number };
  let viewport: number;
  let content: number;
  try {
    visible = flash.computeVisibleIndices();
    viewport = flash.getWindowSize().height;
    content = flash.getChildContainerDimensions().height;
  } catch {
    // FlashList throws from these until it has measured itself.
    return null;
  }
  const first = flash.getFirstItemOffset();
  const max = Math.max(0, content + first + footer - viewport);
  let low = -1;
  for (let i = Math.max(0, visible.startIndex); i <= visible.endIndex; i++) {
    if (mounted.has(i)) {
      low = i;
      break;
    }
  }
  if (low < 0) return { known: true, top: 0, bottom: 0, max, viewport };
  let high = low;
  while (low > 0 && mounted.has(low - 1)) low -= 1;
  while (high < count - 1 && mounted.has(high + 1)) high += 1;
  const top = flash.getLayout(low);
  const bottom = flash.getLayout(high);
  if (!top || !bottom) return null;
  return {
    known: true,
    top: low === 0 ? 0 : top.y + first,
    bottom: high === count - 1 ? max + viewport : bottom.y + bottom.height + first,
    max,
    viewport,
  };
}

function coloured(text: string, tokens: readonly Token[], tone: Record<string, TextStyle>): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.start > at) parts.push(text.slice(at, token.start));
    parts.push(<Text key={i} style={tone[token.tone]}>{text.slice(token.start, token.end)}</Text>);
    at = token.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

const LineRow = memo(function LineRow({ item, extra }: { item: LineItem; extra: Extra }) {
  useMounted(item.index);
  const { highlighter, look } = extra;
  const { chunk, slot } = item;
  // Subscribing asks for the chunk to be tokenised, and happens after the row is committed, so no parsing runs while
  // rows render. Only this chunk's rows are told when it is ready.
  const subscribe = useCallback((listener: () => void) => highlighter.subscribe(chunk, listener), [highlighter, chunk]);
  const tokens = useSyncExternalStore(subscribe, () => highlighter.tokensFor(chunk, slot));
  const kind = item.row.kind;
  const text = item.row.text;
  return (
    <View style={look.row[kind]}>
      <Text style={look.gutter[kind]} numberOfLines={1} ellipsizeMode="clip">{item.gutter}</Text>
      <Text style={look.code}>{tokens === undefined || tokens.length === 0 ? text : coloured(text, tokens, look.tone)}</Text>
    </View>
  );
});

const HunkRow = memo(function HunkRow({ item, extra }: { item: HunkItem; extra: Extra }) {
  useMounted(item.index);
  return (
    <View style={extra.look.hunkRow}>
      <Text style={extra.look.hunkText}>{item.text}</Text>
    </View>
  );
});

const HeaderContent = memo(function HeaderContent({ item, look }: { item: HeaderItem; look: Look }) {
  return (
    <View style={look.header}>
      <Text style={look.headerCount}>Change {item.change} of {item.of}</Text>
      <View style={look.headerLine}>
        <Text style={look.headerPath} numberOfLines={1} ellipsizeMode="middle">{item.path}</Text>
        <Text style={look.added}>+{item.added}</Text>
        <Text style={look.removed}>−{item.removed}</Text>
      </View>
    </View>
  );
});

/** The header in its place in the list. The copy FlashList sticks to the top is not a row of the list, so it is not counted as one. */
const HeaderRow = memo(function HeaderRow({ item, extra }: { item: HeaderItem; extra: Extra }) {
  useMounted(item.index);
  return <HeaderContent item={item} look={extra.look} />;
});

function renderItem({ item, extraData, target }: ListRenderItemInfo<Item>) {
  const extra = extraData as Extra;
  if (item.kind === "line") return <LineRow item={item} extra={extra} />;
  if (item.kind === "hunk") return <HunkRow item={item} extra={extra} />;
  return target === "StickyHeader" ? <HeaderContent item={item} look={extra.look} /> : <HeaderRow item={item} extra={extra} />;
}

const keyOf = (item: Item): string => item.key;
const typeOf = (item: Item): string => item.kind;

const sleep = (time: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, time));
const round = (value: number): number => Math.round(value * 10) / 10;

/**
 * How far past a header's top a jump lands, in points.
 *
 * A jump to the top itself shows the wrong header in FlashList 2.3.3, for two reasons that meet.
 * 1. The header's offset is a sum of measured heights and need not fall on a device pixel, and iOS rounds a scroll
 *    offset to one. In the Simulator the list stopped 0.067 points short. FlashList compares the two exactly
 *    (StickyHeaders.tsx, `currentY <= adjustedValue`), so it still takes the header of the change before as the one
 *    that is stuck, in the last points of being pushed out by the next.
 * 2. That push is a transform the native driver computes from scroll events (StickyHeaders.tsx, `translateY:
 *    scrollY.interpolate`). When the stuck header or its push range changes, the transform is made again and starts
 *    from JavaScript's copy of the scroll offset, which the native driver never updates and so is 0. Until the next
 *    scroll event the stuck header is drawn unpushed, over the header that belongs there. A finger's scroll always
 *    has a next event. A jump does not.
 * So any scroll made by code that stops within a header's height above the next header shows it, not only an exact
 * one. One point past the top is outside that range, and the right header is the stuck one.
 */
const JUMP_PAST = 1;

export type Jump = {
  readonly change: number;
  /** Time until the list had scrolled there and every row in view was committed. Null when that was not seen within three seconds. */
  readonly drawnMs: number | null;
  /** Time until FlashList's own promise for the jump settled. It waits 200 ms after its last scroll before it does. */
  readonly settledMs: number;
  /** Where the list stopped, less the top of the header it was sent to, in points. */
  readonly landed: number;
  /** The change whose header was stuck to the top once the jump had settled. It must be `change`. */
  readonly stuck: number | null;
};

/** A scroll as the screen is told of it: what the meters counted, and how long the rows in view then waited for their colours. */
export type ListScroll = ScrollRecord & {
  /**
   * Time from the last scroll event JavaScript received until every line in view had its colours. Zero when they
   * already had them. Null with colour off, or when it took more than three seconds.
   */
  readonly colouredMs: number | null;
};

/** One steady scroll of the test. */
export type Segment = {
  /** The change scrolled through, or null for the whole diff from the top. */
  readonly change: number | null;
  readonly path: string;
  /** The jump to the change's start. Null for the whole diff. */
  readonly jump: Jump | null;
  readonly ms: number;
  readonly scroll: ListScroll;
  /** Chunks tokenised during the scroll, and the time that took. */
  readonly highlight: { readonly chunks: number; readonly ms: number; readonly skipped: number };
};

export type Totals = {
  readonly ms: number;
  readonly distance: number;
  readonly uiFrames: number;
  readonly uiDropped: number;
  readonly uiLongestMs: number;
  readonly jsFrames: number;
  readonly jsDropped: number;
  readonly jsLongestMs: number;
  readonly blankKnown: boolean;
  readonly blankMs: number;
  readonly blankMaxPoints: number;
};

export type ScrollTestOptions = {
  /** Points a second. */
  readonly speed: number;
  /** How long to scroll through each change. */
  readonly seconds: number;
  /** One pass over the whole diff from the top, however long it takes, in place of a part of each change. */
  readonly full: boolean;
  /** Scroll from JavaScript even when the UI thread could. */
  readonly forceJs: boolean;
};

export type ScrollTest = {
  readonly mode: "changes" | "full";
  readonly speed: number;
  readonly seconds: number;
  readonly colour: boolean;
  /** Which thread moved the list during the steady scrolls. */
  readonly driver: "ui-thread" | "javascript";
  readonly driverNote: string | null;
  /** Whether the whole-diff pass ended at the end of the content. Null for the pass by changes. */
  readonly reachedEnd: boolean | null;
  readonly segments: Segment[];
  readonly totals: Totals;
  /** Jumps between far-apart changes, after the steady scrolls, when every row on the way has been measured. */
  readonly jumps: Jump[];
  /** The result in one line. */
  readonly summary: string;
};

/** Thrown out of a test whose list was unmounted under it, as happens when a link loads the diff again. */
export class ListGone extends Error {
  constructor() {
    super("The list was replaced before the test finished.");
  }
}

export type GoToOptions = {
  /** Which change, counted from 1. */
  readonly change: number;
  /** Points past the top of its header. Negative stops short of it. */
  readonly by: number;
  /** Points to scroll down after arriving, at `speed`. Zero stays put. */
  readonly then: number;
  readonly speed: number;
};

export type GoTo = { readonly jump: Jump; readonly scroll: ListScroll | null; readonly offset: number; readonly stuck: number | null };

export type DiffListHandle = {
  runScrollTest(options: ScrollTestOptions): Promise<ScrollTest>;
  /** Put the list at a known place, for a screenshot. Nothing can touch the Simulator's screen. */
  goTo(options: GoToOptions): Promise<GoTo>;
};

type Props = {
  readonly list: DiffList;
  readonly highlighter: Highlighter;
  readonly look: Look;
  /** FlashList's `drawDistance`: how far outside the viewport rows are drawn ahead. Undefined keeps its default of 250 points. */
  readonly drawDistance: number | undefined;
  /** Move the stuck header from JavaScript and not with the native driver. Only for comparing the two. */
  readonly stickyOnJs: boolean;
  /** Space left under the last row, so it can be scrolled clear of the home indicator. */
  readonly bottomInset: number;
  /** The first rows are on the screen. `flashListMs` is FlashList's own count from when it was mounted. */
  readonly onFirstDraw: (flashListMs: number) => void;
  readonly onScroll: (scroll: ListScroll) => void;
  /** Something the list could not do. The screen shows it and reports it. */
  readonly onProblem: (where: string, cause: unknown) => void;
  readonly handle: Ref<DiffListHandle>;
};

// After the steady scrolls: back and forth, so each jump is far.
const JUMP_ORDER = [0, 3, 1, 4, 2];
/** Enough for 10,000 wrapped rows at the slowest speed anyone would ask for. */
const FULL_LIMIT_MS = 5 * 60 * 1000;
const COLOUR_LIMIT_MS = 3000;

function totalsOf(segments: readonly Segment[]): Totals {
  const sum = (pick: (segment: Segment) => number): number => segments.reduce((total, segment) => total + pick(segment), 0);
  const most = (pick: (segment: Segment) => number): number => segments.reduce((top, segment) => Math.max(top, pick(segment)), 0);
  return {
    ms: round(sum((segment) => segment.ms)),
    distance: sum((segment) => segment.scroll.ui.distance),
    uiFrames: sum((segment) => segment.scroll.ui.frames.frames),
    uiDropped: sum((segment) => segment.scroll.ui.frames.dropped),
    uiLongestMs: most((segment) => segment.scroll.ui.frames.longestMs),
    jsFrames: sum((segment) => segment.scroll.js?.frames ?? 0),
    jsDropped: sum((segment) => segment.scroll.js?.dropped ?? 0),
    jsLongestMs: most((segment) => segment.scroll.js?.longestMs ?? 0),
    blankKnown: segments.every((segment) => segment.scroll.ui.blankKnown),
    blankMs: round(sum((segment) => segment.scroll.ui.blankMs)),
    blankMaxPoints: most((segment) => segment.scroll.ui.blankMaxPoints),
  };
}

export const DiffListView = memo(function DiffListView({ list, highlighter, look, drawDistance, stickyOnJs, bottomInset, onFirstDraw, onScroll: tellScroll, onProblem, handle }: Props) {
  const flashRef = useRef<FlashListRef<Item> | null>(null);
  const state = useRef({
    drawn: null as Drawn | null,
    /** The offset in the last scroll event JavaScript received, and when it came. */
    offset: 0,
    scrollAt: 0,
    scrollEvents: 0,
    /** The item whose header FlashList has stuck to the top, or -1. */
    stuckIndex: -1,
    jump: null as { index: number; by: number; done: () => void } | null,
    /** Reanimated has hold of the scroll view, so the UI thread can read its offset and scroll it. */
    uiReady: false,
    gone: false,
  }).current;
  const count = list.items.length;
  useEffect(() => () => {
    state.gone = true;
  }, [state]);

  /** How long the lines now in view waited for their colours after the scroll stopped. */
  const colouredAfterStop = useCallback(async (): Promise<number | null> => {
    const flash = flashRef.current;
    if (!flash || !highlighter.isEnabled()) return null;
    // Scroll events that were already on their way are let in first, so "in view" is where the list came to rest.
    await sleep(100);
    const stoppedAt = state.scrollAt;
    const chunks = new Set<number>();
    try {
      const visible = flash.computeVisibleIndices();
      for (let i = Math.max(0, visible.startIndex); i <= visible.endIndex; i++) {
        const item = list.items[i];
        if (item?.kind === "line") chunks.add(item.chunk);
      }
    } catch {
      return null;
    }
    const readyAt = await Promise.race([highlighter.whenReady(chunks), sleep(COLOUR_LIMIT_MS).then(() => null)]);
    return readyAt === null ? null : Math.max(0, round(readyAt - stoppedAt));
  }, [highlighter, list, state]);

  const onRecord = useCallback((record: ScrollRecord) => {
    void colouredAfterStop().then((colouredMs) => tellScroll({ ...record, colouredMs }));
  }, [colouredAfterStop, tellScroll]);
  const meters = useScrollMeters(onRecord);

  const setFlash = useCallback((flash: FlashListRef<Item> | null) => {
    flashRef.current = flash;
    const scroller = flash?.getNativeScrollRef();
    if (!scroller) return;
    // Reanimated's frame callback reads the offset of this scroll view and scrolls it, both on the UI thread. The
    // scroll view is FlashList's own, not one Reanimated made, so a failure here is caught and said, not thrown.
    try {
      meters.scrollRef(scroller as never);
      state.uiReady = true;
    } catch (cause) {
      state.uiReady = false;
      onProblem("UI-thread scroll view", cause);
    }
  }, [meters, onProblem, state]);

  /** A jump is done when the list has scrolled to its target and every row in view there is committed. */
  const checkJump = useCallback(() => {
    const jump = state.jump;
    const flash = flashRef.current;
    const drawn = state.drawn;
    if (!jump || !flash || !drawn) return;
    const layout = flash.getLayout(jump.index);
    if (!layout) return;
    const target = Math.max(0, Math.min(layout.y + flash.getFirstItemOffset() + jump.by, drawn.max));
    if (Math.abs(state.offset - target) > 2) return;
    if (drawn.top > state.offset + 1 || drawn.bottom < Math.min(state.offset, drawn.max) + drawn.viewport - 1) return;
    state.jump = null;
    jump.done();
  }, [state]);

  const publishDrawn = useCallback(() => {
    const flash = flashRef.current;
    if (!flash) return;
    const next = drawnAround(flash, count, bottomInset);
    if (!next) return;
    const last = state.drawn;
    state.drawn = next;
    // Each write crosses to the UI thread, so nothing is sent when nothing changed.
    if (!last || last.top !== next.top || last.bottom !== next.bottom || last.max !== next.max || last.viewport !== next.viewport) meters.setDrawn(next);
    checkJump();
  }, [bottomInset, checkJump, count, meters, state]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    state.offset = event.nativeEvent.contentOffset.y;
    state.scrollAt = performance.now();
    state.scrollEvents += 1;
    if (state.jump !== null) checkJump();
  }, [checkJump, state]);

  const onLoad = useCallback((info: { elapsedTimeInMs: number }) => {
    publishDrawn();
    onFirstDraw(info.elapsedTimeInMs);
  }, [onFirstDraw, publishDrawn]);

  const onSticky = useCallback((current: number) => {
    state.stuckIndex = current;
  }, [state]);

  useImperativeHandle(handle, () => {
    const stuckChange = (): number | null => {
      const item = list.items[state.stuckIndex];
      return item?.kind === "header" ? item.change : null;
    };
    const headerTop = (flash: FlashListRef<Item>, change: number): number =>
      (flash.getLayout(list.headerIndices[change] ?? -1)?.y ?? 0) + flash.getFirstItemOffset();

    /** Jump to a change's header, `by` points past its top. See JUMP_PAST for why the default is not zero. */
    const jumpTo = async (flash: FlashListRef<Item>, change: number, by: number = JUMP_PAST): Promise<Jump> => {
      if (state.gone) throw new ListGone();
      const index = list.headerIndices[change]!;
      const started = performance.now();
      let drawnMs: number | null = null;
      const drawn = new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          state.jump = null;
          resolve();
        }, 3000);
        state.jump = {
          index,
          by,
          done: () => {
            clearTimeout(timer);
            drawnMs = round(performance.now() - started);
            resolve();
          },
        };
      });
      const settled = flash.scrollToIndex({ index, animated: false, viewOffset: by });
      // When the list is already there, no scroll event or commit will come to say so.
      checkJump();
      await drawn;
      await Promise.race([settled, sleep(5000)]);
      const settledMs = round(performance.now() - started);
      // FlashList works out which header is stuck from scroll events, and React commits it a moment later.
      await sleep(100);
      return { change: change + 1, drawnMs, settledMs, landed: Math.round((state.offset - headerTop(flash, change)) * 1000) / 1000, stuck: stuckChange() };
    };

    const jumpThrough = async (flash: FlashListRef<Item>, order: readonly number[]): Promise<Jump[]> => {
      const jumps: Jump[] = [];
      for (const change of order) {
        if (change < list.headerIndices.length) jumps.push(await jumpTo(flash, change));
      }
      return jumps;
    };

    /** Scroll down from JavaScript, one `scrollToOffset` a frame. A busy JavaScript thread slows this scroll itself. */
    const scrollFromJs = (flash: FlashListRef<Item>, speed: number, until: number, limitMs: number): Promise<void> => new Promise((resolve) => {
      let y = state.offset;
      let last = performance.now();
      let atEnd = 0;
      const started = last;
      const step = () => {
        const at = performance.now();
        const next = Math.min(y + (speed * (at - last)) / 1000, state.drawn?.max ?? 0, until);
        atEnd = next > y ? 0 : atEnd + (at - last);
        last = at;
        if (next > y) {
          y = next;
          flash.scrollToOffset({ offset: y, animated: false });
        }
        if (atEnd >= 600 || y >= until || at - started > limitMs) resolve();
        else setTimeout(step, 8);
      };
      setTimeout(step, 8);
    });

    // Which thread moves the list is settled by the first steady scroll and kept for the rest of a test.
    const driver = { byJs: false, proven: false, note: null as string | null };

    /** Scroll down at a steady speed until `until`, the end of the content or `limitMs`, counting frames on both threads. */
    const steady = async (flash: FlashListRef<Item>, speed: number, until: number, limitMs: number): Promise<ListScroll> => {
      let scroll: ScrollRecord | null = null;
      if (state.gone) throw new ListGone();
      if (!driver.byJs) {
        const eventsBefore = state.scrollEvents;
        const script = meters.script(speed, until);
        let moving = driver.proven;
        // The UI thread should be scrolling now. If no scroll event reaches JavaScript in two seconds, the command
        // is not reaching the scroll view, and the test falls back to scrolling from JavaScript.
        for (let i = 0; i < 20 && !moving; i++) {
          await sleep(100);
          moving = state.scrollEvents !== eventsBefore;
        }
        if (moving) {
          driver.proven = true;
          const limit = setTimeout(script.stop, limitMs);
          scroll = await Promise.race([script.done, sleep(limitMs + 5000).then(() => null)]);
          clearTimeout(limit);
          if (state.gone) throw new ListGone();
          if (scroll === null) throw new Error("The UI thread did not report the end of a scripted scroll.");
        } else {
          script.stop();
          await Promise.race([script.done, sleep(1000)]);
          driver.byJs = true;
          driver.note = "The UI thread's scroll command did not move the list, so JavaScript scrolled it.";
        }
      }
      if (scroll === null) {
        const script = meters.script(null);
        await scrollFromJs(flash, speed, until, limitMs);
        script.stop();
        scroll = await Promise.race([script.done, sleep(2000).then(() => null)]);
        if (state.gone) throw new ListGone();
        if (scroll === null) throw new Error("The UI thread did not report the end of a scripted scroll.");
      }
      return { ...scroll, colouredMs: await colouredAfterStop() };
    };

    /**
     * One steady scroll: through the whole diff when `change` is null, or from a change's start for `seconds`.
     * The stretch is set as a distance, not a time, so the UI thread ends it by itself and every run crosses the same
     * rows. JavaScript's timers cannot be trusted to end it: see the note at the top of meters.ts.
     */
    const segment = async (flash: FlashListRef<Item>, change: number | null, speed: number, seconds: number): Promise<Segment> => {
      const jump = change === null ? null : await jumpTo(flash, change);
      publishDrawn();
      let until = Number.MAX_SAFE_INTEGER;
      if (change !== null) {
        // A change is scrolled until its last row is at the bottom of the screen. The last change ends with the content.
        const end = change + 1 < list.headerIndices.length ? headerTop(flash, change + 1) - (state.drawn?.viewport ?? 0) : until;
        until = Math.max(state.offset, Math.min(end, state.offset + speed * seconds));
      }
      const before = highlighter.stats();
      const started = performance.now();
      const scroll = await steady(flash, speed, until, change === null ? FULL_LIMIT_MS : seconds * 3000 + 5000);
      const ms = round(performance.now() - started);
      const after = highlighter.stats();
      return {
        change: change === null ? null : change + 1,
        path: change === null ? "the whole diff" : fixturePath(list, change),
        jump,
        ms,
        scroll,
        highlight: { chunks: after.tokenised - before.tokenised, ms: round(after.totalMs - before.totalMs), skipped: after.skipped - before.skipped },
      };
    };

    /** Run `work` with user-scroll reports off, and leave them off until the last scripted scroll event has passed. */
    const scripted = async <T,>(work: (flash: FlashListRef<Item>) => Promise<T>): Promise<T> => {
      const flash = flashRef.current;
      if (!flash) throw new Error("The list is not mounted.");
      meters.setQuiet(true);
      try {
        return await work(flash);
      } finally {
        setTimeout(() => meters.setQuiet(false), 500);
      }
    };

    return {
      runScrollTest: ({ speed, seconds, full, forceJs }) => scripted(async (flash) => {
        driver.proven = false;
        driver.byJs = forceJs || !state.uiReady;
        driver.note = forceJs ? "The link asked for JavaScript to scroll the list."
          : state.uiReady ? null
          : "Reanimated could not take hold of the list's scroll view, so JavaScript scrolled it.";
        flash.scrollToOffset({ offset: 0, animated: false });
        await sleep(400);
        publishDrawn();
        if (!state.drawn || state.drawn.max <= 0) throw new Error("The list has nothing to scroll.");

        const segments: Segment[] = [];
        let reachedEnd: boolean | null = null;
        if (full) {
          segments.push(await segment(flash, null, speed, 0));
          reachedEnd = Math.abs(state.offset - (state.drawn?.max ?? 0)) <= 2;
        } else {
          for (let change = 0; change < list.headerIndices.length; change++) segments.push(await segment(flash, change, speed, seconds));
        }
        await sleep(300);
        const jumps = await jumpThrough(flash, JUMP_ORDER);

        const totals = totalsOf(segments);
        const drawnTimes = [...segments.map((part) => part.jump?.drawnMs), ...jumps.map((jump) => jump.drawnMs)].filter((time) => time != null);
        const wrongHeader = [...segments.map((part) => part.jump), ...jumps].filter((jump) => jump !== null && jump.stuck !== jump.change).length;
        const summary = [
          full ? `whole diff at ${speed} points a second in ${Math.round(totals.ms / 1000)} s` : `${segments.length} changes at ${speed} points a second for ${seconds} s each`,
          `${totals.distance} points`,
          `UI ${totals.uiFrames} frames, ${totals.uiDropped} dropped, longest ${totals.uiLongestMs} ms`,
          `JavaScript ${totals.jsFrames} frames, ${totals.jsDropped} dropped, longest ${totals.jsLongestMs} ms`,
          totals.blankKnown ? `blank ${totals.blankMs} ms, largest gap ${totals.blankMaxPoints} points` : "blank space not measured",
          drawnTimes.length > 0 ? `jumps drawn in ${Math.min(...drawnTimes)} to ${Math.max(...drawnTimes)} ms` : "no jump was seen to finish",
          wrongHeader === 0 ? "right header after every jump" : `wrong header after ${wrongHeader} jumps`,
          driver.byJs ? "scrolled by JavaScript" : "scrolled by the UI thread",
        ].join("; ");
        return {
          mode: full ? "full" : "changes",
          speed,
          seconds,
          colour: highlighter.isEnabled(),
          driver: driver.byJs ? "javascript" : "ui-thread",
          driverNote: driver.note,
          reachedEnd,
          segments,
          totals,
          jumps,
          summary,
        };
      }),

      goTo: ({ change, by, then, speed }) => scripted(async (flash) => {
        driver.proven = false;
        driver.byJs = !state.uiReady;
        const at = Math.min(Math.max(change, 1), list.headerIndices.length) - 1;
        const jump = await jumpTo(flash, at, by);
        publishDrawn();
        const scroll = then > 0 ? await steady(flash, speed, state.offset + then, 60000) : null;
        await sleep(150);
        return { jump, scroll, offset: Math.round(state.offset * 1000) / 1000, stuck: stuckChange() };
      }),
    };
  }, [checkJump, colouredAfterStop, highlighter, list, meters, publishDrawn, state]);

  const extra = useMemo<Extra>(() => ({ look, highlighter }), [look, highlighter]);
  const footer = useMemo(() => <View style={{ height: bottomInset }} />, [bottomInset]);
  const sticky = useMemo(() => ({ useNativeDriver: !stickyOnJs }), [stickyOnJs]);

  return (
    <FlashList
      ref={setFlash}
      data={list.items}
      renderItem={renderItem}
      keyExtractor={keyOf}
      getItemType={typeOf}
      extraData={extra}
      stickyHeaderIndices={list.headerIndices}
      stickyHeaderConfig={sticky}
      onChangeStickyIndex={onSticky}
      drawDistance={drawDistance}
      ListFooterComponent={footer}
      onLoad={onLoad}
      onScroll={onScroll}
      onCommitLayoutEffect={publishDrawn}
    />
  );
});

const fixturePath = (list: DiffList, change: number): string => {
  const header = list.items[list.headerIndices[change] ?? -1];
  return header?.kind === "header" ? header.path : "";
};
