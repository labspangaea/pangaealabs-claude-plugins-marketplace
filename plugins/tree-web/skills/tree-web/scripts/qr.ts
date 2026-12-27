/**
 * A QR code encoder for pairing a phone (no dependency, so the same on macOS, Linux and Windows):
 * `tw pair` prints the code in the terminal, the page shows it as SVG.
 *
 *   console.log(qrTerminal(url));   // half blocks, for a dark terminal
 *   el.innerHTML = qrSvg(url);      // one <path> on a white square
 *
 * What it writes: a Model 2 QR code (ISO/IEC 18004:2015), the text as UTF-8 in one byte-mode
 * segment, error correction level M (about 15% of the code can be lost), the smallest version from
 * 1 to 10 that holds it (10-M holds 213 bytes; a pairing URL is 60 to 110), and of the eight masks
 * the one with the lowest penalty (rules 1 to 4). qr.test.ts checks every module, mask included,
 * against segno, a reference encoder (and says where segno strays from the standard).
 *
 * What it can't: longer text (it throws), the numeric, alphanumeric and kanji modes, ECI, the
 * other error correction levels, Micro QR. None of them is needed to pair.
 *
 * The terminal code is drawn for a dark terminal, the common default: a camera needs dark modules
 * on a light background, so a light module (and the quiet zone) is a block in the terminal's light
 * text colour and a dark module is a space, which shows the dark background. On a light terminal
 * it comes out inverted, which not every reader decodes; the page's SVG is the fallback there.
 */

/** The largest version written. */
export const MAX_VERSION = 10;
/** The most bytes version 10-M holds in byte mode. */
export const MAX_BYTES = 213;
/** Light modules around the code, as the standard asks. */
export const QUIET_ZONE = 4;

/**
 * Level M's blocks per version, 1 to 10 (ISO/IEC 18004:2015 Table 9): the error correction
 * codewords per block, and each group of blocks as its number of blocks and the data codewords in
 * each.
 */
const BLOCKS_M: readonly { ec: number; groups: readonly { blocks: number; data: number }[] }[] = [
  { ec: 10, groups: [{ blocks: 1, data: 16 }] },
  { ec: 16, groups: [{ blocks: 1, data: 28 }] },
  { ec: 26, groups: [{ blocks: 1, data: 44 }] },
  { ec: 18, groups: [{ blocks: 2, data: 32 }] },
  { ec: 24, groups: [{ blocks: 2, data: 43 }] },
  { ec: 16, groups: [{ blocks: 4, data: 27 }] },
  { ec: 18, groups: [{ blocks: 4, data: 31 }] },
  {
    ec: 22,
    groups: [
      { blocks: 2, data: 38 },
      { blocks: 2, data: 39 },
    ],
  },
  {
    ec: 22,
    groups: [
      { blocks: 3, data: 36 },
      { blocks: 2, data: 37 },
    ],
  },
  {
    ec: 26,
    groups: [
      { blocks: 4, data: 43 },
      { blocks: 1, data: 44 },
    ],
  },
];

/**
 * The centres of the alignment patterns per version, 1 to 10 (Annex E, Table E.1), on both axes:
 * `first`, `middle` (from version 7) and `last`. Version 1 has none.
 */
const ALIGNMENT: readonly { first?: number; middle?: number; last?: number }[] = [
  {},
  { first: 6, last: 18 },
  { first: 6, last: 22 },
  { first: 6, last: 26 },
  { first: 6, last: 30 },
  { first: 6, last: 34 },
  { first: 6, middle: 22, last: 38 },
  { first: 6, middle: 24, last: 42 },
  { first: 6, middle: 26, last: 46 },
  { first: 6, middle: 28, last: 50 },
];

/** The symbol's side in modules (6.3.1): 21 at version 1, 4 more per version (17 + 4 × version). */
const SIDE = { BASE: 17, PER_VERSION: 4 } as const;
/**
 * A finder pattern (6.3.3), its centre `RADIUS` modules in from its corner: rings around the
 * centre at distance 0, 1 and 3 dark, at `LIGHT_RING` light, then the separator, a light ring at
 * `SEPARATOR`. With its separator a finder takes a `CORNER` × `CORNER` corner.
 */
const FINDER = { RADIUS: 3, LIGHT_RING: 2, SEPARATOR: 4, CORNER: 8 } as const;
/** The row and column of the timing patterns (6.3.5). */
const TIMING_LINE = 6;
/** The row and column of the top-left format information: the first past the finder's corner. */
const FORMAT_LINE = FINDER.CORNER;
/** An alignment pattern (6.3.6): rings around the centre at distance 0 and 2 dark, 1 light. */
const ALIGNMENT_RADIUS = 2;

/** The mode indicator of a byte-mode segment (Table 2). */
const MODE_BYTE = 0b0100;
/** Bits of a mode indicator. */
const MODE_BITS = 4;
/** Bits of a byte, and so of a codeword. */
const BYTE_BITS = 8;
/** The terminator (7.4.9): up to 4 zero bits after the data, fewer where the capacity ends. */
const TERMINATOR_BITS = 4;
/** Bits of the byte-mode count (Table 3): `SHORT` up to version 9, `LONG` from `LONG_FROM`. */
const COUNT_BITS = { SHORT: 8, LONG: 16, LONG_FROM: 10 } as const;
const countBits = (version: number): number =>
  version < COUNT_BITS.LONG_FROM ? COUNT_BITS.SHORT : COUNT_BITS.LONG;
/** The pad codewords (7.4.10), 11101100 and 00010001, added alternately up to the capacity. */
const PAD = { FIRST: 0xec, SECOND: 0x11 } as const;
/** Level M in the format information. */
const EC_LEVEL_M = 0b00;
/**
 * The format information (7.9): the level and the mask's `MASK_BITS` bits, a BCH(15,5) remainder of
 * `EC_BITS` bits by `GENERATOR`, the whole XORed with `XOR`: `LENGTH` bits, of which bits 0 to 7
 * and 8 (`SPLIT`) to 14 go to different stretches.
 */
const FORMAT = {
  MASK_BITS: 3,
  EC_BITS: 10,
  LENGTH: 15,
  SPLIT: 8,
  GENERATOR: 0x537,
  XOR: 0x5412,
} as const;
/**
 * The version information (7.10), from version `FROM_VERSION`: the version in 6 bits, then a
 * BCH(18,6) remainder of `EC_BITS` bits by `GENERATOR`, `LENGTH` bits. It fills two 6 × 3 blocks,
 * `BLOCK_WIDTH` modules across, that start `BLOCK_START` modules before the far edge: the block's 3
 * and a finder's 8 × 8 corner.
 */
const VERSION_INFO = {
  FROM_VERSION: 7,
  EC_BITS: 12,
  LENGTH: 18,
  GENERATOR: 0x1f25,
  BLOCK_WIDTH: 3,
  BLOCK_START: 11,
} as const;
/** GF(256)'s size: its elements; the non-zero ones, one fewer, are the powers of α = 2 (7.5.2). */
const GF_SIZE = 256;
/** GF(256)'s reducing polynomial, x⁸ + x⁴ + x³ + x² + 1. */
const GF_POLY = 0x11d;
/** Penalty points per rule (Table 11): N1 (plus one per module past five), N2, N3, N4. */
const PENALTY = { RUN: 3, BLOCK: 3, FINDER_LIKE: 40, BALANCE: 10 } as const;
/**
 * The rules' conditions (Table 11): rule 1 counts a run of `RUN_FROM` or more modules of one
 * colour, rule 3 a finder-like run with `LIGHT_BESIDE` light modules before or after it, rule 4
 * each full `SHARE_STEP` percent the dark share is away from `SHARE_TARGET` percent.
 */
const RULE = { RUN_FROM: 5, LIGHT_BESIDE: 4, SHARE_TARGET: 50, SHARE_STEP: 5 } as const;
/** A share as a percentage. */
const PERCENT = 100;
/** Rule 3's 1:1:3:1:1 dark:light:dark:light:dark run, one module per unit. */
const FINDER_LIKE = [true, false, true, true, true, false, true] as const;

/** Table 10's conditions repeat every 2 modules or, as here, every 3. */
const MASK_PERIOD = 3;
/** The eight mask conditions (Table 10): the module at row r, column c flips when true. */
const MASKS: readonly ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % MASK_PERIOD === 0,
  (r, c) => (r + c) % MASK_PERIOD === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / MASK_PERIOD)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % MASK_PERIOD) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % MASK_PERIOD)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % MASK_PERIOD)) % 2 === 0,
];

const dataCodewords = (version: number): number => {
  const { groups } = BLOCKS_M[version - 1]!;
  return groups.reduce((sum, { blocks, data }) => sum + blocks * data, 0);
};

/** The alignment pattern centres of `version`, on both axes. */
const alignmentCentres = (version: number): number[] => {
  const { first, middle, last } = ALIGNMENT[version - 1]!;
  return [first, middle, last].filter((c) => c !== undefined);
};

/** The smallest version whose data capacity holds `bytes` bytes in one byte-mode segment. */
function pickVersion(bytes: number): number {
  for (let v = 1; v <= MAX_VERSION; v++)
    if (MODE_BITS + countBits(v) + BYTE_BITS * bytes <= BYTE_BITS * dataCodewords(v)) return v;
  throw new Error(
    `the text is ${bytes} bytes as UTF-8; a QR code here holds at most ${MAX_BYTES} (version ${MAX_VERSION}, level M)`,
  );
}

/** The data codewords: mode, count, the bytes, a terminator of up to 4 zero bits, then pad. */
function dataStream(bytes: Uint8Array, version: number): Uint8Array {
  const capacity = dataCodewords(version);
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(MODE_BYTE, MODE_BITS);
  put(bytes.length, countBits(version));
  for (const b of bytes) put(b, BYTE_BITS);
  put(0, Math.min(TERMINATOR_BITS, capacity * BYTE_BITS - bits.length));
  put(0, (BYTE_BITS - (bits.length % BYTE_BITS)) % BYTE_BITS);
  const out = new Uint8Array(capacity);
  for (let i = 0; i < bits.length; i++)
    out[Math.floor(i / BYTE_BITS)]! |= bits[i]! << (BYTE_BITS - 1 - (i % BYTE_BITS));
  for (let i = bits.length / BYTE_BITS, second = false; i < capacity; i++, second = !second)
    out[i] = second ? PAD.SECOND : PAD.FIRST;
  return out;
}

/** The order of α: the non-zero elements of GF(256). */
const GF_ORDER = GF_SIZE - 1;
/** α's powers, twice round so a sum of two logs needs no modulo, and the logs. */
const GF_EXP = new Uint8Array(2 * GF_SIZE);
const GF_LOG = new Uint8Array(GF_SIZE);
for (let i = 0, x = 1; i < GF_ORDER; i++) {
  GF_EXP[i] = x;
  GF_LOG[x] = i;
  x <<= 1;
  if (x & GF_SIZE) x ^= GF_POLY; // past the field (its x⁸ bit): reduce
}
for (let i = GF_ORDER; i < 2 * GF_SIZE; i++) GF_EXP[i] = GF_EXP[i - GF_ORDER]!;
const gfMul = (a: number, b: number): number => (a && b ? GF_EXP[GF_LOG[a]! + GF_LOG[b]!]! : 0);

/** The Reed–Solomon generator (x − α⁰)…(x − αⁿ⁻¹), its coefficients after the leading 1. */
function generator(degree: number): number[] {
  const g = new Array<number>(degree).fill(0);
  g[degree - 1] = 1;
  for (let i = 0, root = 1; i < degree; i++, root = gfMul(root, 2))
    for (let j = 0; j < degree; j++) g[j] = gfMul(g[j]!, root) ^ (g[j + 1] ?? 0);
  return g;
}

/** A block's error correction codewords: its data times xⁿ, modulo the generator. */
function ecCodewords(data: Uint8Array, g: readonly number[]): number[] {
  const rem = new Array<number>(g.length).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift()!;
    rem.push(0);
    for (let i = 0; i < g.length; i++) rem[i]! ^= gfMul(g[i]!, factor);
  }
  return rem;
}

/** The final message (7.6): the data split into blocks, each with its EC, both interleaved. */
function finalMessage(data: Uint8Array, version: number): number[] {
  const { ec, groups } = BLOCKS_M[version - 1]!;
  const g = generator(ec);
  const blocks: Uint8Array[] = [];
  let at = 0;
  for (const { blocks: count, data: size } of groups)
    for (let b = 0; b < count; b++, at += size) blocks.push(data.subarray(at, at + size));
  const ecs = blocks.map((block) => ecCodewords(block, g));
  const out: number[] = [];
  const longest = Math.max(...blocks.map((b) => b.length));
  for (let i = 0; i < longest; i++)
    for (const block of blocks) if (i < block.length) out.push(block[i]!);
  for (let i = 0; i < ec; i++) for (const e of ecs) out.push(e[i]!);
  return out;
}

/** The format information for level M and `mask`: 5 bits, a BCH(15,5) remainder, masked. */
function formatBits(mask: number): number {
  const data = (EC_LEVEL_M << FORMAT.MASK_BITS) | mask;
  let rem = data;
  for (let i = 0; i < FORMAT.EC_BITS; i++)
    rem = (rem << 1) ^ ((rem >>> (FORMAT.EC_BITS - 1)) * FORMAT.GENERATOR);
  return ((data << FORMAT.EC_BITS) | rem) ^ FORMAT.XOR;
}

/** The version information: 6 bits and a BCH(18,6) remainder. */
function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < VERSION_INFO.EC_BITS; i++)
    rem = (rem << 1) ^ ((rem >>> (VERSION_INFO.EC_BITS - 1)) * VERSION_INFO.GENERATOR);
  return (version << VERSION_INFO.EC_BITS) | rem;
}

/**
 * Where version information bit `i` goes in the bottom-left block, as [row, column]; the top-right
 * block is its mirror.
 */
const versionInfoModule = (size: number, i: number): readonly [number, number] => [
  size - VERSION_INFO.BLOCK_START + (i % VERSION_INFO.BLOCK_WIDTH),
  Math.floor(i / VERSION_INFO.BLOCK_WIDTH),
];

/**
 * The row or column of the `k`th module of a format stretch by the top-left finder, counted from
 * the edge: the timing line is skipped.
 */
const pastTiming = (k: number): number => (k < TIMING_LINE ? k : k + 1);

interface Grid {
  size: number;
  /** true = dark. */
  dark: boolean[][];
  /** true = a function module (finder, separator, timing, alignment, format or version area). */
  fixed: boolean[][];
}

/**
 * The function patterns of `version`, with the format and version areas and the dark module
 * reserved but left light: they are drawn after the mask is chosen.
 */
function functionPatterns(version: number): Grid {
  const size = SIDE.BASE + SIDE.PER_VERSION * version;
  const grid = () => Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const s: Grid = { size, dark: grid(), fixed: grid() };
  const set = (r: number, c: number, dark: boolean) => {
    s.dark[r]![c] = dark;
    s.fixed[r]![c] = true;
  };
  for (let i = 0; i < size; i++) {
    set(TIMING_LINE, i, i % 2 === 0);
    set(i, TIMING_LINE, i % 2 === 0);
  }
  // A finder and its separator: rings at distance 0, 1 and 3 dark, 2 and 4 light.
  const far = size - 1 - FINDER.RADIUS;
  for (const [r0, c0] of [
    [FINDER.RADIUS, FINDER.RADIUS],
    [FINDER.RADIUS, far],
    [far, FINDER.RADIUS],
  ] as const)
    for (let dr = -FINDER.SEPARATOR; dr <= FINDER.SEPARATOR; dr++)
      for (let dc = -FINDER.SEPARATOR; dc <= FINDER.SEPARATOR; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        const ring = Math.max(Math.abs(dr), Math.abs(dc));
        if (r >= 0 && r < size && c >= 0 && c < size)
          set(r, c, ring !== FINDER.LIGHT_RING && ring !== FINDER.SEPARATOR);
      }
  const centres = alignmentCentres(version);
  const last = centres.length - 1;
  for (const [i, r0] of centres.entries())
    for (const [j, c0] of centres.entries()) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dr = -ALIGNMENT_RADIUS; dr <= ALIGNMENT_RADIUS; dr++)
        for (let dc = -ALIGNMENT_RADIUS; dc <= ALIGNMENT_RADIUS; dc++)
          set(r0 + dr, c0 + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  // The format areas: around the top-left finder (past the timing modules), and split between the
  // other two; the top of the bottom-left part is the dark module's place.
  for (let i = 0; i <= FORMAT_LINE; i++)
    if (i !== TIMING_LINE) {
      set(FORMAT_LINE, i, false);
      set(i, FORMAT_LINE, false);
    }
  for (let i = 0; i < FINDER.CORNER; i++) {
    set(FORMAT_LINE, size - 1 - i, false);
    set(size - 1 - i, FORMAT_LINE, false);
  }
  if (version >= VERSION_INFO.FROM_VERSION)
    for (let i = 0; i < VERSION_INFO.LENGTH; i++) {
      const [r, c] = versionInfoModule(size, i);
      set(r, c, false);
      set(c, r, false);
    }
  return s;
}

/**
 * The codewords' bits, most significant first, up and down two-module columns from the right
 * (7.7.3), past the function modules.
 */
function placeData(s: Grid, codewords: readonly number[]): void {
  const { size, dark, fixed } = s;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    // The vertical timing pattern is skipped as a whole column.
    if (right === TIMING_LINE) right = TIMING_LINE - 1;
    const upward = ((right + 1) & 2) === 0;
    for (let v = 0; v < size; v++)
      for (let k = 0; k < 2; k++) {
        const c = right - k;
        const r = upward ? size - 1 - v : v;
        if (fixed[r]![c] || i >= codewords.length * BYTE_BITS) continue;
        const codeword = codewords[Math.floor(i / BYTE_BITS)]!;
        dark[r]![c] = ((codeword >>> (BYTE_BITS - 1 - (i % BYTE_BITS))) & 1) === 1;
        i++;
      }
  }
  // Versions 2 to 6 have 7 remainder modules past the last codeword: they stay light (0 bits).
}

const masked = (s: Grid, mask: number): boolean[][] =>
  s.dark.map((row, r) => row.map((d, c) => (s.fixed[r]![c] ? d : d !== MASKS[mask]!(r, c))));

/** Rule 1 on one line: N1 for a run of five modules of one colour, one more per extra module. */
function runPenalty(line: readonly boolean[]): number {
  let score = 0;
  let run = 1;
  for (let i = 1; i <= line.length; i++) {
    if (i < line.length && line[i] === line[i - 1]) {
      run++;
      continue;
    }
    if (run >= RULE.RUN_FROM) score += PENALTY.RUN + (run - RULE.RUN_FROM);
    run = 1;
  }
  return score;
}

/**
 * Rule 3 on one line: N3 for each 1:1:3:1:1 run with four light modules before or after it.
 * Outside the symbol counts as light (it is the quiet zone). ponytail: one module per unit, as
 * segno and zxing count; a scaled run such as 2:2:6:2:2 is not counted.
 */
function finderLikePenalty(line: readonly boolean[]): number {
  const lightBetween = (from: number, to: number) => {
    for (let i = Math.max(0, from); i < Math.min(line.length, to); i++) if (line[i]) return false;
    return true;
  };
  let score = 0;
  for (let i = 0; i + FINDER_LIKE.length <= line.length; i++) {
    if (!FINDER_LIKE.every((d, k) => line[i + k] === d)) continue;
    const end = i + FINDER_LIKE.length;
    if (lightBetween(i - RULE.LIGHT_BESIDE, i) || lightBetween(end, end + RULE.LIGHT_BESIDE)) {
      score += PENALTY.FINDER_LIKE;
      // ponytail: a run that overlaps a counted one is not counted, as segno resumes its search
      // after the run. Counting it too changed the mask on 40 of 5761 random texts; any mask
      // decodes, and matching segno keeps every module comparable with it.
      i += FINDER_LIKE.length - 1;
    }
  }
  return score;
}

/** Rules 1 to 4 (7.8.3, Table 11) on a masked symbol; the lower, the easier to read. */
function penalty(m: readonly boolean[][]): number {
  const size = m.length;
  let score = 0;
  let darkCount = 0;
  for (let i = 0; i < size; i++) {
    const row = m[i]!;
    const col = m.map((r) => r[i]!);
    score += runPenalty(row) + runPenalty(col) + finderLikePenalty(row) + finderLikePenalty(col);
    for (let j = 0; j < size; j++) {
      if (row[j]) darkCount++;
      if (i && j && row[j] === row[j - 1] && row[j] === m[i - 1]![j] && row[j] === m[i - 1]![j - 1])
        score += PENALTY.BLOCK;
    }
  }
  // Rule 4: N4 per full 5% the dark share is away from 50%, as the spec writes it (and segno).
  const darkPercent = (darkCount / (size * size)) * PERCENT;
  score +=
    PENALTY.BALANCE * Math.floor(Math.abs(darkPercent - RULE.SHARE_TARGET) / RULE.SHARE_STEP);
  return score;
}

/**
 * The QR code of `text` (UTF-8, byte mode, level M), as rows of modules: true = dark. No quiet
 * zone. Throws when the text is longer than {@link MAX_BYTES} bytes.
 *
 * ponytail: the masks are scored before the format and version information and the dark module
 * are drawn (those areas count as light), in the order ISO/IEC 18004:2015 7.1 gives the steps, as
 * segno does. Encoders that score the finished symbol (zxing, Nayuki's) can choose another mask
 * for the same text; every mask decodes the same.
 */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = pickVersion(bytes.length);
  const s = functionPatterns(version);
  placeData(s, finalMessage(dataStream(bytes, version), version));
  let best = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < MASKS.length; mask++) {
    const score = penalty(masked(s, mask));
    if (score < bestScore) [best, bestScore] = [mask, score];
  }
  const m = masked(s, best);
  const size = s.size;
  const format = formatBits(best);
  const bit = (value: number, i: number) => ((value >>> i) & 1) === 1;
  for (let i = 0; i < FORMAT.SPLIT; i++) {
    // Bits 0 to 7 down column 8 (skipping the timing row), and right to left along row 8.
    m[pastTiming(i)]![FORMAT_LINE] = bit(format, i);
    m[FORMAT_LINE]![size - 1 - i] = bit(format, i);
  }
  for (let i = FORMAT.SPLIT; i < FORMAT.LENGTH; i++) {
    // Bits 8 to 14 leftwards along row 8 (skipping the timing column), and down column 8.
    m[FORMAT_LINE]![pastTiming(FORMAT.LENGTH - 1 - i)] = bit(format, i);
    m[size - FORMAT.LENGTH + i]![FORMAT_LINE] = bit(format, i);
  }
  m[size - FINDER.CORNER]![FORMAT_LINE] = true; // the dark module, by the bottom-left corner
  if (version >= VERSION_INFO.FROM_VERSION) {
    const info = versionBits(version);
    for (let i = 0; i < VERSION_INFO.LENGTH; i++) {
      const [r, c] = versionInfoModule(size, i);
      m[r]![c] = bit(info, i);
      m[c]![r] = bit(info, i);
    }
  }
  return m;
}

/** `qrMatrix` with the quiet zone around it. */
function withQuietZone(text: string): boolean[][] {
  const m = qrMatrix(text);
  const size = m.length + 2 * QUIET_ZONE;
  return Array.from({ length: size }, (_, r) =>
    Array.from({ length: size }, (_, c) => m[r - QUIET_ZONE]?.[c - QUIET_ZONE] ?? false),
  );
}

/** Half blocks by [top light, bottom light]: a light module is ink, a dark one the background. */
const HALF = { BOTH: '█', TOP: '▀', BOTTOM: '▄', NONE: ' ' } as const;

/**
 * The QR code of `text` for a dark terminal (see the module docblock), quiet zone included: two
 * rows of modules per line, lines joined by `\n`, no newline at the end. The symbol plus its quiet
 * zone has an odd number of rows; the last line's lower half is the terminal's background.
 */
export function qrTerminal(text: string): string {
  const m = withQuietZone(text);
  const lines: string[] = [];
  for (let r = 0; r < m.length; r += 2)
    lines.push(
      m[r]!.map((topDark, c) => {
        const top = !topDark;
        const bottom = r + 1 < m.length && !m[r + 1]![c];
        return top && bottom ? HALF.BOTH : top ? HALF.TOP : bottom ? HALF.BOTTOM : HALF.NONE;
      }).join(''),
    );
  return lines.join('\n');
}

/**
 * The QR code of `text` as an SVG: one unit per module, quiet zone included, a white square under
 * one black path (a rectangle per horizontal run of dark modules). It scales with its box; size it
 * with CSS.
 */
export function qrSvg(text: string): string {
  const m = qrMatrix(text);
  const size = m.length + 2 * QUIET_ZONE;
  let d = '';
  for (const [r, row] of m.entries())
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      const start = c;
      while (row[c + 1]) c++;
      const run = c - start + 1;
      d += `M${start + QUIET_ZONE} ${r + QUIET_ZONE}h${run}v1h-${run}z`;
    }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">` +
    `<rect width="${size}" height="${size}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`
  );
}
