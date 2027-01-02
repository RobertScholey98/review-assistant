/**
 * A QR code for a short text, such as a pairing link: its modules as rows of booleans, true for dark. It writes the
 * text as bytes at error correction level M, in the smallest of versions 1 to 20 that holds it, which is 666 bytes at
 * most. Nothing here uses Node or a package, so the window and the CLI both draw from it.
 *
 * `test/qr.test.ts` reads each code back with a decoder that shares no code with this file.
 */

/** For each version at level M: error correction bytes per block, then pairs of block count and data bytes per block. */
const BLOCKS: readonly (readonly number[])[] = [
  [], [10, 1, 16], [16, 1, 28], [26, 1, 44], [18, 2, 32], [24, 2, 43], [16, 4, 27], [18, 4, 31], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44], [30, 1, 50, 4, 51], [22, 6, 36, 2, 37], [22, 8, 37, 1, 38], [24, 4, 40, 5, 41], [24, 5, 41, 5, 42],
  [28, 7, 45, 3, 46], [28, 10, 46, 1, 47], [26, 9, 43, 4, 44], [26, 3, 44, 11, 45], [26, 3, 41, 13, 42],
];

/** Where the centres of the alignment patterns are, along either axis. */
const ALIGNMENT: readonly (readonly number[])[] = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62],
  [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
];

const MAX_VERSION = BLOCKS.length - 1;

/** The data bytes of each block of a version, short blocks first. */
function blockSizes(version: number): number[] {
  const [, ...groups] = BLOCKS[version]!;
  const sizes: number[] = [];
  for (let i = 0; i < groups.length; i += 2) for (let n = 0; n < groups[i]!; n += 1) sizes.push(groups[i + 1]!);
  return sizes;
}

const capacity = (version: number): number => blockSizes(version).reduce((sum, size) => sum + size, 0);
/** A byte-mode text costs four bits of mode and a length of one byte up to version 9, two from version 10. */
const overhead = (version: number): number => (version < 10 ? 2 : 3);

/** Multiplies two elements of the field QR codes use, GF(256) over x^8 + x^4 + x^3 + x^2 + 1. */
function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((b >>> bit) & 1) * a;
  }
  return product;
}

/** The Reed-Solomon error correction bytes for one block. */
function correction(data: readonly number[], count: number): number[] {
  // The generator polynomial's coefficients, highest power first, without the leading 1.
  const generator = Array<number>(count).fill(0);
  generator[count - 1] = 1;
  let root = 1;
  for (let i = 0; i < count; i += 1) {
    for (let j = 0; j < count; j += 1) {
      generator[j] = multiply(generator[j]!, root) ^ (j + 1 < count ? generator[j + 1]! : 0);
    }
    root = multiply(root, 2);
  }
  const remainder = Array<number>(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift()!;
    remainder.push(0);
    for (let i = 0; i < count; i += 1) remainder[i] = remainder[i]! ^ multiply(generator[i]!, factor);
  }
  return remainder;
}

/** The text's bytes with the mode, the length and the padding, then split into blocks, corrected and interleaved. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const total = capacity(version);
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, total * 8 - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < total * 8; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0));

  const ecc = BLOCKS[version]![0]!;
  const blocks: { readonly data: number[]; readonly ecc: number[] }[] = [];
  let at = 0;
  for (const size of blockSizes(version)) {
    const part = data.slice(at, at + size);
    at += size;
    blocks.push({ data: part, ecc: correction(part, ecc) });
  }
  const out: number[] = [];
  const longest = Math.max(...blocks.map((block) => block.data.length));
  for (let i = 0; i < longest; i += 1) for (const block of blocks) if (i < block.data.length) out.push(block.data[i]!);
  for (let i = 0; i < ecc; i += 1) for (const block of blocks) out.push(block.ecc[i]!);
  return out;
}

const MASKS: readonly ((row: number, column: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** How hard a code is to read, by the standard's four rules. The mask with the lowest score is used. */
function penalty(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length;
  let score = 0;
  const lines = [modules, modules.map((_, column) => modules.map((row) => row[column]!))];
  for (const grid of lines) {
    for (const line of grid) {
      // Runs of five or more of one colour.
      let run = 1;
      for (let i = 1; i <= size; i += 1) {
        if (i < size && line[i] === line[i - 1]) run += 1;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      // What looks like a finder pattern: dark, light, three dark, light, dark, with four light on either side.
      const text = line.map((dark) => (dark ? "1" : "0")).join("");
      for (const pattern of ["10111010000", "00001011101"]) {
        for (let from = text.indexOf(pattern); from !== -1; from = text.indexOf(pattern, from + 1)) score += 40;
      }
    }
  }
  for (let r = 0; r + 1 < size; r += 1) {
    for (let c = 0; c + 1 < size; c += 1) {
      const dark = modules[r]![c];
      if (dark === modules[r]![c + 1] && dark === modules[r + 1]![c] && dark === modules[r + 1]![c + 1]) score += 3;
    }
  }
  const dark = modules.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  score += Math.floor(Math.abs((dark * 20) / (size * size) - 10)) * 10;
  return score;
}

/**
 * The QR code for `text`. Throws when the text is longer than a version 20 code holds, which a caller that makes its
 * own text never reaches.
 */
export function qrCode(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= MAX_VERSION && capacity(version) < bytes.length + overhead(version)) version += 1;
  if (version > MAX_VERSION) throw new Error("This text is too long for a QR code.");
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  /** The modules that are part of the code's own structure, which hold no data and are never masked. */
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (column: number, row: number, dark: boolean) => {
    modules[row]![column] = dark;
    fixed[row]![column] = true;
  };

  for (let i = 0; i < size; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        if (x + dx >= 0 && x + dx < size && y + dy >= 0 && y + dy < size) set(x + dx, y + dy, distance !== 2 && distance !== 4);
      }
    }
  }
  const centres = ALIGNMENT[version]!;
  centres.forEach((x, i) => centres.forEach((y, j) => {
    // The three corners with a finder pattern have no alignment pattern.
    const last = centres.length - 1;
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));

  /** The format bits say the level and the mask, with ten bits of correction. They are written twice. */
  const format = (mask: number) => {
    // Level M is 00, so the five data bits are the mask alone.
    let remainder = mask;
    for (let i = 0; i < 10; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    const bits = ((mask << 10) | remainder) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  // Drawn now to mark its modules as fixed. The real bits follow once the mask is chosen.
  format(0);
  if (version >= 7) {
    let remainder = version;
    for (let i = 0; i < 12; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    const bits = (version << 12) | remainder;
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }

  // The data goes in two columns at a time from the right, up and then down, and steps over the vertical timing line.
  const data = codewords(bytes, version);
  let placed = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      for (let j = 0; j < 2; j += 1) {
        const column = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - step : step;
        if (fixed[row]![column] || placed >= data.length * 8) continue;
        modules[row]![column] = ((data[placed >>> 3]! >>> (7 - (placed & 7))) & 1) === 1;
        placed += 1;
      }
    }
  }

  const masked = (mask: number): boolean[][] => {
    const covers = MASKS[mask]!;
    format(mask);
    return modules.map((line, row) => line.map((dark, column) => (fixed[row]![column] ? dark : dark !== covers(row, column))));
  };
  let best: { readonly modules: boolean[][]; readonly score: number } | null = null;
  for (let mask = 0; mask < MASKS.length; mask += 1) {
    const candidate = masked(mask);
    const score = penalty(candidate);
    if (best === null || score < best.score) best = { modules: candidate, score };
  }
  return best!.modules;
}

/**
 * The code as lines of text for a terminal, two rows of modules to a line, with the quiet border a scanner needs.
 * It is dark on light, so it reads on a light terminal, and on a dark one when `invert` is set.
 */
export function qrLines(modules: readonly (readonly boolean[])[], invert = false): string[] {
  const quiet = 2;
  const size = modules.length + quiet * 2;
  const dark = (row: number, column: number): boolean => (modules[row - quiet]?.[column - quiet] ?? false) !== invert;
  const lines: string[] = [];
  for (let row = 0; row < size; row += 2) {
    let line = "";
    for (let column = 0; column < size; column += 1) {
      const top = dark(row, column);
      const bottom = row + 1 < size ? dark(row + 1, column) : invert;
      line += top ? (bottom ? "█" : "▀") : bottom ? "▄" : " ";
    }
    lines.push(line);
  }
  return lines;
}

/** The code as one SVG path in a square of `modules.length` units, for the window to draw at any size. */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  const parts: string[] = [];
  modules.forEach((line, row) => {
    for (let column = 0; column < line.length; column += 1) {
      if (!line[column]) continue;
      let end = column;
      while (end + 1 < line.length && line[end + 1]) end += 1;
      parts.push(`M${column} ${row}h${end - column + 1}v1h-${end - column + 1}z`);
      column = end;
    }
  });
  return parts.join("");
}
