import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, useColorScheme, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { engineInfo, heapInfo, megabytes } from "../../spike/diff/device";
import { asEncoding, ENCODINGS, fetchDiff, type Encoding, type FetchTiming } from "../../spike/diff/fetch";
import type { FrameSummary } from "../../spike/diff/frames.ts";
import { createHighlighter, type Highlighter } from "../../spike/diff/highlighter.ts";
import { DiffListView, GUTTER_CHARACTER, GUTTER_PROBE, makeLook, type DiffListHandle, type Jump, type ScrollTest } from "../../spike/diff/list";
import type { ScrollRecord } from "../../spike/diff/meters.ts";
import { buildList, CHUNK_ROWS, type DiffFixture, type DiffList } from "../../spike/diff/rows.ts";
import { combinedDigest, runSelfTest, type ChangeResult, type Failure, type LanguageResult } from "../../spike/diff/selftest.ts";
import { report } from "../../spike/report";
import { Button, ms, Note, Section, Stat, useTheme, type Theme } from "../../spike/ui";

/**
 * Screen 1 of the spike: a unified diff of 10,000 lines in one FlashList, coloured by the desktop's highlighter.
 *
 * Link parameters, all optional:
 *   auto=1                    load, run the highlighter self-test, run the scroll test, and report "auto-done"
 *   run=<anything>            change it to run `auto` again on a screen that is already open
 *   colour=0|1                syntax colour off or on (on by default)
 *   encoding=identity|gzip|br ask the server for that encoding (by default the server chooses)
 *   speed=<points a second>   the scroll test's speed (4000 by default)
 *   cold=1                    the scroll test also jumps to each change before its long scroll
 *   driver=js                 the scroll test scrolls from JavaScript and not from the UI thread
 *   chunk=<rows>              the most rows tokenised in one go (200 by default)
 *   draw=<points>             FlashList's drawDistance (250 by default)
 */
type Params = Partial<Record<"auto" | "run" | "colour" | "encoding" | "speed" | "cold" | "driver" | "chunk" | "draw", string>>;

type Loaded = { readonly id: number; readonly fixture: DiffFixture; readonly list: DiffList; readonly highlighter: Highlighter };

/** Time to first row. Every time is in milliseconds from the moment the request was sent. */
type LoadTiming = FetchTiming & {
  readonly rowsMs: number;
  readonly drawnMs: number;
  /** FlashList's own count, from when it was mounted to its first rows. */
  readonly flashListMs: number;
  readonly rows: number;
  readonly chunks: number;
};

type EncodingResult = (FetchTiming & { readonly error: null }) | { readonly asked: Encoding; readonly error: string };

type SelfTestReport = {
  readonly engine: string;
  readonly dev: boolean;
  readonly hermes: Record<string, string | number | boolean>;
  readonly combined: string;
  readonly ms: number;
  readonly languages: LanguageResult[];
  readonly changes: ChangeResult[];
  readonly failures: Failure[];
};

const DEFAULT_SPEED = 4000;

const sleep = (time: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, time));
const round = (value: number): number => Math.round(value * 10) / 10;
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const positive = (value: string | undefined): number | undefined => {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};
const kilobytes = (bytes: number | null): string => (bytes === null ? "–" : `${(bytes / 1024).toFixed(1)} KB`);

const frameLine = (frames: FrameSummary | null | undefined): string =>
  frames ? `${frames.frames} frames, ${frames.dropped} dropped, longest ${ms(frames.longestMs)}, ${frames.fps} a second` : "no frames counted";

function blankLine(record: ScrollRecord | null): string {
  const ui = record?.ui;
  if (!ui) return "not measured";
  if (!ui.blankKnown) return "not measured: judge blank rows by eye";
  return ui.blankMs === 0 ? "none seen" : `${ms(ui.blankMs)}, at most ${ui.blankMaxPoints} points`;
}

const jumpLine = (jumps: readonly Jump[]): string =>
  jumps.map((jump) => `${jump.change}: ${jump.drawnMs === null ? "not seen" : ms(jump.drawnMs)}`).join(", ");

export default function DiffScreen() {
  const theme = useTheme();
  const dark = useColorScheme() === "dark";
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<Params>();
  const chunkRows = positive(params.chunk) ?? CHUNK_ROWS;

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState<"load" | "encodings" | "self-test" | "scroll-test" | null>("load");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [colour, setColour] = useState(params.colour !== "0");
  const [character, setCharacter] = useState(GUTTER_CHARACTER);
  const [loadTiming, setLoadTiming] = useState<LoadTiming | null>(null);
  const [encodings, setEncodings] = useState<EncodingResult[] | null>(null);
  const [scrolls, setScrolls] = useState<{ count: number; last: ScrollRecord | null }>({ count: 0, last: null });
  const [scrollTest, setScrollTest] = useState<ScrollTest | null>(null);
  const [selfTest, setSelfTest] = useState<SelfTestReport | null>(null);
  // Bumped when the highlighter has gone quiet, so the panel shows its latest numbers.
  const [, setRefresh] = useState(0);

  const engine = useMemo(engineInfo, []);
  const loadedRef = useRef<Loaded | null>(null);
  const colourRef = useRef(colour);
  const listHandle = useRef<DiffListHandle | null>(null);
  /** The load whose first rows have not been drawn yet. */
  const awaitingDraw = useRef<{ sentAt: number; timing: FetchTiming; rowsMs: number; list: DiffList; resolve: (drawn: boolean) => void } | null>(null);

  /** Every failure is shown on the screen and sent to the test server, so it can be read without the device. */
  const fail = useCallback((where: string, cause: unknown) => {
    const text = `${where}: ${message(cause)}`;
    setError(text);
    report("diff", "error", { where, message: message(cause), stack: cause instanceof Error ? cause.stack?.slice(0, 1500) : undefined });
  }, []);

  const changeColour = useCallback((on: boolean) => {
    colourRef.current = on;
    setColour(on);
    loadedRef.current?.highlighter.setEnabled(on);
    report("diff", "colour", { on });
  }, []);

  /** Download the diff, build its rows and show them. Resolves once the first rows are on the screen. */
  const load = useCallback(async (encoding: Encoding | undefined): Promise<boolean> => {
    setBusy("load");
    setError(null);
    try {
      const got = await fetchDiff(encoding);
      const list = buildList(got.fixture, chunkRows);
      const rowsMs = round(performance.now() - got.sentAt);
      const highlighter = createHighlighter(list.chunks, colourRef.current);
      highlighter.onSettled(() => setRefresh((value) => value + 1));
      const drawn = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 20000);
        awaitingDraw.current = {
          sentAt: got.sentAt,
          timing: got.timing,
          rowsMs,
          list,
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
        };
      });
      loadedRef.current?.highlighter.dispose();
      const next: Loaded = { id: (loadedRef.current?.id ?? 0) + 1, fixture: got.fixture, list, highlighter };
      loadedRef.current = next;
      setLoaded(next);
      const shown = await drawn;
      if (!shown) fail("load", new Error("The list did not draw its first rows within 20 seconds."));
      return shown;
    } catch (cause) {
      fail("load", cause);
      return false;
    } finally {
      setBusy(null);
    }
  }, [chunkRows, fail]);

  const onFirstDraw = useCallback((flashListMs: number) => {
    const waiting = awaitingDraw.current;
    if (!waiting) return;
    awaitingDraw.current = null;
    const timing: LoadTiming = {
      ...waiting.timing,
      rowsMs: waiting.rowsMs,
      drawnMs: round(performance.now() - waiting.sentAt),
      flashListMs: round(flashListMs),
      rows: waiting.list.rowCount,
      chunks: waiting.list.chunks.length,
    };
    setLoadTiming(timing);
    report("diff", "load", { ...timing, engine: engine.engine, dev: engine.dev, heap: heapInfo() });
    waiting.resolve(true);
  }, [engine]);

  const onScrollRecord = useCallback((record: ScrollRecord) => {
    // A touch that moved nothing is not a scroll worth a line in the log.
    if ((record.ui?.frames.frames ?? 0) < 2 && (record.js?.frames ?? 0) < 2) return;
    setScrolls((previous) => ({ count: previous.count + 1, last: record }));
    report("diff", "scroll", { ...record, colour: colourRef.current, highlight: loadedRef.current?.highlighter.stats() });
  }, []);

  /** Download the diff three times, once in each encoding, to see what compression buys on this network. */
  const compareEncodings = useCallback(async () => {
    setBusy("encodings");
    const results: EncodingResult[] = [];
    for (const encoding of ENCODINGS) {
      try {
        results.push({ ...(await fetchDiff(encoding)).timing, error: null });
      } catch (cause) {
        results.push({ asked: encoding, error: message(cause) });
      }
    }
    setEncodings(results);
    report("diff", "encodings", { results });
    setBusy(null);
  }, []);

  const runSelf = useCallback(async (): Promise<SelfTestReport | null> => {
    setBusy("self-test");
    // The test holds the JavaScript thread for its whole run. This lets the button show that it started.
    await sleep(50);
    try {
      const result = runSelfTest(loadedRef.current?.fixture ?? null);
      const summary: SelfTestReport = {
        engine: engine.engine,
        dev: engine.dev,
        hermes: engine.properties,
        combined: combinedDigest(result),
        ms: result.ms,
        languages: result.languages,
        changes: result.changes,
        failures: result.failures,
      };
      setSelfTest(summary);
      report("diff", "highlight-selftest", summary);
      return summary;
    } catch (cause) {
      fail("self-test", cause);
      return null;
    } finally {
      setBusy(null);
    }
  }, [engine, fail]);

  const speed = positive(params.speed) ?? DEFAULT_SPEED;
  const cold = params.cold === "1";
  const forceJs = params.driver === "js";
  const runScroll = useCallback(async (): Promise<ScrollTest | null> => {
    setBusy("scroll-test");
    try {
      const list = listHandle.current;
      if (!list) throw new Error("There is no list to scroll yet.");
      const result = await list.runScrollTest({ speed, cold, forceJs });
      setScrollTest(result);
      const highlighter = loadedRef.current?.highlighter;
      report("diff", "scroll-test", {
        ...result,
        engine: engine.engine,
        dev: engine.dev,
        heap: heapInfo(),
        highlighter: highlighter?.stats(),
        // Every chunk tokenised since the diff was loaded, as [rows, milliseconds], in the order they were done.
        chunkTimes: highlighter?.times.map((time) => [time.rows, time.ms]),
      });
      return result;
    } catch (cause) {
      fail("scroll-test", cause);
      return null;
    } finally {
      setBusy(null);
    }
  }, [cold, engine, fail, forceJs, speed]);

  // The screen always loads the diff when it opens. With `auto=1` it goes on through both tests by itself, because
  // nothing can tap the Simulator's screen.
  const { auto, encoding, run } = params;
  const steps = useRef({ load, runSelf, runScroll });
  steps.current = { load, runSelf, runScroll };
  useEffect(() => {
    let cancelled = false;
    // One turn of the event loop later, so the layout has applied a link's `server` and `token` first.
    const timer = setTimeout(async () => {
      const shown = await steps.current.load(asEncoding(encoding));
      if (cancelled || auto !== "1") return;
      const self = shown ? await steps.current.runSelf() : null;
      await sleep(500);
      const test = shown && !cancelled ? await steps.current.runScroll() : null;
      report("diff", "auto-done", {
        ok: shown && self !== null && self.failures.length === 0 && test !== null,
        loaded: shown,
        selfTest: self ? { combined: self.combined, failures: self.failures.length } : null,
        scrollTest: test ? { driver: test.driver, reachedEnd: test.reachedEnd, steadyMs: test.steadyMs } : null,
        highlighter: loadedRef.current?.highlighter.stats(),
        heap: heapInfo(),
        engine: engine.engine,
        dev: engine.dev,
      });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [auto, encoding, engine, run]);

  useEffect(() => {
    if (params.colour === "0" || params.colour === "1") changeColour(params.colour === "1");
  }, [changeColour, params.colour]);

  useEffect(() => () => loadedRef.current?.highlighter.dispose(), []);

  const gutterChars = loaded?.list.gutterChars ?? 0;
  const look = useMemo(() => makeLook(theme, dark, gutterChars, character), [theme, dark, gutterChars, character]);

  const status = busy === "load" ? "Loading the diff"
    : busy === "scroll-test" ? "The scroll test is running. Leave the list alone until it stops."
    : busy === "self-test" ? "The self-test is running."
    : loadTiming ? `${loadTiming.rows} rows in ${loaded?.fixture.changes.length ?? 0} changes, first drawn in ${ms(loadTiming.drawnMs)}`
    : "";
  const highlight = loaded?.highlighter.stats();
  // Read only while the panel shows it: each reading is a call into native code.
  const heap = open ? heapInfo() : null;
  const last = scrolls.last;
  const test = scrollTest;

  return (
    <View style={[styles.screen, { backgroundColor: theme.background, paddingBottom: insets.bottom }]}>
      <View style={[styles.bar, { backgroundColor: theme.card, borderColor: theme.border }]}>
        <Text style={[styles.switchLabel, { color: theme.text }]}>Colour</Text>
        <Switch accessibilityLabel="Syntax colour" value={colour} onValueChange={changeColour} />
        <View style={styles.spring} />
        <Chip theme={theme} label="Scroll test" disabled={busy !== null || loaded === null} onPress={() => void runScroll()} />
        <Chip theme={theme} label={open ? "Hide" : "Numbers"} onPress={() => setOpen((value) => !value)} />
      </View>
      {error ? (
        <Text selectable style={[styles.status, { color: theme.bad }]}>{error}</Text>
      ) : (
        <Text style={[styles.status, { color: theme.muted }]} numberOfLines={1}>{status}</Text>
      )}

      {open ? (
        <ScrollView style={styles.panel} contentContainerStyle={styles.panelContent}>
          <Section title="Time to first row">
            {loadTiming ? (
              <>
                <Stat label="Headers received" value={ms(loadTiming.headersMs)} />
                <Stat label="Body read" value={ms(loadTiming.bodyMs)} />
                <Stat label="JSON parsed" value={ms(loadTiming.parsedMs)} />
                <Stat label="Rows built" value={ms(loadTiming.rowsMs)} />
                <Stat label="First rows drawn" value={ms(loadTiming.drawnMs)} />
                <Stat label="Of which FlashList" value={ms(loadTiming.flashListMs)} />
                <Stat label={`On the wire (${loadTiming.sent ?? "unknown"})`} value={`${kilobytes(loadTiming.wireBytes)} of ${kilobytes(loadTiming.rawBytes)}`} />
              </>
            ) : <Note>Each time is counted from the moment the request was sent.</Note>}
            <Button quiet label={busy === "load" ? "Loading" : "Load again"} disabled={busy !== null} onPress={() => void load(asEncoding(encoding))} />
          </Section>

          <Section title="Compression">
            {encodings?.map((result) => result.error === null ? (
              <Stat key={result.asked} label={result.asked} value={`${ms(result.bodyMs)}, ${kilobytes(result.wireBytes)}`} />
            ) : (
              <Stat key={result.asked} label={result.asked} value={result.error} tone="bad" />
            ))}
            <Button quiet label={busy === "encodings" ? "Fetching" : "Fetch as identity, gzip and brotli"} disabled={busy !== null} onPress={() => void compareEncodings()} />
          </Section>

          <Section title={`Last scroll (${scrolls.count} so far)`}>
            {last ? (
              <>
                <Stat label="UI thread" value={frameLine(last.ui?.frames)} />
                <Stat label="JavaScript thread" value={frameLine(last.js)} />
                <Stat label="Display frame" value={ms(last.ui?.frames.intervalMs ?? last.js?.intervalMs)} />
                <Stat label="Peak speed" value={last.ui ? `${last.ui.peakSpeed} points a second` : "–"} />
                <Stat label="Blank space in view" value={blankLine(last)} tone={last.ui?.blankKnown && last.ui.blankMs > 0 ? "bad" : undefined} />
              </>
            ) : <Note>Scroll the diff. The numbers appear when it stops.</Note>}
            <Note>
              Blank space is counted on the UI thread, by comparing where the list has scrolled to with the rows React has
              committed. It can miss about one frame for each batch of rows.
            </Note>
          </Section>

          <Section title="Scroll test">
            {test ? (
              <>
                <Stat label="Scrolled by" value={test.driver === "ui-thread" ? "the UI thread" : "JavaScript"} tone={test.driver === "ui-thread" ? undefined : "bad"} />
                {test.driverNote ? <Note tone="bad">{test.driverNote}</Note> : null}
                <Stat label="Top to bottom" value={`${ms(test.steadyMs)} at ${test.speed} points a second`} tone={test.reachedEnd ? undefined : "bad"} />
                {test.reachedEnd ? null : <Note tone="bad">The scroll stopped before the end of the diff.</Note>}
                <Stat label="UI thread" value={frameLine(test.scroll.ui?.frames)} />
                <Stat label="JavaScript thread" value={frameLine(test.scroll.js)} />
                <Stat label="Blank space in view" value={blankLine(test.scroll)} tone={test.scroll.ui?.blankKnown && test.scroll.ui.blankMs > 0 ? "bad" : undefined} />
                <Stat label="Coloured on the way" value={`${test.highlight.chunks} chunks in ${ms(test.highlight.ms)}, ${test.highlight.skipped} skipped`} />
                {test.coldJumps.length > 0 ? <Stat label="Jumps before, by change" value={jumpLine(test.coldJumps)} /> : null}
                <Stat label="Jumps after, by change" value={jumpLine(test.jumps)} />
              </>
            ) : <Note>Scrolls from the top to the bottom at a steady speed, then jumps to the start of each change.</Note>}
            <Button quiet label={busy === "scroll-test" ? "Scrolling" : "Run the scroll test"} disabled={busy !== null || loaded === null} onPress={() => void runScroll()} />
          </Section>

          <Section title="Highlighter">
            {highlight ? (
              <>
                <Stat label="Chunks coloured" value={`${highlight.tokenised} of ${highlight.chunks}`} />
                <Stat label="Time in total" value={ms(highlight.totalMs)} />
                <Stat label="Slowest chunk" value={`${ms(highlight.worstMs)} for ${highlight.worstRows} rows`} />
                <Stat label="Longest slice" value={ms(highlight.worstSliceMs)} />
                <Stat label="Skipped as out of view" value={String(highlight.skipped)} />
              </>
            ) : null}
            {selfTest ? (
              <>
                <Stat label="Self-test digest" value={selfTest.combined} />
                <Stat label="Grammars and changes" value={`${selfTest.languages.length} and ${selfTest.changes.length} in ${ms(selfTest.ms)}`} />
                <Stat label="Failures" value={String(selfTest.failures.length)} tone={selfTest.failures.length > 0 ? "bad" : "good"} />
                {selfTest.failures.map((failure) => <Note key={failure.where} tone="bad">{failure.where}: {failure.message}</Note>)}
              </>
            ) : <Note>The self-test's digest must equal the one `node scripts/check-spike-syntax.mjs` prints.</Note>}
            <Button quiet label={busy === "self-test" ? "Running" : "Run the highlighter self-test"} disabled={busy !== null} onPress={() => void runSelf()} />
          </Section>

          <Section title="Engine and memory">
            <Stat label="JavaScript engine" value={engine.engine === "hermes" ? "Hermes" : "not Hermes"} tone={engine.engine === "hermes" ? "good" : "bad"} />
            <Stat label="Build" value={engine.dev ? "development (__DEV__)" : "release"} />
            {Object.entries(engine.properties).map(([key, value]) => <Stat key={key} label={key} value={String(value)} />)}
            <Stat label="JavaScript heap only" value={!heap || heap.source === "none" ? "cannot be read" : `${megabytes(heap.usedBytes)} used of ${megabytes(heap.totalBytes)}`} />
          </Section>
        </ScrollView>
      ) : null}

      <View style={styles.list}>
        {loaded ? (
          <DiffListView
            key={loaded.id}
            list={loaded.list}
            highlighter={loaded.highlighter}
            look={look}
            drawDistance={positive(params.draw)}
            onFirstDraw={onFirstDraw}
            onScrollRecord={onScrollRecord}
            onProblem={fail}
            handle={listHandle}
          />
        ) : null}
      </View>

      {/* Never seen. Its width tells the gutter how wide one character is on this device. */}
      <Text
        style={[GUTTER_PROBE.style, styles.probe]}
        onLayout={(event) => {
          const width = event.nativeEvent.layout.width / GUTTER_PROBE.text.length;
          if (width > 0 && Math.abs(width - character) > 0.01) setCharacter(width);
        }}
      >
        {GUTTER_PROBE.text}
      </Text>
    </View>
  );
}

function Chip({ theme, label, onPress, disabled }: { theme: Theme; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, { borderColor: theme.border, backgroundColor: theme.background }, (pressed || disabled) && { opacity: 0.5 }]}
    >
      <Text style={[styles.chipLabel, { color: theme.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  status: { fontSize: 11, paddingHorizontal: 10, paddingVertical: 2 },
  spring: { flex: 1 },
  switchLabel: { fontSize: 13 },
  chip: { minHeight: 32, paddingHorizontal: 12, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  chipLabel: { fontSize: 13, fontWeight: "600" },
  // The panel never takes more than half the screen, so some of the diff stays in view under it.
  panel: { maxHeight: "50%", flexGrow: 0 },
  panelContent: { padding: 10, gap: 10 },
  list: { flex: 1 },
  probe: { position: "absolute", opacity: 0, left: 0, top: 0 },
});
