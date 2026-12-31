import { FlashList } from "@shopify/flash-list";
import { fetch } from "expo/fetch";
import { useLocalSearchParams } from "expo-router";
import { memo, useEffect, useReducer, useState } from "react";
import { AppState, StyleSheet, Text, TextInput, View } from "react-native";
import { createEventClient, type EventRow, type StreamState } from "../../spike/events/client";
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
 */
export default function EventStream() {
  const theme = useTheme();
  const settings = useSettings();
  const params = useLocalSearchParams<{ auto?: string; n?: string; url?: string; server?: string; token?: string }>();
  const [client] = useState(() => createEventClient({ fetch, onReport: (name, data) => report("events", name, data) }));
  const [, redraw] = useReducer((count: number) => count + 1, 0);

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

  // Nothing can tap the Simulator, so a link has to be able to press Connect: revdoc:///events?auto=1. Opening the
  // same link again changes nothing, so `n` is there to be changed (auto=1&n=2) when Connect is wanted once more.
  const auto = params.auto === "1";
  const again = params.n;
  useEffect(() => {
    if (auto) client.connect(defaultUrl.trim(), defaultToken.trim());
  }, [auto, again, client, defaultUrl, defaultToken]);

  useEffect(() => () => client.disconnect(), [client]);

  const view = client.view();
  const { summary } = view;
  const busy = view.state === "connecting" || view.state === "open" || view.state === "waiting";
  const input = [styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.background }];
  const offset = view.clockOffset;

  const header = (
    <View style={styles.header}>
      <Section title="Stream">
        <TextInput
          accessibilityLabel="Stream address"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          value={url}
          onChangeText={setTypedUrl}
          placeholder="https://machine.tailnet.ts.net:7443/events"
          placeholderTextColor={theme.muted}
          style={input}
        />
        <TextInput
          accessibilityLabel="Bearer token"
          autoCapitalize="none"
          autoCorrect={false}
          value={token}
          onChangeText={setTypedToken}
          placeholder="Bearer token"
          placeholderTextColor={theme.muted}
          style={input}
        />
        <View style={styles.buttons}>
          <Button label={busy ? "Reconnect" : "Connect"} onPress={() => client.connect(url.trim(), token.trim())} />
          <Button label="Disconnect" quiet disabled={!busy} onPress={() => client.disconnect()} />
          <Button label="Clear" quiet onPress={() => client.clear()} />
        </View>
      </Section>

      <Section title="Summary">
        <Stat label="State" value={stateNames[view.state]} tone={view.state === "open" ? "good" : view.failed ? "bad" : undefined} />
        {view.detail ? <Note tone={view.failed ? "bad" : undefined}>{view.detail}</Note> : null}
        <Stat label="Response headers after" value={ms(view.headersMs)} />
        <Stat label="First bytes after" value={ms(view.firstByteMs)} />
        <Stat label="Events (live, replayed, in background)" value={`${summary.events} (${summary.live}, ${summary.replayed}, ${summary.inBackground})`} />
        <Stat label="Lag: median, 95th percentile, worst" value={`${whole(summary.lagMedian)}, ${whole(summary.lagP95)}, ${whole(summary.lagWorst)} ms`} />
        <Stat
          label="Events in a burst"
          value={`${summary.burstEvents} in ${summary.bursts} ${summary.bursts === 1 ? "burst" : "bursts"}`}
          tone={summary.burstEvents > 0 ? "bad" : summary.live > 1 ? "good" : undefined}
        />
        <Stat label="Longest gap between arrivals" value={ms(summary.longestGapMs)} />
        <Stat label="Missed" value={`${summary.missed}${summary.resets > 0 ? ` and ${summary.resets} ${summary.resets === 1 ? "reset" : "resets"}` : ""}`} tone={summary.missed > 0 || summary.resets > 0 ? "bad" : summary.events > 0 ? "good" : undefined} />
        <Stat label="Last event ID" value={view.lastEventId || "none"} />
        <Stat label="Server clock ahead by" value={ms(offset)} />
        <Note>
          Lag is the arrival time less the server's stamp, corrected for the difference between the two clocks. That difference is measured
          from the hello event, so the hello event's own delay is taken as zero. An event is in a burst when it followed the one before
          it in under half the time the server left between them, and at least 50 ms sooner. Lag, bursts and gaps cover live events of one
          connection. Replayed events and events that arrived while the app was in the background are left out.
        </Note>
      </Section>

      <Section title="What happened">
        {view.log.length === 0 ? <Note>Nothing yet.</Note> : null}
        {view.log.slice(0, 14).map((entry) => (
          <Text key={entry.key} selectable style={[styles.log, { color: entry.tone ? theme[entry.tone] : theme.text }]}>
            <Text style={[styles.logTime, { color: theme.muted }]}>{clock(entry.at, false)} </Text>
            {entry.text}
          </Text>
        ))}
        {view.log.length > 0 ? <Note>Times while the app was suspended are when the app noticed, not when it happened.</Note> : null}
      </Section>

      <View style={[styles.row, { borderColor: theme.border }]}>
        <Text style={[styles.seq, styles.heading, { color: theme.muted }]}>Seq</Text>
        <Text style={[styles.time, styles.heading, { color: theme.muted }]}>Server stamp</Text>
        <Text style={[styles.time, styles.heading, { color: theme.muted }]}>Arrived</Text>
        <Text style={[styles.lag, styles.heading, { color: theme.muted }]}>Lag ms</Text>
        <Text style={[styles.flag, styles.heading, { color: theme.muted }]}> </Text>
      </View>
    </View>
  );

  return (
    <FlashList
      data={view.rows}
      extraData={offset}
      keyExtractor={(row) => row.key}
      renderItem={({ item }) => <Row row={item} offset={offset} theme={theme} />}
      ListHeaderComponent={header}
      // New events go in at the top. Holding the scroll position would push them out of sight above the header.
      maintainVisibleContentPosition={{ disabled: true }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.page}
    />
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
  page: { padding: 12, paddingBottom: 32 },
  header: { gap: 12 },
  input: { minHeight: 40, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 10, fontSize: 14 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  log: { fontSize: 13, lineHeight: 18 },
  logTime: { fontFamily: MONO, fontSize: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24, borderBottomWidth: StyleSheet.hairlineWidth },
  heading: { fontFamily: undefined, fontSize: 11, fontWeight: "600" },
  seq: { ...cell, width: 44 },
  time: { ...cell, flex: 1 },
  lag: { ...cell, width: 48, textAlign: "right" },
  flag: { ...cell, width: 62, textAlign: "right" },
});
