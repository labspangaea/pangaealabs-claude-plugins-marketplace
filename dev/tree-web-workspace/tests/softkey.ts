/**
 * A software authenticator for tests: a P-256 key that registers and signs the way a platform
 * authenticator does, DER signature included (WebCrypto signs raw r‖s; real authenticators send
 * DER, so a test signed with WebCrypto alone would pass a verifier that fails on Touch ID).
 * Tests only; tw never imports it.
 */
const RP_ID = 'localhost';
const AUTH_FLAG = { UP: 0x01, UV: 0x04 } as const;
const DER_TAG = { SEQUENCE: 0x30, INTEGER: 0x02 } as const;
const P256_BYTES = 32;
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

/** A DER INTEGER whose first byte has this bit set gets a 0 byte before it, or it reads negative. */
const SIGN_BIT = 0x80;
const CREDENTIAL_ID_BYTES = 16;
/** The flags a platform authenticator sets: a user was present and verified. */
const PRESENT_VERIFIED = AUTH_FLAG.UP | AUTH_FLAG.UV;

/** Raw r‖s (64 bytes) → ASN.1 DER, as an authenticator sends an ES256 signature. */
function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (v: Uint8Array) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i++;
    const body = v.slice(i);
    const pad = (body[0] ?? 0) & SIGN_BIT ? [0] : [];
    return [DER_TAG.INTEGER, body.length + pad.length, ...pad, ...body];
  };
  const seq = [...int(raw.slice(0, P256_BYTES)), ...int(raw.slice(P256_BYTES))];
  return new Uint8Array([DER_TAG.SEQUENCE, seq.length, ...seq]);
}

/** A key for `rpId` (default the local page's, `localhost`; a device's is its LAN host name). */
export async function softKey(rpId = RP_ID) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  const id = b64url(crypto.getRandomValues(new Uint8Array(CREDENTIAL_ID_BYTES)));
  const rpIdHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId)),
  );
  /** rpIdHash, flags (UP 0x01, UV 0x04), a sign count of 0. */
  const authData = (flags = PRESENT_VERIFIED) => new Uint8Array([...rpIdHash, flags, 0, 0, 0, 0]);
  const client = (type: string, challenge: string, origin: string) =>
    new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    id,
    register: (challenge: string, origin: string) => ({
      id,
      clientDataJSON: b64url(client('webauthn.create', challenge, origin)),
      authenticatorData: b64url(authData()),
      spki: b64url(spki),
      alg: -7,
    }),
    async sign(challenge: string, origin: string, flags = PRESENT_VERIFIED) {
      const data = client('webauthn.get', challenge, origin);
      const auth = authData(flags);
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      const signed = new Uint8Array([...auth, ...hash]);
      const raw = new Uint8Array(
        await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, signed),
      );
      return {
        id,
        clientDataJSON: b64url(data),
        authenticatorData: b64url(auth),
        signature: b64url(rawToDer(raw)),
      };
    },
  };
}
