import { describe, expect, it } from 'bun:test';
import { imageStem, letterDigest } from '../../../plugins/tree-web/skills/tree-web/scripts/digest';
import { redactFast } from '../../../plugins/tree-web/skills/tree-web/scripts/guard';

const hex = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
/** A digest as a save writes its `content`. */
const inSave = (digest: string) => JSON.stringify({ assets: [], content: digest }, null, 2);

describe('digests no redaction rule matches', () => {
  it('letterDigest is the sha256 in letters a–p, one for each hex digit', () => {
    const text = 'a save';
    const letters = letterDigest(text);
    expect(letters).toMatch(/^[a-p]{64}$/);
    const back = letters.replace(/[g-p]/g, (c) => String('ghijklmnop'.indexOf(c)));
    expect(back).toBe(hex(text));
  });

  it('the digests the guard cuts in hex stay whole in letters', () => {
    // One that a test run met: `087091173` in it reads as a phone number.
    const met = '5dbd087091173b26d7101e876e2626698c3852f1b084bfa6a2352a7e32a0ccd6';
    expect(redactFast(inSave(met))).toContain('[REDACTED:phone]');
    const texts = Array.from({ length: 20_000 }, (_, i) => `save ${String(i)}`);
    const cut = texts.filter((t) => redactFast(inSave(hex(t))) !== inSave(hex(t)));
    expect(cut.length).toBeGreaterThan(20); // about 1 in 360
    for (const t of texts) {
      const save = inSave(letterDigest(t));
      expect(redactFast(save)).toBe(save);
    }
  });

  it('imageStem is the base32 an image is named by', () => {
    expect(imageStem(new Uint8Array())).toBe(
      '4oymiquy7qobjgx36tejs35zeqt24qpemsnzgtfeswmrw6csxbkq',
    );
    expect(imageStem(Buffer.from('a'))).toMatch(/^[a-z2-7]{52}$/);
  });
});
