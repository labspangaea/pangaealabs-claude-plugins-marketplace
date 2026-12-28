/**
 * Digests spelled so that no redaction rule of the guard takes a part of one for a secret or a
 * number: a hex digest can hold a digit run that reads as a NIK or a phone number, and then the
 * guard cuts it.
 */

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const BYTE_BITS = 8;
/** Bits per base32 character, and the mask of one character's index into B32. */
const B32_BITS = 5;
const B32_MASK = 31;
/** What base32 keeps of its bit buffer: 16 bits, enough for the at most 12 still pending. */
const B32_BUFFER = 0xffff;

function base32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = ((value << BYTE_BITS) | b) & B32_BUFFER;
    bits += BYTE_BITS;
    while (bits >= B32_BITS) {
      out += B32[(value >>> (bits - B32_BITS)) & B32_MASK] ?? '';
      bits -= B32_BITS;
    }
  }
  if (bits > 0) out += B32[(value << (B32_BITS - bits)) & B32_MASK] ?? '';
  return out;
}

const sha256 = (data: string | Uint8Array) => new Bun.CryptoHasher('sha256').update(data);

/** What hex's digits 0–9 are in `letterDigest`; its a–f stay. */
const DIGITS_AS = 'ghijklmnop';

/**
 * A text's sha256 in letters a–p alone. No redaction rule can match in it: a NIK, an NPWP and a
 * phone number need digits, and a secret's fixed shape a digit, a capital or a sign. In hex, about
 * 1 in 360 has a run that reads as a phone number (5dbd087091173b…).
 */
export const letterDigest = (text: string) =>
  sha256(text)
    .digest('hex')
    .replace(/\d/g, (d) => DIGITS_AS.charAt(Number(d)));

/** What a session image is named, before its type (wire.ts ASSET_NAME): its bytes' sha256, in base32. */
export const imageStem = (bytes: Uint8Array) => base32(sha256(bytes).digest());
