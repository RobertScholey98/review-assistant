/**
 * The address inside a page's state. Chromium goes to this one when it restores a page, and not to the address the entry
 * is listed under, so an entry is only as good as the two being the same. Electron hands the state over as base64, and
 * nothing in Electron reads it.
 *
 * Chromium writes it (third_party/blink/common/page_state/page_state_serialization.cc) as a length, a version, a second
 * length and a mojo message: structs of a header and pointers, each pointer counted from where it stands. The address is
 * the first field of the top frame, and in every version the first field stays first.
 */
const VERSION = 33;
const [MESSAGE, TOP_FRAME, HEADER] = [12, 28, 8];

/**
 * Whether a page state goes to this address and no other. No, for anything that isn't written as above: a page whose
 * process has been taken over writes its own, and a later Chromium may write another version.
 */
export function leadsTo(pageState: string, address: string): boolean {
  const length = pageState.length / 4 * 3 - (pageState.endsWith("==") ? 2 : pageState.endsWith("=") ? 1 : 0);
  // It can run to megabytes, and only a few hundred bytes of it are wanted.
  const bytes = (at: number, size: number): DataView => {
    if (!Number.isSafeInteger(at) || at < 0 || at + size > length) throw new RangeError();
    const from = Math.floor(at / 3);
    const text = atob(pageState.slice(from * 4, Math.ceil((at + size) / 3) * 4));
    return new DataView(Uint8Array.from(text, (char) => char.charCodeAt(0)).buffer, at - from * 3, size);
  };
  const number = (at: number) => bytes(at, 4).getUint32(0, true);
  const follow = (at: number) => at + Number(bytes(at, 8).getBigUint64(0, true));
  try {
    if (number(0) !== length - 4 || number(4) !== VERSION || number(8) !== length - MESSAGE) return false;
    const text = follow(follow(follow(TOP_FRAME) + HEADER) + HEADER);
    if (number(text + 4) !== address.length) return false;
    const letters = bytes(text + HEADER, address.length * 2);
    return address.split("").every((letter, i) => letters.getUint16(i * 2, true) === letter.charCodeAt(0));
  } catch {
    return false;
  }
}
