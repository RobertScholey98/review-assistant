/**
 * Frame counting while the list scrolls, on both threads, and the scripted scroll.
 *
 * The UI thread's counter is a Reanimated frame callback. It decides by itself when a scroll starts and ends, from the
 * scroll offset Reanimated delivers on the UI thread, so its numbers do not depend on events reaching a busy
 * JavaScript thread. A scroll starts on the first frame the content moves and ends once it has been still for
 * IDLE_FRAMES frames, which covers a drag and the glide after it. The JavaScript thread's counter is a
 * requestAnimationFrame loop that does the same with the scroll events JavaScript receives.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { scrollTo, useAnimatedRef, useFrameCallback, useScrollOffset, useSharedValue, type AnimatedRef, type FrameInfo } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { summariseGaps, type FrameSummary } from "./frames.ts";

/** Frames without movement that end a scroll. Frames and not milliseconds, so a stalled thread cannot end its own scroll early. */
const IDLE_FRAMES = 12;
/** How long the scripted scroll waits at the end of the content before it calls itself finished. The content can still grow while rows are measured. */
const END_MS = 600;
/** Less blank space than this, in points, is not counted. */
const BLANK_POINTS = 4;

/**
 * The rows React has committed around the viewport, in content coordinates, as the JavaScript thread last knew them.
 * `max` is the furthest the list can scroll.
 */
export type Drawn = { readonly known: boolean; readonly top: number; readonly bottom: number; readonly max: number; readonly viewport: number };

/** What the UI thread measured over one scroll. */
export type UiScroll = {
  readonly scripted: boolean;
  readonly frames: FrameSummary;
  /** Points a second, measured over four frames. */
  readonly peakSpeed: number;
  /** Points scrolled, in both directions together. */
  readonly distance: number;
  /** False when the UI thread never saw the offset move, or never learnt which rows were drawn. Then the two blank numbers mean nothing. */
  readonly blankKnown: boolean;
  /** Time with more than BLANK_POINTS of the viewport outside the drawn rows. */
  readonly blankMs: number;
  readonly blankMaxPoints: number;
  readonly endOffset: number;
};

export type ScrollRecord = {
  readonly scripted: boolean;
  /** Null when the UI thread's counter reported nothing for this scroll. */
  readonly ui: UiScroll | null;
  /** Null when no scroll event reached JavaScript. Judged against the UI thread's frame interval when there is one. */
  readonly js: FrameSummary | null;
};

const NONE = 0;
/** The frame callback moves the list itself. */
const DRIVE = 1;
/** JavaScript moves the list and the frame callback only counts. */
const WATCH = 2;
type Command = { readonly id: number; readonly mode: number; readonly speed: number; readonly stop: boolean };

type UiState = {
  active: boolean;
  /** A scripted scroll is being recorded. It ends when the script does, not when the content stops moving. */
  held: boolean;
  mode: number;
  commandId: number;
  gaps: number[];
  /** `gaps.length` at the last frame the content moved. Frames after it are not part of the scroll. */
  movedGaps: number;
  idle: number;
  lastY: number;
  moves: number;
  distance: number;
  peak: number;
  sampleY: number[];
  sampleT: number[];
  blankMs: number;
  blankMax: number;
  drawnKnown: boolean;
  scriptY: number;
  endMs: number;
};

const initialUi: UiState = {
  active: false, held: false, mode: NONE, commandId: 0, gaps: [], movedGaps: 0, idle: 0, lastY: 0, moves: 0, distance: 0,
  peak: 0, sampleY: [], sampleT: [], blankMs: 0, blankMax: 0, drawnKnown: false, scriptY: 0, endMs: 0,
};

type JsSession = { gaps: number[]; eventGaps: number; idle: number; held: boolean };

export type ScrollMeters = {
  /** Give this the list's native scroll view. Reanimated reads the offset from it and scrolls it. */
  readonly scrollRef: AnimatedRef;
  /** Call for every scroll event JavaScript receives. */
  noteScroll(): void;
  setDrawn(drawn: Drawn): void;
  /**
   * Record one scripted scroll on both threads. With a speed, the UI thread also scrolls the list down at that many
   * points a second and finishes by itself at the end of the content. With null, JavaScript scrolls the list and calls
   * `stop` when it is done. `stop` also ends a driven scroll early.
   */
  script(speed: number | null): { readonly done: Promise<ScrollRecord>; stop(): void };
  /** While quiet, scrolls are not reported. The scripted test's jumps are timed another way. */
  setQuiet(quiet: boolean): void;
};

export function useScrollMeters(onRecord: (record: ScrollRecord) => void): ScrollMeters {
  const scrollRef = useAnimatedRef();
  const scrollY = useScrollOffset(scrollRef);
  const drawn = useSharedValue<Drawn>({ known: false, top: 0, bottom: 0, max: 0, viewport: 0 });
  const command = useSharedValue<Command>({ id: 0, mode: NONE, speed: 0, stop: false });
  // Only the frame callback touches this, on the UI thread, where `.value` is the object itself and can be changed in
  // place. JavaScript never reads it: results come back through `scheduleOnRN`.
  const ui = useSharedValue<UiState>(initialUi);

  const onRecordRef = useRef(onRecord);
  onRecordRef.current = onRecord;
  const local = useRef({
    quiet: false,
    commandId: 0,
    lastFrame: 0,
    session: null as JsSession | null,
    pendingUi: null as UiScroll | null,
    pendingJs: null as number[] | null,
    flushTimer: null as ReturnType<typeof setTimeout> | null,
    scripted: null as ((ui: UiScroll) => void) | null,
  }).current;

  /** Close the JavaScript thread's session and return its gaps, up to the frame after the last scroll event. */
  const endJs = useCallback((): number[] | null => {
    const session = local.session;
    local.session = null;
    return session ? session.gaps.slice(0, Math.min(session.eventGaps, session.gaps.length)) : null;
  }, [local]);

  const flush = useCallback(() => {
    if (local.flushTimer !== null) clearTimeout(local.flushTimer);
    local.flushTimer = null;
    const uiPart = local.pendingUi;
    const jsGaps = local.pendingJs;
    local.pendingUi = null;
    local.pendingJs = null;
    if (local.quiet || (uiPart === null && jsGaps === null)) return;
    const js = jsGaps !== null && jsGaps.length > 0 ? summariseGaps(jsGaps, uiPart?.frames.medianMs) : null;
    onRecordRef.current({ scripted: false, ui: uiPart, js });
  }, [local]);

  // The two threads end a scroll within a few frames of each other. Whichever reports first waits for the other, and
  // is reported alone if the other never comes, which is itself a finding.
  const offer = useCallback(() => {
    if (local.pendingUi !== null && local.pendingJs !== null) flush();
    else if (local.flushTimer === null) local.flushTimer = setTimeout(flush, 1500);
  }, [flush, local]);

  const onUiScroll = useCallback((result: UiScroll) => {
    if (result.scripted) {
      local.scripted?.(result);
      return;
    }
    local.pendingUi = result;
    offer();
  }, [local, offer]);

  useEffect(() => {
    let handle = 0;
    const tick = () => {
      const at = performance.now();
      const session = local.session;
      if (session !== null) {
        if (local.lastFrame > 0) session.gaps.push(at - local.lastFrame);
        session.idle += 1;
        if (!session.held && session.idle > IDLE_FRAMES) {
          local.pendingJs = endJs() ?? [];
          offer();
        }
      }
      local.lastFrame = at;
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(handle);
      if (local.flushTimer !== null) clearTimeout(local.flushTimer);
    };
  }, [endJs, local, offer]);

  const onFrame = useCallback((info: FrameInfo) => {
    "worklet";
    const s = ui.value;
    const y = scrollY.value;
    const dt = info.timeSincePreviousFrame;
    const order = command.value;
    const have = drawn.value;

    if (order.id !== s.commandId) {
      s.commandId = order.id;
      s.mode = order.stop ? NONE : order.mode;
      if (s.mode !== NONE) {
        s.active = true;
        s.held = true;
        s.gaps = [];
        s.movedGaps = 0;
        s.idle = 0;
        s.moves = 0;
        s.distance = 0;
        s.peak = 0;
        s.sampleY = [];
        s.sampleT = [];
        s.blankMs = 0;
        s.blankMax = 0;
        s.drawnKnown = false;
        s.scriptY = y;
        s.endMs = 0;
        s.lastY = y;
        return;
      }
    }

    const moved = Math.abs(y - s.lastY) > 0.01;
    if (!s.active) {
      if (moved) {
        s.active = true;
        s.held = false;
        s.gaps = [];
        s.movedGaps = 0;
        s.idle = 0;
        s.moves = 1;
        s.distance = Math.abs(y - s.lastY);
        s.peak = 0;
        s.sampleY = [s.lastY, y];
        s.sampleT = [info.timestamp - (dt ?? 0), info.timestamp];
        s.blankMs = 0;
        s.blankMax = 0;
        s.drawnKnown = false;
      }
      s.lastY = y;
      return;
    }
    if (dt === null) {
      s.lastY = y;
      return;
    }

    s.gaps.push(dt);
    let advanced = moved;
    if (moved) {
      s.moves += 1;
      s.distance += Math.abs(y - s.lastY);
    }

    if (s.mode === DRIVE) {
      const next = Math.min(s.scriptY + (order.speed * dt) / 1000, have.max);
      if (next > s.scriptY) {
        s.scriptY = next;
        s.endMs = 0;
        advanced = true;
        scrollTo(scrollRef, 0, next, false);
      } else {
        s.endMs += dt;
      }
    }

    if (advanced) {
      s.movedGaps = s.gaps.length;
      s.idle = 0;
    } else {
      s.idle += 1;
    }

    // Speed over the last four frames. One frame can hold two scroll events or none, so a single gap is too noisy.
    s.sampleY.push(y);
    s.sampleT.push(info.timestamp);
    if (s.sampleY.length > 5) {
      s.sampleY.shift();
      s.sampleT.shift();
    }
    const span = info.timestamp - (s.sampleT[0] ?? info.timestamp);
    if (span > 0) {
      const speed = (Math.abs(y - (s.sampleY[0] ?? y)) * 1000) / span;
      if (speed > s.peak) s.peak = speed;
    }

    // Blank space: how much of the viewport lies outside the rows React has committed. That range comes from the
    // JavaScript thread a moment before the rows it describes are on screen, so this can miss about a frame for each
    // batch of rows. It cannot count too much.
    if (have.known) {
      s.drawnKnown = true;
      const top = Math.max(y, 0);
      const bottom = Math.min(y, have.max) + have.viewport;
      const blank = Math.max(0, have.top - top) + Math.max(0, bottom - have.bottom);
      if (blank > BLANK_POINTS) {
        s.blankMs += dt;
        if (blank > s.blankMax) s.blankMax = blank;
      }
    }

    const scripted = s.held;
    const finished = scripted ? order.stop || (s.mode === DRIVE && s.endMs >= END_MS) : s.idle >= IDLE_FRAMES;
    if (finished) {
      const result: UiScroll = {
        scripted,
        frames: summariseGaps(s.gaps.slice(0, s.movedGaps)),
        peakSpeed: Math.round(s.peak),
        distance: Math.round(s.distance),
        blankKnown: s.drawnKnown && s.moves > 0,
        blankMs: Math.round(s.blankMs * 10) / 10,
        blankMaxPoints: Math.round(s.blankMax),
        endOffset: Math.round(y),
      };
      s.active = false;
      s.held = false;
      s.mode = NONE;
      scheduleOnRN(onUiScroll, result);
    }
    s.lastY = y;
  }, [command, drawn, onUiScroll, scrollRef, scrollY, ui]);
  useFrameCallback(onFrame);

  return useMemo<ScrollMeters>(() => ({
    scrollRef,
    noteScroll() {
      if (local.session === null) {
        if (local.quiet) return;
        local.session = { gaps: [], eventGaps: 0, idle: 0, held: false };
      }
      local.session.idle = 0;
      // The gap that ends at the next frame belongs to the scroll too: this event arrived during it.
      local.session.eventGaps = local.session.gaps.length + 1;
    },
    setDrawn(next) {
      drawn.value = next;
    },
    script(speed) {
      local.session = { gaps: [], eventGaps: 0, idle: 0, held: true };
      local.commandId += 1;
      const id = local.commandId;
      command.value = { id, mode: speed === null ? WATCH : DRIVE, speed: speed ?? 0, stop: false };
      const done = new Promise<ScrollRecord>((resolve) => {
        local.scripted = (uiPart) => {
          local.scripted = null;
          const gaps = endJs() ?? [];
          resolve({ scripted: true, ui: uiPart, js: gaps.length > 0 ? summariseGaps(gaps, uiPart.frames.medianMs) : null });
        };
      });
      return {
        done,
        // The same order with `stop` set. The frame callback sees it on its next frame and reports what it has.
        stop() {
          command.value = { id, mode: NONE, speed: 0, stop: true };
        },
      };
    },
    setQuiet(quiet) {
      local.quiet = quiet;
      if (quiet) {
        local.pendingUi = null;
        local.pendingJs = null;
        if (local.session !== null && !local.session.held) local.session = null;
      }
    },
  }), [command, drawn, endJs, local, scrollRef]);
}
