/**
 * Passkeys for approving outward actions on the page (WebAuthn; ES256 only; WebCrypto, and Joi
 * for the shape of what arrives). The local page registers one platform passkey (Touch ID, or the Mac password where
 * Touch ID isn't available) on `http://localhost:<port>`, and each paired phone its own on its LAN
 * origin `https://<host>.local:<lan port>` (RP ID `<host>.local`); each signs approvals with its
 * own: the challenge is a hash of the whole text shown (tw.ts `signedText`), so the signature
 * approves that text, in that request, and nothing else.
 *
 *   const key = await verifyRegistration(reg, { challenge, origin, rpId });   // once
 *   await verifyAssertion(key, assertion, { challenge, origin, rpId });       // each approval; throws
 *
 * `rpId` defaults to `localhost`, the local page's.
 *
 * What it proves: a person with this passkey (on this Mac, or on that phone) approved this
 * request. What it can't: a process running as that person can rewrite `passkeys.json` (tw ask
 * snapshots it when it asks), and an agent that ignores approvals can act without one. The guard
 * and the terminal stay the backstop.
 */
import Joi from './vendor/joi';
import { isObject } from './narrow';
import { TEXT } from './shape';

/**
 * The local page's WebAuthn relying party: it is served on http://localhost (an IP address can't
 * be one). A paired device's is its LAN host name, given as `Expected.rpId`.
 */
export const RP_ID = 'localhost';
/** COSE ES256 (ECDSA P-256 with SHA-256), the one algorithm asked for and accepted. */
export const ES256 = -7;

export interface Passkey {
  /** The credential id, base64url. */
  id: string;
  /** Its public key, SubjectPublicKeyInfo DER as base64url (the page's `response.getPublicKey()`). */
  spki: string;
  alg: typeof ES256;
  created: string;
}

/** The keys of one `passkeys.json` entry; tw.ts adds where it was set up (`StoredPasskey`). */
export const PASSKEY_KEYS = {
  id: TEXT.required(),
  spki: TEXT.required(),
  alg: Joi.valid(ES256).required(),
  created: TEXT.required(),
};

/** What the page sends after `navigator.credentials.create`, each binary field base64url. */
export interface Registration {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  spki: string;
  alg: number;
}

export const REGISTRATION_SCHEMA = Joi.object<Registration>({
  id: TEXT.required(),
  clientDataJSON: TEXT.required(),
  authenticatorData: TEXT.required(),
  spki: TEXT.required(),
  alg: Joi.number().required(),
});

/** What the page sends after `navigator.credentials.get`, each field base64url. */
export interface Assertion {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export const ASSERTION_SCHEMA = Joi.object<Assertion>({
  id: TEXT.required(),
  clientDataJSON: TEXT.required(),
  authenticatorData: TEXT.required(),
  signature: TEXT.required(),
});

export interface Expected {
  /** The challenge, base64url, as the server made it. */
  challenge: string;
  /** `http://localhost:<port>` (the local page), or `https://<host>:<lan port>` (a paired device). */
  origin: string;
  /** The relying party the authenticator data must name (its rpIdHash): `RP_ID` unless given. */
  rpId?: string | undefined;
}

export const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const B64URL = /^[A-Za-z0-9_-]*$/;
export function fromB64url(text: string, what: string): Uint8Array<ArrayBuffer> {
  if (typeof text !== 'string' || !B64URL.test(text)) throw new Error(`${what} is not base64url`);
  return new Uint8Array(Buffer.from(text, 'base64url'));
}

const CHALLENGE_BYTES = 32;
/** 32 random bytes, base64url: a challenge for one registration or one approval. */
export const newChallenge = (): string =>
  b64url(crypto.getRandomValues(new Uint8Array(CHALLENGE_BYTES)));

/** A SHA-256 digest, in bytes. */
export const SHA256_BYTES = 32;

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

/** The client data's checks: the ceremony's type, this challenge, this origin, not cross-origin. */
function clientData(raw: Uint8Array, type: string, expected: Expected): void {
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new Error('the client data is not JSON');
  }
  if (!isObject(data)) throw new Error('the client data is not a JSON object');
  if (data.type !== type) throw new Error(`the client data is ${String(data.type)}, not ${type}`);
  if (data.challenge !== expected.challenge) throw new Error('the challenge is not this request’s');
  if (data.origin !== expected.origin)
    throw new Error(`signed for ${String(data.origin)}, not ${expected.origin}`);
  if (data.crossOrigin === true) throw new Error('signed in a cross-origin frame');
}

/**
 * The authenticator data: the rpIdHash (SHA-256 of RP_ID), one byte of flags, a 4-byte sign
 * count, then any attested credential data.
 */
const AUTH_FLAGS_AT = SHA256_BYTES;
const SIGN_COUNT_BYTES = 4;
const AUTH_DATA_MIN_BYTES = AUTH_FLAGS_AT + 1 + SIGN_COUNT_BYTES;
/** The authenticator data's flags: a user was present (UP), and verified (UV). */
export const AUTH_FLAG = { UP: 0x01, UV: 0x04 } as const;

/** The authenticator data's checks: the rpIdHash is `rpId`'s, and a person was present and verified. */
async function authData(raw: Uint8Array<ArrayBuffer>, rpId: string): Promise<void> {
  if (raw.length < AUTH_DATA_MIN_BYTES) throw new Error('the authenticator data is too short');
  const want = await sha256(new TextEncoder().encode(rpId));
  if (!want.every((b, i) => raw[i] === b)) throw new Error(`not signed for ${rpId}`);
  const flags = raw[AUTH_FLAGS_AT] ?? 0;
  if (!(flags & AUTH_FLAG.UP)) throw new Error('no user presence (UP)');
  if (!(flags & AUTH_FLAG.UV))
    throw new Error('no user verification (UV): Touch ID or the password');
}

const importKey = (spki: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);

const NOT_DER = 'the signature is not DER';
/** The ASN.1 DER tags of an ES256 signature: SEQUENCE { INTEGER r, INTEGER s }. */
export const DER_TAG = { SEQUENCE: 0x30, INTEGER: 0x02 } as const;
/** Bytes of a P-256 integer (r or s); a raw signature is r‖s. */
export const P256_BYTES = 32;

/**
 * An ES256 signature as authenticators make it (ASN.1 DER: SEQUENCE { INTEGER r, INTEGER s }) →
 * the raw r‖s (64 bytes) WebCrypto verifies. A raw signature passed here is refused, not guessed.
 */
export function derToRaw(der: Uint8Array): Uint8Array<ArrayBuffer> {
  if (der[0] !== DER_TAG.SEQUENCE || der[1] !== der.length - 2) throw new Error(NOT_DER);
  let i = 2;
  const int = (): Uint8Array => {
    if (der[i] !== DER_TAG.INTEGER) throw new Error(NOT_DER);
    const len = der[i + 1] ?? 0;
    let v = der.slice(i + 2, i + 2 + len);
    i += 2 + len;
    while (v.length > P256_BYTES && v[0] === 0) v = v.slice(1);
    if (v.length > P256_BYTES || !v.length) throw new Error('the signature is not P-256');
    const out = new Uint8Array(P256_BYTES);
    out.set(v, P256_BYTES - v.length);
    return out;
  };
  const r = int();
  const s = int();
  if (i !== der.length) throw new Error(NOT_DER);
  const raw = new Uint8Array(2 * P256_BYTES);
  raw.set(r, 0);
  raw.set(s, P256_BYTES);
  return raw;
}

/** A new passkey from the page's registration; throws when any check fails. */
export async function verifyRegistration(reg: Registration, expected: Expected): Promise<Passkey> {
  if (reg.alg !== ES256) throw new Error('only ES256 passkeys are accepted');
  clientData(fromB64url(reg.clientDataJSON, 'clientDataJSON'), 'webauthn.create', expected);
  await authData(fromB64url(reg.authenticatorData, 'authenticatorData'), expected.rpId ?? RP_ID);
  const spki = fromB64url(reg.spki, 'spki');
  try {
    await importKey(spki);
  } catch {
    throw new Error('the public key is not a P-256 key');
  }
  if (!reg.id || !B64URL.test(reg.id)) throw new Error('the credential id is not base64url');
  return { id: reg.id, spki: reg.spki, alg: ES256, created: new Date().toISOString() };
}

/**
 * Checks an approval: this passkey, the client data (type, this challenge, this origin), the
 * authenticator data (the expected RP ID, present, verified) and the signature over both. The sign count
 * is not checked: synced passkeys always report 0, and the one-time challenge stops a replay.
 * Throws with the reason when any check fails.
 */
export async function verifyAssertion(
  passkey: Passkey,
  a: Assertion,
  expected: Expected,
): Promise<void> {
  if (a.id !== passkey.id) throw new Error('signed with another passkey');
  const client = fromB64url(a.clientDataJSON, 'clientDataJSON');
  const auth = fromB64url(a.authenticatorData, 'authenticatorData');
  clientData(client, 'webauthn.get', expected);
  await authData(auth, expected.rpId ?? RP_ID);
  const signed = new Uint8Array(auth.length + SHA256_BYTES);
  signed.set(auth, 0);
  signed.set(await sha256(client), auth.length);
  const key = await importKey(fromB64url(passkey.spki, 'spki'));
  const raw = derToRaw(fromB64url(a.signature, 'signature'));
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw, signed);
  if (!ok) throw new Error('the signature does not match');
}
