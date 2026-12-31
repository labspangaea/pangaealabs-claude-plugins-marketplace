/**
 * An image's type by its bytes, and a screenshot as the session keeps it. Both parts need them: the
 * agent part makes a screenshot smaller before it sends it, the app trusts only the bytes that came.
 */

export type ImageKind = 'png' | 'jpg' | 'gif' | 'webp';

/** What each image type starts with (its magic number). A WebP is `RIFF`, its size, then `WEBP`. */
const SIGNATURE = {
  png: Buffer.from('89504e470d0a1a0a', 'hex'),
  jpg: Buffer.from('ffd8ff', 'hex'),
  gif87a: Buffer.from('GIF87a'),
  gif89a: Buffer.from('GIF89a'),
  riff: Buffer.from('RIFF'),
  webp: Buffer.from('WEBP'),
};
/** Where a WebP's `WEBP` starts: after `RIFF` and the 4-byte size. */
const WEBP_AT = 8;

/** The image type of `bytes`, from its magic number (never its name or a header); null when not one. */
export function imageKind(bytes: Uint8Array): ImageKind | null {
  const at = (i: number, v: Uint8Array) => v.every((x, j) => bytes[i + j] === x);
  if (at(0, SIGNATURE.png)) return 'png';
  if (at(0, SIGNATURE.jpg)) return 'jpg';
  if (at(0, SIGNATURE.gif87a) || at(0, SIGNATURE.gif89a)) return 'gif';
  if (at(0, SIGNATURE.riff) && at(WEBP_AT, SIGNATURE.webp)) return 'webp';
  return null;
}

/**
 * A screenshot as the session keeps it: a PNG as a lossless WebP, every pixel the
 * same at about a third of the size (364 real ones: 176 MB as PNG, 59 MB; 174 MB resized to 1600 px
 * as PNG). As it was when that is no smaller, when it is no PNG (a JPEG only grows), and when Bun
 * can't encode it, such as one longer than WebP's 16383 px.
 */
export async function smallerShot(bytes: Uint8Array): Promise<Uint8Array> {
  if (imageKind(bytes) !== 'png') return bytes;
  try {
    const webp = await new Bun.Image(bytes).webp({ lossless: true }).bytes();
    return webp.length < bytes.length ? webp : bytes;
  } catch {
    return bytes;
  }
}
