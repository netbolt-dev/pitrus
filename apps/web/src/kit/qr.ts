// A QR code (ISO/IEC 18004) of a short text, drawn here rather than by a library: the address of a TOTP is a secret,
// and the image is made in this browser alone (docs/adr/0057). Byte mode, error correction level M (15 % of the code may
// be hidden), the smallest of the 40 versions that holds the text.

/** Of each version, 1 to 40, at level M: the error correction codewords of a block, and the number of blocks. */
const CORRECTION_PER_BLOCK = [
  10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28,
  28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
];
const BLOCKS = [
  1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35,
  37, 38, 40, 43, 45, 47, 49,
];
/** The two bits of level M in the format information. */
const LEVEL_BITS = 0b00;

/** The powers of 2 in GF(256) with the polynomial x^8 + x^4 + x^3 + x^2 + 1, and their logarithms. */
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power++) {
  EXP[power] = EXP[power + 255] = value;
  LOG[value] = power;
  value = (value << 1) ^ (value >= 0x80 ? 0x11d : 0);
}

const at = (values: ArrayLike<number>, index: number): number => values[index] ?? 0;
const multiply = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : at(EXP, at(LOG, a) + at(LOG, b)));

/** The error correction codewords of a block: the remainder of its division by the generator of that degree. */
function correction(data: Uint8Array, degree: number): Uint8Array {
  let generator = new Uint8Array([1]);
  for (let root = 0; root < degree; root++) {
    const next = new Uint8Array(generator.length + 1);
    generator.forEach((coefficient, index) => {
      next[index] = at(next, index) ^ coefficient;
      next[index + 1] = at(next, index + 1) ^ multiply(coefficient, at(EXP, root));
    });
    generator = next;
  }
  const remainder = new Uint8Array(data.length + degree);
  remainder.set(data);
  for (let index = 0; index < data.length; index++) {
    const factor = at(remainder, index);
    if (factor === 0) continue;
    generator.forEach((coefficient, offset) => {
      remainder[index + offset] = at(remainder, index + offset) ^ multiply(coefficient, factor);
    });
  }
  return remainder.slice(data.length);
}

/** The modules of a version left once its fixed patterns are drawn, in bits. */
function rawBits(version: number): number {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const alignments = Math.floor(version / 7) + 2;
    bits -= (25 * alignments - 10) * alignments - 55;
    if (version >= 7) bits -= 36;
  }
  return bits;
}

function dataCodewords(version: number): number {
  return Math.floor(rawBits(version) / 8) - at(CORRECTION_PER_BLOCK, version - 1) * at(BLOCKS, version - 1);
}

/** The codewords of the text: its mode, its length, its bytes and the padding, then their correction, interleaved. */
function codewords(bytes: Uint8Array, version: number): Uint8Array {
  const capacity = dataCodewords(version);
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit--) bits.push((value >>> bit) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data = new Uint8Array(capacity);
  bits.forEach((bit, index) => {
    data[index >> 3] = at(data, index >> 3) | (bit << (7 - (index & 7)));
  });
  for (let index = bits.length / 8, pad = 0xec; index < capacity; index++, pad ^= 0xec ^ 0x11) data[index] = pad;

  const count = at(BLOCKS, version - 1);
  const degree = at(CORRECTION_PER_BLOCK, version - 1);
  const total = Math.floor(rawBits(version) / 8);
  const longer = total % count;
  const shortData = Math.floor(total / count) - degree;
  const blocks: { data: Uint8Array; correction: Uint8Array }[] = [];
  for (let block = 0, start = 0; block < count; block++) {
    const length = shortData + (block < count - longer ? 0 : 1);
    const part = data.slice(start, start + length);
    blocks.push({ data: part, correction: correction(part, degree) });
    start += length;
  }
  const interleaved: number[] = [];
  for (let index = 0; index <= shortData; index++) {
    for (const block of blocks) if (index < block.data.length) interleaved.push(at(block.data, index));
  }
  for (let index = 0; index < degree; index++) {
    for (const block of blocks) interleaved.push(at(block.correction, index));
  }
  return Uint8Array.from(interleaved);
}

/** The centres of the alignment patterns of a version, along each side. */
function alignmentCentres(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  const last = version * 4 + 10;
  const centres = Array.from({ length: count - 1 }, (_, index) => last - index * step);
  return [6, ...centres.reverse()];
}

const MASKS: readonly ((row: number, column: number) => boolean)[] = [
  (row, column) => (row + column) % 2 === 0,
  (row) => row % 2 === 0,
  (_row, column) => column % 3 === 0,
  (row, column) => (row + column) % 3 === 0,
  (row, column) => (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0,
  (row, column) => ((row * column) % 2) + ((row * column) % 3) === 0,
  (row, column) => (((row * column) % 2) + ((row * column) % 3)) % 2 === 0,
  (row, column) => (((row + column) % 2) + ((row * column) % 3)) % 2 === 0,
];

type Grid = boolean[][];

/** How hard a code is to read: long runs, blocks of one colour, false finder patterns, too much of one colour. */
function penalty(grid: Grid): number {
  const size = grid.length;
  const dark = (row: number, column: number) => grid[row]?.[column] === true;
  let score = 0;
  for (const line of [dark, (row: number, column: number) => dark(column, row)]) {
    for (let row = 0; row < size; row++) {
      let run = 0;
      let text = "";
      for (let column = 0; column < size; column++) {
        run = column > 0 && line(row, column) === line(row, column - 1) ? run + 1 : 1;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
        text += line(row, column) ? "1" : "0";
      }
      for (const pattern of ["10111010000", "00001011101"]) {
        for (let from = text.indexOf(pattern); from !== -1; from = text.indexOf(pattern, from + 1)) score += 40;
      }
    }
  }
  let count = 0;
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const colour = dark(row, column);
      if (colour) count += 1;
      if (
        row + 1 < size &&
        column + 1 < size &&
        colour === dark(row, column + 1) &&
        colour === dark(row + 1, column) &&
        colour === dark(row + 1, column + 1)
      ) {
        score += 3;
      }
    }
  }
  return score + Math.floor(Math.abs((count * 20) / (size * size) - 10)) * 10;
}

/**
 * The modules of the QR code of a text, row by row, `true` for a dark one, without the quiet zone around it.
 *
 * @throws If the text is longer than a QR code holds (2331 bytes).
 */
export function qrCode(text: string): Grid {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 40 && 4 + (version < 10 ? 8 : 16) + bytes.length * 8 > dataCodewords(version) * 8) version += 1;
  if (version > 40) throw new Error("This text is too long for a QR code.");
  const size = version * 4 + 17;
  const grid: Grid = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const fixed: Grid = grid.map((row) => [...row]);
  const draw = (row: number, column: number, dark: boolean) => {
    const line = grid[row];
    const taken = fixed[row];
    if (line === undefined || taken === undefined || column < 0 || column >= size) return;
    line[column] = dark;
    taken[column] = true;
  };

  for (let index = 0; index < size; index++) {
    draw(6, index, index % 2 === 0);
    draw(index, 6, index % 2 === 0);
  }
  for (const [row, column] of [
    [3, 3],
    [3, size - 4],
    [size - 4, 3],
  ] as const) {
    for (let down = -4; down <= 4; down++) {
      for (let across = -4; across <= 4; across++) {
        const ring = Math.max(Math.abs(down), Math.abs(across));
        draw(row + down, column + across, ring !== 2 && ring !== 4);
      }
    }
  }
  const centres = alignmentCentres(version);
  const last = centres.length - 1;
  centres.forEach((row, first) => {
    centres.forEach((column, second) => {
      // Not over the three finder patterns.
      if ((first === 0 && (second === 0 || second === last)) || (first === last && second === 0)) return;
      for (let down = -2; down <= 2; down++) {
        for (let across = -2; across <= 2; across++) {
          draw(row + down, column + across, Math.max(Math.abs(down), Math.abs(across)) !== 1);
        }
      }
    });
  });
  if (version >= 7) {
    let remainder = version;
    for (let step = 0; step < 12; step++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    const bits = (version << 12) | remainder;
    for (let index = 0; index < 18; index++) {
      const dark = ((bits >>> index) & 1) === 1;
      const near = Math.floor(index / 3);
      const far = size - 11 + (index % 3);
      draw(near, far, dark);
      draw(far, near, dark);
    }
  }
  const drawFormat = (mask: number) => {
    const data = (LEVEL_BITS << 3) | mask;
    let remainder = data;
    for (let step = 0; step < 10; step++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    const bits = ((data << 10) | remainder) ^ 0x5412;
    const bit = (index: number) => ((bits >>> index) & 1) === 1;
    for (let index = 0; index <= 5; index++) draw(index, 8, bit(index));
    draw(7, 8, bit(6));
    draw(8, 8, bit(7));
    draw(8, 7, bit(8));
    for (let index = 9; index < 15; index++) draw(8, 14 - index, bit(index));
    for (let index = 0; index < 8; index++) draw(8, size - 1 - index, bit(index));
    for (let index = 8; index < 15; index++) draw(size - 15 + index, 8, bit(index));
    draw(size - 8, 8, true);
  };
  drawFormat(0);

  const words = codewords(bytes, version);
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    // The column of the vertical timing pattern is skipped.
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (const column of [right, right - 1]) {
        const line = grid[row];
        if (line === undefined || fixed[row]?.[column] === true) continue;
        line[column] = index < words.length * 8 && ((at(words, index >> 3) >>> (7 - (index & 7))) & 1) === 1;
        index += 1;
      }
    }
  }

  const flip = (mask: number) => {
    const masked = MASKS[mask];
    grid.forEach((line, row) => {
      line.forEach((dark, column) => {
        if (fixed[row]?.[column] !== true && masked?.(row, column) === true) line[column] = !dark;
      });
    });
  };
  let best = { mask: 0, score: Infinity };
  for (let mask = 0; mask < MASKS.length; mask++) {
    flip(mask);
    drawFormat(mask);
    const score = penalty(grid);
    if (score < best.score) best = { mask, score };
    flip(mask);
  }
  flip(best.mask);
  drawFormat(best.mask);
  return grid;
}
