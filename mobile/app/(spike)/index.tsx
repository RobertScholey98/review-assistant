import { fetch } from "expo/fetch";
import { Link, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { report } from "../../spike/report";
import { authHeaders, getSettings, setSettings, useSettings } from "../../spike/settings";
import { Button, ms, Note, Section, Stat, useTheme } from "../../spike/ui";

type Check =
  | { readonly state: "idle" | "checking" }
  | { readonly state: "ok"; readonly roundTrip: number; readonly clock: number; readonly authorised: boolean; readonly seen: Seen | null }
  | { readonly state: "failed"; readonly why: string };

/** What the server saw of a request, which shows what a proxy such as Tailscale Serve did to it on the way. */
type Seen = { readonly host: string; readonly origin: string | null; readonly remote: string; readonly forwarded: Record<string, string> };

const screens = [
  { href: "/diff", title: "1. Large diff", about: "10,000 lines in FlashList, wrapped and coloured" },
  { href: "/events", title: "2. Event stream", about: "Server-sent events, and reconnecting after the background" },
  { href: "/key", title: "3. Signing key", about: "A key behind Face ID signs a request" },
] as const;

/** Where the test server is, a check that it answers, and the three screens. */
export default function SpikeHome() {
  const theme = useTheme();
  const settings = useSettings();
  const [check, setCheck] = useState<Check>({ state: "idle" });

  async function checkServer() {
    setCheck({ state: "checking" });
    // Read at the moment of the check, so a link that set the server a moment ago is the one that is checked.
    const settings = getSettings();
    try {
      const sent = Date.now();
      const health = await fetch(`${settings.baseUrl}/health`);
      const body = (await health.json()) as { time?: number };
      const received = Date.now();
      if (!health.ok || typeof body.time !== "number") throw new Error(`The server answered ${health.status}.`);
      // The token is checked on a route that needs it. /health answers anyone.
      const probe = await fetch(`${settings.baseUrl}/whoami`, { headers: authHeaders(settings) });
      const who = probe.ok ? ((await probe.json()) as Partial<Seen>) : null;
      const seen: Seen | null = who && typeof who.host === "string" ? { host: who.host, origin: who.origin ?? null, remote: who.remote ?? "", forwarded: who.forwarded ?? {} } : null;
      const result = { roundTrip: received - sent, clock: Math.round(body.time - (sent + received) / 2), authorised: probe.ok, seen };
      setCheck({ state: "ok", ...result });
      report("app", "server-check", result);
    } catch (error) {
      setCheck({ state: "failed", why: error instanceof Error ? error.message : String(error) });
    }
  }

  // Nothing can tap the Simulator, so revdoc:///?auto=check presses the button. A new `n` presses it again.
  const { auto, n } = useLocalSearchParams<{ auto?: string; n?: string }>();
  useEffect(() => {
    if (auto !== "check") return;
    // The layout stores the link's server and token in an effect that runs after this one, so wait a turn.
    const timer = setTimeout(() => void checkServer(), 0);
    return () => clearTimeout(timer);
    // The check reads the settings when it runs, so it is not repeated when they change.
  }, [auto, n]);

  const input = [styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.background }];
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Section title="Test server">
        <Text style={[styles.label, { color: theme.muted }]}>Address</Text>
        <TextInput
          accessibilityLabel="Test server address"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          defaultValue={settings.baseUrl}
          key={`url:${settings.baseUrl}`}
          onEndEditing={(event) => setSettings({ baseUrl: event.nativeEvent.text })}
          placeholder="https://machine.tailnet.ts.net:7443"
          placeholderTextColor={theme.muted}
          style={input}
        />
        <Text style={[styles.label, { color: theme.muted }]}>Token</Text>
        <TextInput
          accessibilityLabel="Test server token"
          autoCapitalize="none"
          autoCorrect={false}
          defaultValue={settings.token}
          key={`token:${settings.token}`}
          onEndEditing={(event) => setSettings({ token: event.nativeEvent.text })}
          placeholder="Printed by spike-server.mjs when it starts"
          placeholderTextColor={theme.muted}
          style={input}
        />
        <Button label={check.state === "checking" ? "Checking" : "Check the server"} disabled={check.state === "checking"} onPress={checkServer} />
        {check.state === "ok" ? (
          <>
            <Stat label="Answered in" value={ms(check.roundTrip)} tone="good" />
            <Stat label="Token" value={check.authorised ? "accepted" : "refused"} tone={check.authorised ? "good" : "bad"} />
            <Stat label="Server clock ahead of this device by" value={ms(check.clock)} />
            {check.seen ? (
              <>
                <Stat label="Host the server saw" value={check.seen.host} />
                <Stat label="Origin the server saw" value={check.seen.origin ?? "none"} tone={check.seen.origin === null ? "good" : "bad"} />
                <Stat label="Headers added on the way" value={Object.keys(check.seen.forwarded).join(", ") || "none"} />
              </>
            ) : null}
          </>
        ) : null}
        {check.state === "failed" ? <Note tone="bad">{check.why}</Note> : null}
      </Section>

      {screens.map((screen) => (
        <Link key={screen.href} href={screen.href} style={[styles.link, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <View>
            <Text style={[styles.linkTitle, { color: theme.text }]}>{screen.title}</Text>
            <Text style={[styles.linkAbout, { color: theme.muted }]}>{screen.about}</Text>
          </View>
        </Link>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  label: { fontSize: 13 },
  input: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 10, fontSize: 15 },
  link: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 14 },
  linkTitle: { fontSize: 17, fontWeight: "600" },
  linkAbout: { fontSize: 14, marginTop: 2 },
});
