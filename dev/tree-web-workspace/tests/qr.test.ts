import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import {
  MAX_BYTES,
  MAX_VERSION,
  QUIET_ZONE,
  qrMatrix,
  qrSvg,
  qrTerminal,
} from '../../../plugins/tree-web/skills/tree-web/scripts/qr';

/**
 * qr.ts against a reference encoder: every module of `qrMatrix`, mask choice included, equals what
 * segno 1.6.6 (Python) wrote for the same text, and the terminal and SVG forms draw that matrix.
 * Not in CI (the `./` matters):
 *   bun test ./dev/tree-web-workspace/tests/qr.test.ts
 *
 * qr.fixtures.json was made once (segno isn't on every machine, so the test only reads it), per
 * text with
 *   segno.make_qr(text.encode('utf-8'), error='m', boost_error=False, mode='byte')
 * and `encoder.write_padding_bits` patched to pad with `(8 - length % 8) % 8` zero bits: segno
 * writes 8 when the stream already ends on a byte boundary (always, in byte mode after a full
 * terminator), a 0x00 codeword ISO/IEC 18004:2015 7.4.10 doesn't ask for; OpenCV's encoder agrees
 * with the standard and with qr.ts. Before committing, 5761 random texts (versions 1 to 10, with
 * non-ASCII) matched segno the same way, and OpenCV's decoder read 408 of qr.ts's codes back.
 */

interface Fixture {
  case: string;
  text: string;
  version: number;
  mask: number;
  rows: string[];
}

const FIXTURES = (await Bun.file(join(import.meta.dir, 'qr.fixtures.json')).json()) as Fixture[];

const bits = (m: boolean[][]): string[] => m.map((row) => row.map((d) => (d ? '1' : '0')).join(''));
const sizeOf = (version: number) => 17 + 4 * version;

describe('qrMatrix, module for module against segno', () => {
  it.each(FIXTURES.map((f) => [f.case, f] as const))('%s', (_, f) => {
    const m = bits(qrMatrix(f.text));
    expect(m.length).toBe(sizeOf(f.version));
    expect(m).toEqual(f.rows);
  });

  it('the fixtures use each of the 8 masks', () => {
    expect([...new Set(FIXTURES.map((f) => f.mask))].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('qrMatrix, version and length', () => {
  /** Level M's byte-mode capacity per version (ISO/IEC 18004:2015 Table 7). */
  const CAPACITY = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213];

  it('picks the smallest version that holds the text, at each version’s last byte and the next', () => {
    for (const [i, bytes] of CAPACITY.entries()) {
      expect(qrMatrix('a'.repeat(bytes)).length).toBe(sizeOf(i + 1));
      if (i + 1 < MAX_VERSION) expect(qrMatrix('a'.repeat(bytes + 1)).length).toBe(sizeOf(i + 2));
    }
    expect(CAPACITY.at(-1)).toBe(MAX_BYTES);
  });

  it('throws past 213 bytes, counted as UTF-8 rather than in characters', () => {
    expect(() => qrMatrix('x'.repeat(MAX_BYTES + 1))).toThrow(
      'the text is 214 bytes as UTF-8; a QR code here holds at most 213 (version 10, level M)',
    );
    expect(() => qrMatrix('é'.repeat(107))).toThrow('214 bytes');
    expect(qrMatrix('é'.repeat(106)).length).toBe(sizeOf(MAX_VERSION));
  });
});

describe('qrTerminal and qrSvg draw the matrix with its quiet zone', () => {
  const url = FIXTURES.find((f) => f.text.includes('/pair#'))!.text;
  const m = qrMatrix(url);
  const n = m.length + 2 * QUIET_ZONE;
  /** The matrix with the quiet zone, true = dark. */
  const framed = Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, c) => m[r - QUIET_ZONE]?.[c - QUIET_ZONE] ?? false),
  );

  it('the terminal: light modules as blocks, dark as spaces, two rows a line', () => {
    const lines = qrTerminal(url).split('\n');
    expect(lines.length).toBe(Math.ceil(n / 2));
    expect(lines.every((l) => [...l].length === n)).toBe(true);
    expect(lines[0]).toBe('█'.repeat(n));
    // n is odd: the last line's lower half is the terminal's own (dark) background.
    expect(lines.at(-1)).toMatch(/^[▀ ]+$/);
    const LIGHT = {
      '█': [true, true],
      '▀': [true, false],
      '▄': [false, true],
      ' ': [false, false],
    };
    const drawn: boolean[][] = [];
    for (const line of lines) {
      const halves = [...line].map((ch) => LIGHT[ch as keyof typeof LIGHT]);
      drawn.push(
        halves.map(([top]) => !top),
        halves.map(([, bottom]) => !bottom),
      );
    }
    expect(drawn.slice(0, n)).toEqual(framed);
  });

  it('the SVG: a viewBox of the code and its quiet zone, a white square, one path of dark runs', () => {
    const svg = qrSvg(url);
    expect(svg).toStartWith(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">`,
    );
    expect(svg).toContain(`<rect width="${n}" height="${n}" fill="#fff"/>`);
    expect(svg.match(/<path /g)?.length).toBe(1);
    const d = /<path fill="#000" d="([^"]*)"\/><\/svg>$/.exec(svg)![1]!;
    const drawn = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
    for (const [, x, y, w, back] of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
      expect(back).toBe(w);
      for (let c = Number(x); c < Number(x) + Number(w); c++) drawn[Number(y)]![c] = true;
    }
    expect(d.replace(/M\d+ \d+h\d+v1h-\d+z/g, '')).toBe('');
    expect(drawn).toEqual(framed);
  });
});
