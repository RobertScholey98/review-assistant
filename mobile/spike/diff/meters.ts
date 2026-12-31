/**
 * Frame counting while the list scrolls, on both threads, and the scripted scroll.
 *
 * The UI thread's counter is a Reanimated frame callback. It decides by itself when a scroll starts and ends, from the
 * scroll offset Reanimated delivers on the UI thread, so its numbers do not depend on events reaching a busy
 * JavaScript thread. A scroll starts on the first frame the content moves and ends once it has been still for
 * IDLE_FRAMES frames, which covers a drag and the glide after it.
 *
 * The JavaScript thread is measured by asking it: on every frame of a scroll the UI thread sends it one message, and
 * JavaScript notes when it got round to each. A gap between answers is time in which JavaScript could not respond to
 * anything. The message takes the same road as a touch or a scroll event: an immediate task in React Native's
 * scheduler.
 *
 * `requestAnimationFrame` is the wrong probe, and so is any timer. In React Native 0.88 on iOS all three kinds of
 * timer are fired by one display link that sits on the JavaScript thread's own run loop (RCTInstance.mm, "DisplayLink
 * is used to call timer callbacks"). The scheduler runs its tasks in a loop that does not go back to the run loop
 * while any task is waiting (RuntimeScheduler_Modern.cpp, `runEventLoop`). During a fast scroll there is always a
 * scroll event or a render waiting, so no timer fires at all, although JavaScript finishes a task every few tens of
 * milliseconds. In the Simulator a six-second scroll ran one to four animation frame callbacks, and the first full
 * pass showed one gap of 47 seconds. Those gaps are still reported, as `raf`, because they are how late a
 * `setTimeout` or an animation driven from JavaScript would be in the real app.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { scrollTo, useAnimatedRef, useDerivedValue, useFrameCallback, useScrollOffset, useSharedValue, type AnimatedRef, type FrameInfo } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { summariseAnswers, summariseGaps, type FrameSummary } from "./frames.ts";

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
  readonly ui: UiScroll;
  /** How JavaScript answered the UI thread's message of each frame, judged against the UI thread's frame interval. */
  readonly js: FrameSummary | null;
  /** The gaps between `requestAnimationFrame` callbacks over the same time. See the note at the top of this file. */
  readonly raf: FrameSummary | null;
};

const NONE = 0;
/** The frame callback moves the list itself. */
const DRIVE = 1;
/** JavaScript moves the list and the frame callback only counts. */
const WATCH = 2;
type Command = {
  readonly id: number;
  readonly mode: number;
  readonly speed: number;
  /** The offset at which a driven scroll is finished. Past the end of the content means "to the end". */
  readonly until: number;
  readonly stop: boolean;
};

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

type JsSession = {
  /** When JavaScript answered each of the UI thread's messages. The first entry is when the session began. */
  answers: number[];
  /** `answers.length` at the last message sent from a frame on which the content moved. */
  movedAnswers: number;
  rafGaps: number[];
  lastRaf: number;
};

const newSession = (): JsSession => ({ answers: [performance.now()], movedAnswers: 1, rafGaps: [], lastRaf: 0 });

export type ScrollMeters = {
  /** Give this the list's native scroll view. Reanimated reads the offset from it and scrolls it. */
  readonly scrollRef: AnimatedRef;
  setDrawn(drawn: Drawn): void;
  /**
   * Record one scripted scroll on both threads. With a speed, the UI thread also scrolls the list down at that many
   * points a second and finishes by itself at `until` or at the end of the content. With null, JavaScript scrolls the
   * list and calls `stop` when it is done. `stop` also ends a driven scroll early. `done` gives null when the list
   * was unmounted before the scroll finished.
   */
  script(speed: number | null, until?: number): { readonly done: Promise<ScrollRecord | null>; stop(): void };
  /** While quiet, scrolls are not reported. The scripted test's jumps are timed another way. */
  setQuiet(quiet: boolean): void;
};

/**
 * The JavaScript side of the meters: what the UI thread's messages are answered with, and the state they keep.
 *
 * It is made out here and not inside the hook for a reason found in a heap snapshot. The UI thread keeps the three
 * functions it sends messages to until its own engine next collects garbage, and that engine allocates so little that
 * it rarely does. A function keeps the scope it was made in, and in a debug build Hermes keeps every local of that
 * scope, used or not. Made inside the hook, the three functions kept the caller's callback, the list component behind
 * it and the whole diff: each load of the diff added 6.7 MB that was never freed. Made here they can reach nothing but
 * this object, and `onRecord` is taken out of it when the list goes.
 */
type Receiver = {
  quiet: boolean;
  commandId: number;
  session: JsSession | null;
  scripted: ((record: ScrollRecord | null) => void) | null;
  onRecord: ((record: ScrollRecord) => void) | null;
  /** The UI thread's message for a frame on which the content moved. */
  readonly onMovedFrame: () => void;
  /** The same for a frame on which it stood still. It is answered too, so a pause in the scroll is not read as JavaScript being busy. */
  readonly onStillFrame: () => void;
  readonly onUiScroll: (result: UiScroll) => void;
};

function makeReceiver(): Receiver {
  const local: Receiver = {
    quiet: false,
    commandId: 0,
    session: null,
    scripted: null,
    onRecord: null,
    onMovedFrame() {
      if (local.session === null) {
        if (local.quiet) return;
        local.session = newSession();
        return;
      }
      local.session.answers.push(performance.now());
      local.session.movedAnswers = local.session.answers.length;
    },
    onStillFrame() {
      local.session?.answers.push(performance.now());
    },
    onUiScroll(result) {
      // A scroll the user made can end just as a scripted one starts. Its late result must not take the script's session.
      if (!result.scripted && local.scripted !== null) return;
      const session = local.session;
      local.session = null;
      const interval = result.frames.medianMs;
      const record: ScrollRecord = {
        scripted: result.scripted,
        ui: result,
        js: session ? summariseAnswers(session.answers.slice(0, session.movedAnswers), interval) : null,
        raf: session && session.rafGaps.length > 0 ? summariseGaps(session.rafGaps, interval) : null,
      };
      if (result.scripted) local.scripted?.(record);
      else if (!local.quiet) local.onRecord?.(record);
    },
  };
  return local;
}

export function useScrollMeters(onRecord: (record: ScrollRecord) => void): ScrollMeters {
  // Reanimated 4.7.1 runs its mappers after every event a worklet handles (`registerEventHandler` in its core.ts).
  // While the app has never made a mapper there is nothing to run, and the handler asks for an animation frame on
  // every frame until there is. This spike makes none, so each scroll event left one such request repeating for good:
  // after one six-second scroll the UI thread ran about 1,080 of them a frame, and after a few scroll tests it was
  // busy all the time and dropped a quarter of its frames. A derived value is a mapper. This one is of no use in
  // itself. It gives the handlers something to run, and they stop asking.
  useDerivedValue(() => 0, []);
  const scrollRef = useAnimatedRef();
  const scrollY = useScrollOffset(scrollRef);
  const drawn = useSharedValue<Drawn>({ known: false, top: 0, bottom: 0, max: 0, viewport: 0 });
  const command = useSharedValue<Command>({ id: 0, mode: NONE, speed: 0, until: 0, stop: false });
  // Only the frame callback touches this, on the UI thread, where `.value` is the object itself and can be changed in
  // place. JavaScript never reads it: results come back through `scheduleOnRN`.
  const ui = useSharedValue<UiState>(initialUi);

  const [local] = useState(makeReceiver);
  const { onMovedFrame, onStillFrame, onUiScroll } = local;
  // Set in an effect and taken away when the list goes, so a list that has been replaced is not kept by its meters.
  useEffect(() => {
    local.onRecord = onRecord;
    return () => {
      local.onRecord = null;
    };
  }, [local, onRecord]);
  useEffect(() => () => {
    local.session = null;
    local.scripted?.(null);
    local.scripted = null;
  }, [local]);

  useEffect(() => {
    let handle = 0;
    const tick = () => {
      const at = performance.now();
      const session = local.session;
      if (session !== null) {
        if (session.lastRaf > 0) session.rafGaps.push(at - session.lastRaf);
        session.lastRaf = at;
      }
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [local]);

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
        scheduleOnRN(onMovedFrame);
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

    let arrived = false;
    if (s.mode === DRIVE) {
      const end = Math.min(have.max, order.until);
      const next = Math.min(s.scriptY + (order.speed * dt) / 1000, end);
      if (next > s.scriptY) {
        s.scriptY = next;
        s.endMs = 0;
        advanced = true;
        scrollTo(scrollRef, 0, next, false);
      } else {
        s.endMs += dt;
      }
      // An offset short of the end of the content is reached for good. The end of the content can still move.
      arrived = s.scriptY >= order.until;
    }

    if (advanced) {
      s.movedGaps = s.gaps.length;
      s.idle = 0;
    } else {
      s.idle += 1;
    }
    scheduleOnRN(advanced ? onMovedFrame : onStillFrame);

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
    const finished = scripted ? order.stop || arrived || (s.mode === DRIVE && s.endMs >= END_MS) : s.idle >= IDLE_FRAMES;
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
  }, [command, drawn, onMovedFrame, onStillFrame, onUiScroll, scrollRef, scrollY, ui]);
  useFrameCallback(onFrame);

  return useMemo<ScrollMeters>(() => ({
    scrollRef,
    setDrawn(next) {
      drawn.value = next;
    },
    script(speed, until = Number.MAX_SAFE_INTEGER) {
      local.session = newSession();
      local.commandId += 1;
      const id = local.commandId;
      command.value = { id, mode: speed === null ? WATCH : DRIVE, speed: speed ?? 0, until, stop: false };
      const done = new Promise<ScrollRecord | null>((resolve) => {
        local.scripted = (record) => {
          local.scripted = null;
          resolve(record);
        };
      });
      return {
        done,
        // The same order with `stop` set. The frame callback sees it on its next frame and reports what it has.
        stop() {
          command.value = { id, mode: NONE, speed: 0, until: 0, stop: true };
        },
      };
    },
    setQuiet(quiet) {
      local.quiet = quiet;
      if (quiet) local.session = null;
    },
  }), [command, drawn, local, scrollRef]);
}
