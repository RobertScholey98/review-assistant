import type { DeviceView, DevicesView, PairingView } from "../core/devices/types";
import { qrCode, qrLines } from "../core/qr";

const CAN: Record<string, string> = { read: "read", review: "decide", direct: "direct the writer" };
const list = (words: readonly string[]): string => (words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

const day = (iso: string | null): string => (iso === null ? "never" : iso.slice(0, 16).replace("T", " ") + " UTC");

function deviceLine(device: DeviceView): string {
  const can = list(device.capabilities.map((capability) => CAN[capability] ?? capability));
  const state = device.revokedAt !== null ? `revoked ${day(device.revokedAt)}` : `may ${can}; last seen ${day(device.lastSeenAt)}`;
  // The name is the phone's own words, so it is quoted as JSON, which can't break the line or hide anything in it.
  return `  ${device.id}  ${JSON.stringify(device.name)} (${device.platform}, ${device.login}): ${state}`;
}

/** What `review device status` says. */
export function deviceStatusLines(view: DevicesView): string[] {
  const lines: string[] = [];
  if (!view.enabled) lines.push("Phone access is off. Run review device on to turn it on.");
  else lines.push(`Phone access is on at https://${view.host}. ${view.listening ? "revdoc is listening for phones." : "No phone is paired, so nothing is listening yet."}`);
  if (view.problem !== null) lines.push(view.problem);
  const paired = view.devices.filter((device) => device.revokedAt === null);
  const revoked = view.devices.filter((device) => device.revokedAt !== null);
  if (paired.length > 0) lines.push("Paired:", ...paired.map(deviceLine));
  if (revoked.length > 0) lines.push("Revoked:", ...revoked.map(deviceLine));
  if (view.pairing !== null) lines.push(...waitingLines(view.pairing));
  return lines;
}

/** What is said of a pairing in progress: who waits, or that nobody has scanned yet. */
function waitingLines(pairing: PairingView): string[] {
  const phone = pairing.candidate;
  if (phone === null) return [`A pairing code is showing until ${day(pairing.expiresAt)}. No phone has scanned it yet.`];
  return [
    `${JSON.stringify(phone.name)} (${phone.platform}, ${phone.login}) is waiting to be paired. Its code is ${phone.code}.`,
    `If the phone shows the same code, run review device allow ${phone.code}. If not, run review device deny ${phone.code}.`,
  ];
}

/**
 * What `review device pair` shows: the QR code, the link it holds, and what to do next. `colour` draws the code dark
 * on white whatever the terminal's own colours are, which a camera needs. Without it the code is drawn in the
 * terminal's colours, and reads on a light terminal.
 */
export function pairingLines(pairing: PairingView, colour: boolean): string[] {
  const code = qrLines(qrCode(pairing.link)).map((line) => (colour ? `\u001b[30;107m${line}\u001b[0m` : line));
  return [
    ...code,
    "",
    "Scan this with the revdoc app on the phone, or open this link on it:",
    pairing.link,
    "",
    `The code is good once, until ${day(pairing.expiresAt)}. Anyone who photographs it can try to pair, so the phone has to be allowed here:`,
    "the phone shows six digits. Run review device status to see them, then review device allow <code> when they match.",
  ];
}
