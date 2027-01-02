import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { MatchCode } from "@/components/ui/match-code";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import type { Capability, DevicePlatform } from "../../core/devices/protocol";
import type { PairingCandidate, PairingView } from "../../core/devices/types";
import { qrCode, qrPath } from "../../core/qr";
import { ago, localClock, localTimestamp } from "../time";
import { NOTHING, type PhoneAccess, type PhoneState } from "./access";

type Send = PhoneAccess["send"];

const quiet = () => () => {};
const nothing = () => NOTHING;

/** Phone access as the host says it stands, read for as long as `looking` is true. */
export function usePhones(phones: PhoneAccess | undefined, looking: boolean): PhoneState {
  useEffect(() => (looking ? phones?.watch() : undefined), [phones, looking]);
  const read = phones?.read ?? nothing;
  return useSyncExternalStore(phones?.subscribe ?? quiet, read, read);
}

const PLATFORM: Record<DevicePlatform, string> = { ios: "iOS", android: "Android" };

type Level = "read" | "review" | "direct";
const LEVEL: Record<Level, { readonly label: string; readonly capabilities: readonly Capability[] }> = {
  read: { label: "Read only", capabilities: ["read"] },
  review: { label: "Read and decide", capabilities: ["read", "review"] },
  direct: { label: "Everything", capabilities: ["read", "review", "direct"] },
};

/** What a phone may do, to follow "can". */
function may(capabilities: readonly Capability[]): string {
  const decide = capabilities.includes("review");
  if (capabilities.includes("direct")) return decide ? "read, decide and direct the writer" : "read and direct the writer";
  return decide ? "read and decide" : "read only";
}

/** Who a phone says it is, and the login it came under. The name is the phone's own words, so it is only ever text. */
function Who({ phone }: { phone: Pick<PairingCandidate, "name" | "platform" | "login"> }) {
  return (
    <>
      <bdi className="text-sm font-medium wrap-anywhere">{phone.name}</bdi>
      <span className="text-sm text-fg-muted wrap-anywhere">{PLATFORM[phone.platform]} · {phone.login}</span>
    </>
  );
}

/** What the host refused, in its own words. */
function Refused({ state, asked }: { state: PhoneState; asked: readonly NonNullable<PhoneState["refusal"]>["asked"][] }) {
  const { refusal } = state;
  if (refusal === null || !asked.includes(refusal.asked)) return null;
  return <Callout tone="danger" role="alert">{refusal.message}</Callout>;
}

export function PhoneSwitch({ state, send }: { state: PhoneState; send: Send }) {
  const { view, busy } = state;
  if (view === null) return null;
  return (
    <>
      {(busy === "enable" || busy === "disable") && <Spinner aria-label={busy === "enable" ? "Turning on" : "Turning off"} />}
      <Switch aria-label="Phone access" checked={view.enabled} disabled={busy !== null} data-phone-access
        onCheckedChange={(on) => void send({ kind: on ? "enable" : "disable" })} />
    </>
  );
}

/** Where phones reach this computer, and why they can't. */
export function PhoneAddress({ state, send }: { state: PhoneState; send: Send }) {
  const { view, busy } = state;
  return (
    <div className="grid min-w-0 gap-2 pt-1 empty:hidden">
      {view?.enabled && view.host !== null && (
        <p className="text-sm text-fg-muted">Phones reach this computer at <span className="font-mono text-xs break-all" data-phone-host>{view.host}</span></p>
      )}
      {view !== null && view.problem !== null && (
        <Callout tone="warning" role="status" actions={view.enabled
          ? <Button disabled={busy !== null} onClick={() => void send({ kind: "enable" })} data-phone-retry>Try again</Button> : undefined}>
          {view.problem}
        </Callout>
      )}
      <Refused state={state} asked={view?.enabled ? ["read", "enable", "disable"] : ["read", "enable", "disable", "pair", "answer", "cancel", "revoke"]} />
    </div>
  );
}

/** The code is black on white in both themes, with the border of four modules a scanner needs. */
function Qr({ link }: { link: string }) {
  const { size, path } = useMemo(() => {
    const code = qrCode(link);
    return { size: code.length, path: qrPath(code) };
  }, [link]);
  return (
    <svg role="img" aria-label="QR code for pairing a phone" viewBox={`-4 -4 ${size + 8} ${size + 8}`} shapeRendering="crispEdges"
      className="size-inspector max-w-full rounded-md" data-pairing-qr>
      <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="white" />
      <path d={path} fill="black" />
    </svg>
  );
}

/** The pairing link as a QR code. Its text holds the same single-use secret, so it is on the page only once asked for. */
export function PairingCode({ pairing, busy, send }: { pairing: PairingView; busy: boolean; send: Send }) {
  const [text, setText] = useState(false);
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-sm">
        Scan this code with revdoc on the phone. It works once. It runs out at {localClock(pairing.expiresAt)}.
      </p>
      <p className="text-sm text-fg-muted">The phone will be able to {may(pairing.capabilities)}.</p>
      <Qr link={pairing.link} />
      {text && (
        <div className="grid gap-1">
          <p className="text-sm text-fg-muted">Keep this link to yourself. It does what the code does.</p>
          <p className="font-mono text-xs break-all select-all" data-pairing-link>{pairing.link}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" disabled={busy} onClick={() => void send({ kind: "cancel" })} data-cancel-pairing>Cancel</Button>
        <Button variant="ghost" aria-expanded={text} onClick={() => setText(!text)} data-show-link>{text ? "Hide link" : "Show link"}</Button>
      </div>
    </div>
  );
}

/** Starts a pairing, shows its code, and then the phone that scanned it in the code's place. */
export function PairPhone({ state, send }: { state: PhoneState; send: Send }) {
  const [level, setLevel] = useState<Level>("direct");
  const pairing = state.view?.pairing ?? null;
  const candidate = pairing?.candidate ?? null;
  const busy = state.busy !== null;
  return (
    <div className="grid min-w-0 gap-3 pt-2">
      {/* In the page before a phone scans, so that a screen reader hears who did. */}
      <div role="status" className="grid min-w-0 gap-2 empty:hidden">
        {candidate !== null && pairing !== null && (
          <>
            <div className="grid min-w-0 gap-0.5"><Who phone={candidate} /></div>
            <MatchCode code={candidate.code} />
            <p className="text-sm">Allow it only if the phone shows the same code. It will be able to {may(pairing.capabilities)}.</p>
          </>
        )}
      </div>
      {candidate !== null && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => void send({ kind: "answer", allow: false, code: candidate.code })} data-deny-phone>Deny</Button>
          <Button variant="accent" disabled={busy} onClick={() => void send({ kind: "answer", allow: true, code: candidate.code })} data-allow-phone>Allow</Button>
        </div>
      )}
      {pairing !== null && candidate === null && <PairingCode key={pairing.link} pairing={pairing} busy={busy} send={send} />}
      {pairing === null && (
        <div className="flex flex-wrap items-center gap-2">
          <Segmented aria-label="What the phone may do" fit="content" itemData="phone-access-level" value={level} onValueChange={setLevel}
            options={(["read", "review", "direct"] as const).map((value) => ({ value, label: LEVEL[value].label }))} />
          <Button disabled={busy} onClick={() => void send({ kind: "pair", capabilities: LEVEL[level].capabilities })} data-pair-phone>Show QR code</Button>
        </div>
      )}
      <Refused state={state} asked={["pair", "answer", "cancel"]} />
    </div>
  );
}

/** The phones that are paired now, each with Revoke. A revoked one can do nothing and can't come back, so it isn't listed. */
export function PairedPhones({ state, send, now }: { state: PhoneState; send: Send; now: number }) {
  const [asking, ask] = useState<string | null>(null);
  const phones = (state.view?.devices ?? []).filter((phone) => phone.revokedAt === null);
  const revoking = phones.find((phone) => phone.id === asking);
  return (
    <div className="grid min-w-0 gap-3 pt-2" data-paired-phones>
      {phones.length === 0 && <p className="text-sm text-fg-muted">No phone is paired.</p>}
      {phones.map((phone) => (
        <div key={phone.id} className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3">
          <div className="grid min-w-path flex-1 gap-0.5">
            <Who phone={phone} />
            <span className="text-sm text-fg-muted">Can {may(phone.capabilities)}</span>
            <span className="text-xs text-fg-muted">
              Paired {localTimestamp(phone.pairedAt)} · {phone.lastSeenAt === null ? "Not seen yet" : `Last seen ${ago(phone.lastSeenAt, now)}`}
            </span>
          </div>
          <Button variant="destructive" aria-label={`Revoke ${phone.name}`} disabled={state.busy !== null} onClick={() => ask(phone.id)} data-revoke-phone>Revoke</Button>
        </div>
      ))}
      <Refused state={state} asked={["revoke"]} />
      {revoking && (
        <Dialog open onOpenChange={(open) => { if (!open) ask(null); }}>
          <DialogContent size="confirm" aria-describedby={undefined}>
            <DialogHeader heading={<>Revoke “<bdi>{revoking.name}</bdi>”?</>} />
            <DialogBody>It loses access at once. To use it again, pair it again.</DialogBody>
            <DialogFooter>
              <Button variant="ghost" onClick={() => ask(null)}>Cancel</Button>
              <Button variant="destructive" onClick={() => { void send({ kind: "revoke", device: revoking.id }); ask(null); }} data-revoke-confirm>Revoke phone</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
