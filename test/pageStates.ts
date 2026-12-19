/** The least of a page's state that Chromium's own reader would take, going to an address and with some bytes after it. */
export function pageState(address: string, more = 0): string {
  const at = (value: number) => { const word = Buffer.alloc(8); word.writeUInt32LE(value); return word; };
  const header = (size: number, second: number) => { const pair = Buffer.alloc(8); pair.writeUInt32LE(size); pair.writeUInt32LE(second, 4); return pair; };
  const letters = Buffer.from(address, "utf16le");
  const message = Buffer.concat([
    header(24, 0), at(16), at(16), header(8, 0),
    header(16, 0), at(8),
    header(16, 0), at(8),
    header(8 + letters.length, address.length), letters, Buffer.alloc(more),
  ]);
  const lengths = Buffer.alloc(12);
  lengths.writeUInt32LE(message.length + 8);
  lengths.writeUInt32LE(33, 4);
  lengths.writeUInt32LE(message.length, 8);
  return Buffer.concat([lengths, message]).toString("base64");
}
