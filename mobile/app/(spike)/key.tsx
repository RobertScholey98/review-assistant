import { fetch } from "expo/fetch";
import * as Crypto from "expo-crypto";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, ScrollView, StyleSheet, Text } from "react-native";
import { adoptNewKey, applyDebug, getKey, lockNow, removeKey, useKey, withSecret } from "../../spike/key/gate";
import { parseAskFirst, parseDropAfter, type Phase } from "../../spike/key/lock";
import { keyIdOf, pathOf, publicKeyOf, scalarBlinding, signRequest, spread, toHex, type SignedHeaders } from "../../spike/key/signing";
import { canUseBiometrics, useDebug } from "../../spike/key/store";
import { report } from "../../spike/report";
import { authHeaders, getSettings } from "../../spike/settings";
import { Button, MONO, ms, Note, Section, Stat, useTheme } from "../../spike/ui";

type Generated = {
  readonly keygenMs: number;
  readonly laterKeygenMs: number;
  readonly storeMs: number;
  readonly firstUseOfCurve: boolean;
  readonly keyId: string;
  readonly publicKey: string;
  /** Whether the server gave the key the same ID. Null until the server has answered. */
  readonly sameId: boolean | null;
};
type Answer = { readonly status: number; readonly code: string | null; readonly skewMs: number | null; readonly roundTripMs: number };
type Prepared = { readonly url: string; readonly body: string; readonly headers: SignedHeaders; readonly signMs: number };
type Sent = { readonly signMs: number; readonly answer: Answer; readonly registeredAgain: boolean };
type Check = { readonly met: boolean; readonly answer: Answer; readonly registeredAgain: boolean };
type Timing = { readonly firstMs: number; readonly medianMs: number; readonly minMs: number; readonly maxMs: number; readonly count: number };

const SIGNATURES = 20;
const BODY = JSON.stringify({ action: "approve", item: "spike", note: "signed on the device" });

// The first public key or signature of a run also builds noble's tables for the curve, so it is measured apart.
let curveUsed = false;
// The link's `auto` action that has been carried out. It lives outside the component so that drawing the screen
// again does not repeat it. A link repeats an action by carrying a new `n`.
let handledAuto: string | null = null;

const pause = (time: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, time));
const explain = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function requireMarker() {
  const { marker } = getKey();
  if (marker === null) throw new Error("There is no key. Generate one first.");
  return marker;
}

/** Give the server the public key, which stands in for pairing. The result says whether the server gave the key the same ID. */
async function register(publicKey: string, keyId: string): Promise<boolean> {
  const settings = getSettings();
  const response = await fetch(`${settings.baseUrl}/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(settings) },
    body: JSON.stringify({ publicKey }),
  });
  const answer = (await response.json().catch(() => ({}))) as { keyId?: string; code?: string };
  const sameId = answer.keyId === keyId;
  report("key", "registered", { status: response.status, code: answer.code ?? null, sameId });
  if (!response.ok) throw new Error(`The server refused the public key: ${response.status} ${answer.code ?? ""}`.trim());
  return sameId;
}

async function generate(): Promise<Generated> {
  // getRandomValues always asks the system's generator. expo-crypto's getRandomBytes can fall back to Math.random
  // in a development build, which must never make a key.
  const privateKey = Crypto.getRandomValues(new Uint8Array(32));
  const spare = Crypto.getRandomValues(new Uint8Array(32));
  try {
    const firstUseOfCurve = !curveUsed;
    let started = performance.now();
    const publicKey = publicKeyOf(privateKey);
    const keygenMs = performance.now() - started;
    curveUsed = true;
    // A second key, thrown away, shows the cost once the tables exist.
    started = performance.now();
    publicKeyOf(spare);
    const laterKeygenMs = performance.now() - started;

    const keyId = keyIdOf(publicKey);
    const { storeMs } = await adoptNewKey(privateKey, publicKey, keyId);
    report("key", "generated", { keygenMs, laterKeygenMs, storeMs, firstUseOfCurve, scalarBlinding: scalarBlinding(), keyId });
    return { keygenMs, laterKeygenMs, storeMs, firstUseOfCurve, keyId, publicKey: toHex(publicKey), sameId: null };
  } finally {
    privateKey.fill(0);
    spare.fill(0);
  }
}

/** Sign a new request with the key in memory. The operation ID and the time are new each time. */
function prepare(body: string): Prepared {
  const marker = requireMarker();
  const url = `${getSettings().baseUrl}/signed/act`;
  const operation = Crypto.randomUUID();
  const time = String(Date.now());
  const started = performance.now();
  const headers = withSecret((privateKey) => signRequest(privateKey, { keyId: marker.keyId, method: "POST", path: pathOf(url), body, operation, time }));
  const signMs = performance.now() - started;
  curveUsed = true;
  return { url, body, headers, signMs };
}

async function post(request: Prepared, body: string): Promise<Answer> {
  const started = performance.now();
  const response = await fetch(request.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(), ...request.headers },
    body,
  });
  const answer = (await response.json().catch(() => ({}))) as { ok?: boolean; code?: string; skewMs?: number };
  return {
    status: response.status,
    code: typeof answer.code === "string" ? answer.code : answer.ok === true ? "ok" : null,
    skewMs: typeof answer.skewMs === "number" ? answer.skewMs : null,
    roundTripMs: performance.now() - started,
  };
}

/**
 * Send a signed request. The test server keeps public keys in memory, so a restart forgets them. When it says so,
 * the key is registered again and the request goes once more.
 */
async function send(request: Prepared, body: string = request.body): Promise<{ readonly answer: Answer; readonly registeredAgain: boolean }> {
  const answer = await post(request, body);
  if (answer.code !== "unknown_key") return { answer, registeredAgain: false };
  const marker = requireMarker();
  await register(marker.publicKey, marker.keyId);
  return { answer: await post(request, body), registeredAgain: true };
}

async function timeSignatures(): Promise<Timing> {
  const marker = requireMarker();
  const times: number[] = [];
  for (let index = 0; index < SIGNATURES; index += 1) {
    const operation = Crypto.randomUUID();
    const time = String(Date.now());
    const started = performance.now();
    withSecret((privateKey) => signRequest(privateKey, { keyId: marker.keyId, method: "POST", path: "/signed/act", body: BODY, operation, time }));
    times.push(performance.now() - started);
    // Signing holds the JavaScript thread. The pause lets the screen draw between signatures.
    await pause(0);
  }
  curveUsed = true;
  return { firstMs: times[0] ?? NaN, ...spread(times.slice(1)), count: times.length };
}

const PHASES: Record<Phase, string> = {
  none: "no key",
  locked: "locked",
  unlocking: "unlocking",
  unlocked: "unlocked, key in memory",
  failed: "the read failed",
};

const clock = (at: number): string => new Date(at).toLocaleTimeString();
const said = (answer: Answer): string => `${answer.status} ${answer.code ?? "no code"}`;

/** Screen 3: a signing key behind Face ID, and a request the server accepts only when the key signed it. */
export default function KeyScreen() {
  const theme = useTheme();
  const key = useKey();
  const debug = useDebug();
  const params = useLocalSearchParams<{ auto?: string; n?: string; dropAfter?: string; askFirst?: string }>();

  const [busy, setBusy] = useState<string | null>(null);
  const busyNow = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<Generated | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const [replayed, setReplayed] = useState<Check | null>(null);
  const [tampered, setTampered] = useState<Check | null>(null);
  const [timing, setTiming] = useState<Timing | null>(null);
  const [lines, setLines] = useState<readonly string[]>([]);
  const lastRequest = useRef<Prepared | null>(null);

  // Asked again after each read and each change of state, because enrolling a face changes the answer.
  const biometrics = useMemo(() => canUseBiometrics(), [key.phase, key.attempts]);
  const blinding = useMemo(() => scalarBlinding(), []);

  const log = (line: string) => setLines((old) => [...old.slice(-13), `${clock(Date.now())} ${line}`]);

  /** Run one action at a time, and put a failure on the screen and in the report. */
  async function act(name: string, work: () => Promise<void>): Promise<boolean> {
    if (busyNow.current) return false;
    busyNow.current = true;
    setBusy(name);
    setError(null);
    try {
      await work();
      return true;
    } catch (failure) {
      const message = explain(failure);
      setError(`${name}: ${message}`);
      log(`${name} failed: ${message}`);
      report("key", "error", { where: name, message, phase: getKey().phase });
      return false;
    } finally {
      busyNow.current = false;
      setBusy(null);
    }
  }

  async function doGenerate(): Promise<Generated> {
    lastRequest.current = null;
    setSent(null);
    setReplayed(null);
    setTampered(null);
    const made = await generate();
    setGenerated(made);
    log(`generated ${made.keyId}: derive ${ms(made.keygenMs)}, store ${ms(made.storeMs)}`);
    // The key is stored by now. If the server cannot be reached, the numbers above stay on the screen.
    const result = { ...made, sameId: await register(made.publicKey, made.keyId) };
    setGenerated(result);
    return result;
  }

  async function doSign(): Promise<Sent> {
    const request = prepare(BODY);
    const { answer, registeredAgain } = await send(request);
    lastRequest.current = request;
    const result: Sent = { signMs: request.signMs, answer, registeredAgain };
    setSent(result);
    setReplayed(null);
    setTampered(null);
    report("key", "signed", { signMs: request.signMs, status: answer.status, code: answer.code, skewMs: answer.skewMs, roundTripMs: answer.roundTripMs, registeredAgain });
    log(`signed in ${ms(request.signMs)}, server said ${said(answer)}${registeredAgain ? " after registering the key again" : ""}`);
    return result;
  }

  async function doReplay(): Promise<Check> {
    const request = lastRequest.current;
    if (request === null) throw new Error("Nothing has been sent yet. Sign and send first.");
    const { answer, registeredAgain } = await send(request);
    const result: Check = { met: answer.status === 409 && answer.code === "replayed", answer, registeredAgain };
    setReplayed(result);
    report("key", "replay-refused", { met: result.met, status: answer.status, code: answer.code, registeredAgain });
    log(`same request again: ${said(answer)}, ${result.met ? "as expected" : "not as expected"}`);
    return result;
  }

  async function doTamper(): Promise<Check> {
    // A new operation ID, so that a server that skipped the signature would answer 200 and not `replayed`.
    const request = prepare(BODY);
    const { answer, registeredAgain } = await send(request, request.body.replace("approve", "withdraw"));
    const result: Check = { met: answer.status === 401 && answer.code === "bad_signature", answer, registeredAgain };
    setTampered(result);
    report("key", "tamper-refused", { met: result.met, status: answer.status, code: answer.code, registeredAgain });
    log(`changed body: ${said(answer)}, ${result.met ? "as expected" : "not as expected"}`);
    return result;
  }

  async function doTiming(): Promise<Timing> {
    const result = await timeSignatures();
    setTiming(result);
    report("key", "sign-timing", { ...result });
    log(`${result.count} signatures: first ${ms(result.firstMs)}, median ${ms(result.medianMs)}`);
    return result;
  }

  async function doDelete(): Promise<void> {
    await removeKey();
    lastRequest.current = null;
    setGenerated(null);
    setSent(null);
    setReplayed(null);
    setTampered(null);
    setTiming(null);
    log("deleted the key");
  }

  async function runAuto(auto: string): Promise<void> {
    const done: Record<string, unknown> = {};
    const ok = await act(`auto=${auto}`, async () => {
      if (auto === "generate" || auto === "sign") {
        if (auto === "generate") done.generated = await doGenerate();
        done.signed = await doSign();
        done.replay = await doReplay();
        done.tamper = await doTamper();
        if (auto === "generate") done.timing = await doTiming();
      } else if (auto === "lock") {
        if (getKey().phase !== "unlocked") throw new Error("The key is not in memory, so there is nothing to lock.");
        lockNow();
      } else if (auto === "delete") {
        await doDelete();
      } else {
        throw new Error(`The link asks for "${auto}". Known values are generate, sign, lock and delete.`);
      }
    });
    report("key", "auto-done", { auto, ok, phase: getKey().phase, ...done });
  }

  useEffect(() => {
    const dropAfterSeconds = parseDropAfter(params.dropAfter);
    const askFirst = parseAskFirst(params.askFirst);
    if (dropAfterSeconds !== undefined || askFirst !== undefined) {
      applyDebug({ ...(dropAfterSeconds !== undefined ? { dropAfterSeconds } : {}), ...(askFirst !== undefined ? { askFirst } : {}) }, "link");
    }
  }, [params.dropAfter, params.askFirst]);

  useEffect(() => {
    const auto = params.auto;
    if (!auto || busy !== null) return;
    const id = `${auto}:${params.n ?? ""}`;
    if (handledAuto === id) return;
    // This effect runs before the gate's own, so on a cold start the gate has not begun its first read yet. Every
    // action waits for that read to begin and for its prompt to finish, or it would change the key under a prompt
    // that is still on the screen. Signing also waits for the key, so a link that opens a locked app signs once the
    // user has unlocked it.
    if (!key.ready || key.phase === "unlocking") return;
    if (auto === "sign" && (key.phase === "locked" || key.phase === "failed")) return;
    handledAuto = id;
    void runAuto(auto);
    // runAuto is left out of the list below because it is made anew on every draw.
  }, [params.auto, params.n, key.ready, key.phase, busy]);

  const confirmDelete = () =>
    Alert.alert("Delete the key?", "The device forgets its signing key. The server keeps the public key until it stops.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => void act("Delete the key", doDelete) },
    ]);

  const unlocked = key.phase === "unlocked";
  const last = key.lastAttempt;
  const drop = key.lastDrop;
  const waiting = params.auto !== undefined && handledAuto !== `${params.auto}:${params.n ?? ""}`;

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page}>
      {error ? <Note tone="bad">{error}</Note> : null}
      {busy ? <Note>Working: {busy}</Note> : null}
      {waiting ? <Note>The link asks for "{params.auto}". That has not started yet, because it waits for the lock.</Note> : null}

      <Section title="Key">
        <Stat label="State" value={PHASES[key.phase]} tone={unlocked ? "good" : key.phase === "failed" ? "bad" : undefined} />
        <Stat label="A face or fingerprint can be used" value={biometrics ? "yes" : "no"} tone={biometrics ? "good" : "bad"} />
        <Stat label="Key ID" value={key.marker?.keyId ?? "none"} />
        {key.marker ? (
          <Text selectable style={[styles.mono, { color: theme.text }]}>
            {key.marker.publicKey}
          </Text>
        ) : null}
        <Stat label="Reads started this run" value={String(key.attempts)} />
        <Stat
          label="Last read"
          value={last ? `${last.trigger}, ${last.outcome}${last.late ? " (not waited for)" : ""}, ${last.ms} ms, ${last.askedThrough}` : "none"}
          tone={last ? (last.outcome === "unlocked" ? "good" : "bad") : undefined}
        />
        <Stat label="Key last read from the store" value={key.lastReadAt ? clock(key.lastReadAt) : unlocked ? "not yet: made in this run" : "not in this run"} />
        <Stat label="Dropped after this long in the background" value={`${debug.dropAfterSeconds} s`} />
        {drop ? (
          <Stat
            label="Last drop"
            value={`${clock(drop.at)}, ${drop.because}${drop.backgroundSeconds != null ? `, ${drop.backgroundSeconds} s away, limit ${drop.limitSeconds} s` : ""}`}
          />
        ) : null}
        <Stat label="Global crypto.getRandomValues" value={blinding ? "present" : "absent"} />
        <Note>
          {blinding
            ? "noble found a random source when it loaded, so it blinds the private scalar in every public key and signature."
            : "noble found no random source when it loaded, so it multiplies without blinding. The signatures are the same."}
        </Note>
        <Note>Each read is one moment the system may ask. A read that answers within a few milliseconds cannot have shown a prompt.</Note>
      </Section>

      <Section title="Generate">
        <Button label={key.marker ? "Replace the key" : "Generate a key"} disabled={busy !== null} onPress={() => void act("Generate a key", async () => void (await doGenerate()))} />
        {generated ? (
          <>
            <Stat label={generated.firstUseOfCurve ? "Public key derived, first use of the curve" : "Public key derived"} value={ms(generated.keygenMs)} />
            <Stat label="A second public key" value={ms(generated.laterKeygenMs)} />
            <Stat label="Stored" value={ms(generated.storeMs)} />
            {generated.sameId !== null ? (
              <Stat label="Server gives the key the same ID" value={generated.sameId ? "yes" : "no"} tone={generated.sameId ? "good" : "bad"} />
            ) : null}
          </>
        ) : null}
        <Note>The private key is 32 random bytes from the system. noble derives the public key. Storing does not ask on iOS and asks once on Android.</Note>
      </Section>

      <Section title="Sign and send">
        <Button label="Sign and send" disabled={busy !== null || !unlocked} onPress={() => void act("Sign and send", async () => void (await doSign()))} />
        {sent ? (
          <>
            <Stat label="Signed in" value={ms(sent.signMs)} />
            <Stat label="Server said" value={said(sent.answer)} tone={sent.answer.status === 200 ? "good" : "bad"} />
            <Stat label="Server clock ahead of the request by" value={ms(sent.answer.skewMs)} />
            <Stat label="Round trip" value={ms(sent.answer.roundTripMs)} />
            {sent.registeredAgain ? <Note>The server had forgotten the key, so it was registered again and the request was sent once more.</Note> : null}
          </>
        ) : null}
        <Button label="Send the same request again" quiet disabled={busy !== null || !unlocked || sent === null} onPress={() => void act("Send the same request again", async () => void (await doReplay()))} />
        {replayed ? (
          <Stat label="Expected 409 replayed" value={`${said(replayed.answer)}: ${replayed.met ? "met" : "not met"}`} tone={replayed.met ? "good" : "bad"} />
        ) : null}
        <Button label="Send it with a changed body" quiet disabled={busy !== null || !unlocked} onPress={() => void act("Send it with a changed body", async () => void (await doTamper()))} />
        {tampered ? (
          <Stat label="Expected 401 bad_signature" value={`${said(tampered.answer)}: ${tampered.met ? "met" : "not met"}`} tone={tampered.met ? "good" : "bad"} />
        ) : null}
      </Section>

      <Section title="Timing">
        <Button label={`Time ${SIGNATURES} signatures`} quiet disabled={busy !== null || !unlocked} onPress={() => void act("Time signatures", async () => void (await doTiming()))} />
        {timing ? (
          <>
            <Stat label="First" value={ms(timing.firstMs)} />
            <Stat label={`Median of the other ${timing.count - 1}`} value={ms(timing.medianMs)} />
            <Stat label="Fastest" value={ms(timing.minMs)} />
            <Stat label="Slowest" value={ms(timing.maxMs)} />
          </>
        ) : null}
      </Section>

      <Section title="Lock">
        <Button label="Lock now" quiet disabled={busy !== null || !unlocked} onPress={lockNow} />
        <Button label="Delete the key" quiet disabled={busy !== null || key.marker === null} onPress={confirmDelete} />
      </Section>

      <Section title="Debug settings">
        <Stat label="Drop limit" value={`${debug.dropAfterSeconds} s`} />
        <Button label="Drop after 5 minutes" quiet disabled={debug.dropAfterSeconds === 300} onPress={() => applyDebug({ dropAfterSeconds: 300 }, "screen")} />
        <Button label="Drop after 10 seconds" quiet disabled={debug.dropAfterSeconds === 10} onPress={() => applyDebug({ dropAfterSeconds: 10 }, "screen")} />
        <Stat label="Ask through LocalAuthentication first" value={debug.askFirst ? "on" : "off"} />
        <Button label={debug.askFirst ? "Turn the stand-in off" : "Turn the stand-in on"} quiet onPress={() => applyDebug({ askFirst: !debug.askFirst }, "screen")} />
        <Note>
          The stand-in is for the Simulator only, where the Keychain may hand over the key without asking. With it on, LocalAuthentication asks first and the key is read
          only if that succeeds. Leave it off on a phone, so that the Keychain alone decides.
        </Note>
      </Section>

      {lines.length > 0 ? (
        <Section title="Log">
          <Text selectable style={[styles.mono, { color: theme.muted }]}>
            {lines.join("\n")}
          </Text>
        </Section>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  mono: { fontSize: 12, lineHeight: 17, fontFamily: MONO },
});
