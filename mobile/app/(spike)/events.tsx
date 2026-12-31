import { FlashList } from "@shopify/flash-list";
import { fetch } from "expo/fetch";
import { useLocalSearchParams } from "expo-router";
import { memo, useEffect, useReducer, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { createEventClient, type EventRow, type LogEntry, type StreamState } from "../../spike/events/client";
import { report } from "../../spike/report";
import { useSettings } from "../../spike/settings";
import { Button, MONO, ms, Note, Section, Stat, useTheme, type Theme } from "../../spike/ui";

const stateNames: Record<StreamState, string> = {
  idle: "idle",
  connecting: "connecting",
  open: "open",
  waiting: "waiting to retry",
  closed: "closed",
};

/** How many of the latest log lines stay in view above the events. The rest are behind the toggle. */
const LOG_IN_VIEW = 4;

const two = (value: number): string => String(value).padStart(2, "0");

/** A time of day to the millisecond, in this device's time zone. */
function clock(at: number, withMs = true): string {
  const date = new Date(at);
  const time = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  return withMs ? `${time}.${String(date.getMilliseconds()).padStart(3, "0")}` : time;
}

const whole = (value: number | null): string => (value === null ? "–" : `${Math.round(value)}`);

/**
 * Screen 2 of the spike: does a server-sent event stream read with `expo/fetch` arrive unbuffered through Tailscale
 * Serve, and does the app catch up with `Last-Event-ID` after it was in the background? The reading, reconnecting and
 * checking are in spike/events/client.ts. This file shows what that module found.
 *
 * Nothing can scroll the Simulator, so everything a run needs is on the first screen: the fields, the figures and the
 * latest log lines stay fixed at the top, and the events fill what is left.
 */
export default function EventStream() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const settings = useSettings();
  const params = useLocalSearchParams<{ auto?: string; n?: string; url?: string; server?: string; token?: string }>();
  const [client] = useState(() => createEventClient({ fetch, onReport: (name, data) => report("events", name, data) }));
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [explained, setExplained] = useState(false);

  // The layout stores `server` and `token` from the link in the settings, but its effect runs after this screen's.
  // Reading them here too lets one link set the server and connect.
  const base = params.server === undefined ? settings.baseUrl : params.server.trim().replace(/\/+$/, "");
  const defaultUrl = params.url ?? `${base}/events`;
  const defaultToken = params.token ?? settings.token;
  const [typedUrl, setTypedUrl] = useState<string | null>(null);
  const [typedToken, setTypedToken] = useState<string | null>(null);
  const url = typedUrl ?? defaultUrl;
  const token = typedToken ?? defaultToken;

  useEffect(() => {
    // A replay delivers hundreds of events in one turn. One redraw for all of them is enough.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = client.subscribe(() => {
      timer ??= setTimeout(() => {
        timer = null;
        redraw();
      }, 50);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [client]);

  useEffect(() => {
    // iOS reports `inactive` for system prompts and the app switcher, where the app keeps running. Only `background`
    // counts as having left.
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background") client.background();
      else if (next === "active") client.foreground();
    });
    return () => subscription.remove();
  }, [client]);

  // Nothing can tap the Simulator, so links press the buttons: revdoc:///events?auto=1 is Connect, and
  // revdoc:///events?auto=disconnect is Disconnect. Opening the same link again changes nothing, so `n` is there to be
  // changed (auto=1&n=2) when a button is wanted once more.
  const auto = params.auto;
  const again = params.n;
  useEffect(() => {
    if (auto === "1") client.connect(defaultUrl.trim(), defaultToken.trim());
    else if (auto === "disconnect") client.disconnect();
  }, [auto, again, client, defaultUrl, defaultToken]);

  useEffect(() => () => client.disconnect(), [client]);

  const view = client.view();
  const { summary } = view;
  const busy = view.state === "connecting" || view.state === "open" || view.state === "waiting";
  const input = [styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }];
  const card = [styles.card, { backgroundColor: theme.card, borderColor: theme.border }];
  const offset = view.clockOffset;
  const anyBad = summary.missed > 0 || summary.resets > 0;

  return (
    <View style={[styles.screen, { backgroundColor: theme.background, paddingBottom: insets.bottom }]}>
      <View style={styles.top}>
        <View style={styles.fields}>
          <TextInput
            accessibilityLabel="Stream address"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            value={url}
            onChangeText={setTypedUrl}
            placeholder="https://machine.tailnet.ts.net:7443/events"
            placeholderTextColor={theme.muted}
            style={[input, styles.address]}
          />
          <TextInput
            accessibilityLabel="Bearer token"
            autoCapitalize="none"
            autoCorrect={false}
            value={token}
            onChangeText={setTypedToken}
            placeholder="Token"
            placeholderTextColor={theme.muted}
            style={[input, styles.token]}
          />
        </View>
        <View style={styles.buttons}>
          <Button label={busy ? "Reconnect" : "Connect"} onPress={() => client.connect(url.trim(), token.trim())} />
          <Button label="Disconnect" quiet disabled={!busy} onPress={() => client.disconnect()} />
          <Button label="Clear" quiet onPress={() => client.clear()} />
        </View>

        <View style={card}>
          <View style={styles.pair}>
            <Figure label="State" value={stateNames[view.state]} tone={view.state === "open" ? "good" : view.failed ? "bad" : undefined} theme={theme} />
            <Figure label="Missed" value={`${summary.missed}${summary.resets > 0 ? `, ${summary.resets} ${summary.resets === 1 ? "reset" : "resets"}` : ""}`} tone={anyBad ? "bad" : summary.events > 0 ? "good" : undefined} theme={theme} />
          </View>
          {view.detail ? (
            <Text numberOfLines={2} style={[styles.figure, { color: view.failed ? theme.bad : theme.muted }]}>
              {view.detail}
            </Text>
          ) : null}
          <View style={styles.pair}>
            <Figure label="Headers after" value={ms(view.headersMs)} theme={theme} />
            <Figure label="First bytes after" value={ms(view.firstByteMs)} theme={theme} />
          </View>
          {/* A figure takes a share of a row's width. Alone in the card's column that share would be of the height, and it would have none. */}
          <View style={styles.pair}>
            <Figure label="Events" value={`${summary.events}: ${summary.live} live, ${summary.replayed} replayed, ${summary.inBackground} in background`} theme={theme} />
          </View>
          <View style={styles.pair}>
            <Figure label="Lag" value={`median ${whole(summary.lagMedian)}, 95th ${whole(summary.lagP95)}, worst ${whole(summary.lagWorst)} ms`} theme={theme} />
          </View>
          <View style={styles.pair}>
            <Figure
              label="In a burst"
              value={`${summary.burstEvents} in ${summary.bursts} ${summary.bursts === 1 ? "burst" : "bursts"}`}
              tone={summary.burstEvents > 0 ? "bad" : summary.live > 1 ? "good" : undefined}
              theme={theme}
            />
            <Figure label="Longest gap" value={ms(summary.longestGapMs)} theme={theme} />
          </View>
          <View style={styles.pair}>
            <Figure label="Last event ID" value={view.lastEventId || "none"} theme={theme} />
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: explained }} hitSlop={8} onPress={() => setExplained((open) => !open)}>
              <Text style={[styles.figure, styles.toggle, { color: theme.accent }]}>{explained ? "Hide the notes" : "What these numbers mean"}</Text>
            </Pressable>
          </View>
        </View>

        <View style={[card, styles.log]}>
          {view.log.length === 0 ? <Text style={[styles.figure, { color: theme.muted }]}>Nothing has happened yet.</Text> : null}
          {view.log.slice(0, LOG_IN_VIEW).map((entry, index) => (
            // The newest line is shown whole. An older one that is cut short can be read in full behind the toggle.
            <LogLine key={entry.key} entry={entry} lines={index === 0 ? undefined : 2} theme={theme} />
          ))}
        </View>

        <View style={styles.row}>
          <Text style={[styles.seq, styles.heading, { color: theme.muted }]}>Seq</Text>
          <Text style={[styles.time, styles.heading, { color: theme.muted }]}>Server stamp</Text>
          <Text style={[styles.time, styles.heading, { color: theme.muted }]}>Arrived</Text>
          <Text style={[styles.lag, styles.heading, { color: theme.muted }]}>Lag ms</Text>
          <Text style={[styles.flag, styles.heading, { color: theme.muted }]}> </Text>
        </View>
      </View>

      <FlashList
        style={styles.list}
        data={view.rows}
        extraData={offset}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) => <Row row={item} offset={offset} theme={theme} />}
        ListHeaderComponent={
          explained ? (
            <Section title="What these numbers mean" style={styles.notes}>
              <Note>
                Lag is the arrival time less the server's stamp, corrected for the difference between the two clocks. Nothing here can
                measure that difference, so the fastest event so far is taken as zero delay: the hello event or a live one, whichever took
                least. A lag is how much slower an event was than that one, and the lags already shown change when a faster event arrives.
              </Note>
              <Note>
                An event is in a burst when it followed the one before it in under half the time the server left between them, and at least
                50 ms sooner. Lag, bursts and the longest gap cover live events of one connection. Replayed events, and events that arrived
                while the app was in the background, are left out.
              </Note>
              <Note>Times in the log from while the app was suspended are when the app noticed, not when it happened.</Note>
              <Stat label="Server stamp less arrival time, fastest event" value={ms(offset)} />
              {view.log.map((entry) => (
                <LogLine key={entry.key} entry={entry} theme={theme} />
              ))}
            </Section>
          ) : null
        }
        // New events go in at the top. Holding the scroll position would push them out of sight.
        maintainVisibleContentPosition={{ disabled: true }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.rows}
      />
    </View>
  );
}

/** One figure of the summary, small enough for two to share a line. */
function Figure({ label, value, tone, theme }: { label: string; value: string; tone?: "good" | "bad"; theme: Theme }) {
  return (
    <Text selectable style={[styles.figure, styles.cell, { color: theme.muted }]}>
      {label} <Text style={[styles.value, { color: tone ? theme[tone] : theme.text }]}>{value}</Text>
    </Text>
  );
}

function LogLine({ entry, lines, theme }: { entry: LogEntry; lines?: number; theme: Theme }) {
  return (
    <Text selectable numberOfLines={lines} style={[styles.figure, { color: entry.tone ? theme[entry.tone] : theme.text }]}>
      <Text style={[styles.logTime, { color: theme.muted }]}>{clock(entry.at, false)} </Text>
      {entry.text}
    </Text>
  );
}

const Row = memo(function Row({ row, offset, theme }: { row: EventRow; offset: number | null; theme: Theme }) {
  const flag = row.gap > 0 ? `gap ${row.gap}` : row.burst ? "burst" : row.kind === "live" ? "" : row.kind === "replayed" ? "replayed" : "in backgr.";
  const bad = row.gap > 0 || row.burst;
  const color = bad ? theme.bad : row.kind === "live" ? theme.text : theme.muted;
  // Only a live event's lag says anything about the path. A replayed event is as late as the app was away.
  const lag = row.kind === "live" && offset !== null ? String(Math.round(row.arrivedAt + offset - row.sentAt)) : "–";
  return (
    <View style={[styles.row, { borderColor: theme.border }]}>
      <Text style={[styles.seq, { color }]}>{row.seq}</Text>
      <Text style={[styles.time, { color }]}>{clock(row.sentAt)}</Text>
      <Text style={[styles.time, { color }]}>{clock(row.arrivedAt)}</Text>
      <Text style={[styles.lag, { color }]}>{lag}</Text>
      <Text style={[styles.flag, { color }]}>{flag}</Text>
    </View>
  );
});

const cell = { fontFamily: MONO, fontSize: 11, fontVariant: ["tabular-nums"] } as const;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: { paddingHorizontal: 12, paddingTop: 8, gap: 6 },
  fields: { flexDirection: "row", gap: 6 },
  input: { height: 34, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 0, fontSize: 13 },
  address: { flex: 2 },
  token: { flex: 1 },
  buttons: { flexDirection: "row", gap: 6 },
  card: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10, paddingVertical: 6, gap: 2 },
  pair: { flexDirection: "row", gap: 10 },
  cell: { flex: 1 },
  figure: { fontSize: 12, lineHeight: 16 },
  value: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  toggle: { fontWeight: "600" },
  // Room for nine lines of text: a newest entry of four lines, say, and three older ones. What does not fit is cut
  // off at the bottom, so the events always keep the rest of the screen.
  log: { maxHeight: 12 + 9 * 16 + 6, overflow: "hidden" },
  logTime: { fontFamily: MONO, fontSize: 11 },
  list: { flex: 1 },
  rows: { paddingHorizontal: 12, paddingBottom: 12 },
  notes: { marginVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 22, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "transparent" },
  heading: { fontFamily: undefined, fontSize: 11, fontWeight: "600" },
  seq: { ...cell, width: 44 },
  time: { ...cell, flex: 1 },
  lag: { ...cell, width: 48, textAlign: "right" },
  flag: { ...cell, width: 62, textAlign: "right" },
});
