/**
 * A certificate authority and host certificates for tw's LAN listener, made in-process: ECDSA
 * P-256 keys from WebCrypto and a small DER writer for X.509 v3 (no openssl, no dependency, so the
 * same on macOS, Linux and Windows).
 *
 *   const ca = await makeAuthority('tree-web on my Mac', 'my-mac.local');    // the phone trusts ca.cert
 *   const tls = await makeHostCert(ca, 'My-Mac.local');      // Bun.serve({ tls, … })
 *
 * The certificates carry what iOS 18.7 Safari accepted in the spike (4 Dec 2026): the
 * authority self-signed, basicConstraints CA:TRUE and keyUsage keyCertSign + cRLSign (both
 * critical), a subjectKeyIdentifier (its path length of 0 and its name constraints, critical too,
 * came after the spike); the host certificate signed by it, basicConstraints CA:FALSE
 * and keyUsage digitalSignature (both critical), extendedKeyUsage serverAuth, the host lowercased
 * (as browsers send it) as its one DNS name, and both key identifiers.
 *
 * What it proves: a client that trusts the authority accepts the host certificate for that one
 * name (tls.test.ts checks it through a real TLS handshake and node:crypto's parser), and the
 * authority's name constraints refuse what its key signs for any other name or for an IP address.
 * What it can't: a device that ignores the constraints of an authority its user installed trusts
 * whatever the key signs. Nothing revokes a certificate: removing the authority from the device is
 * the only undo.
 */

import { MS_PER_SECOND, SECONDS_PER_DAY, SECONDS_PER_HOUR } from './wire';

/** Apple's longest validity for a TLS server certificate is 398 days; one less, to be safe. */
export const MAX_HOST_DAYS = 397;

export interface Authority {
  /** The certificate, PEM. */
  cert: string;
  /** Its private key, PKCS#8 PEM. */
  key: string;
  /** The certificate, DER (what a device downloads). */
  der: Uint8Array;
  /** SHA-256 of `der`, uppercase hex with colons, to compare with the device's before trusting. */
  fingerprint: string;
}

/** The object identifiers written (RFC 5280; RFC 5758 for the signature, RFC 5480 for the key). */
const OID = {
  ECDSA_WITH_SHA256: '1.2.840.10045.4.3.2',
  COMMON_NAME: '2.5.4.3',
  SUBJECT_KEY_ID: '2.5.29.14',
  KEY_USAGE: '2.5.29.15',
  SUBJECT_ALT_NAME: '2.5.29.17',
  BASIC_CONSTRAINTS: '2.5.29.19',
  NAME_CONSTRAINTS: '2.5.29.30',
  AUTHORITY_KEY_ID: '2.5.29.35',
  EXT_KEY_USAGE: '2.5.29.37',
  SERVER_AUTH: '1.3.6.1.5.5.7.3.1',
} as const;

/**
 * DER tags (X.690 8.1.2, identifier octets: class, constructed bit, number; the universal numbers
 * as X.680 Table 1 assigns them): the universal ones written, and the context tags X.509 uses.
 */
const TAG = {
  BOOLEAN: 0x01,
  INTEGER: 0x02,
  BIT_STRING: 0x03,
  OCTET_STRING: 0x04,
  OID: 0x06,
  UTF8_STRING: 0x0c,
  UTC_TIME: 0x17,
  GENERALIZED_TIME: 0x18,
  SEQUENCE: 0x30,
  SET: 0x31,
  /** [0] EXPLICIT: the TBS certificate's version. */
  VERSION: 0xa0,
  /** [3] EXPLICIT: the TBS certificate's extensions. */
  EXTENSIONS: 0xa3,
  /** [0] IMPLICIT: authorityKeyIdentifier's keyIdentifier. */
  KEY_ID: 0x80,
  /** [2] IMPLICIT: a GeneralName's dNSName. */
  DNS_NAME: 0x82,
  /** [7] IMPLICIT: a GeneralName's iPAddress. */
  IP_ADDRESS: 0x87,
  /** [0] and [1] IMPLICIT: nameConstraints' permittedSubtrees and excludedSubtrees. */
  PERMITTED: 0xa0,
  EXCLUDED: 0xa1,
} as const;

/** keyUsage bits within the BIT STRING's first byte (bit 0, digitalSignature, is the high bit). */
const KEY_USAGE = { DIGITAL_SIGNATURE: 0x80, KEY_CERT_SIGN: 0x04, CRL_SIGN: 0x02 } as const;

const PEM = { CERT: 'CERTIFICATE', KEY: 'PRIVATE KEY' } as const;
const X509_V3 = 2;
const DAY_MS = SECONDS_PER_DAY * MS_PER_SECOND;
/** notBefore is set back this much, so a device whose clock runs a little behind still accepts. */
const BACKDATE_MS = SECONDS_PER_HOUR * MS_PER_SECOND;
/** An authority's validity unless given: two years of 365 days, then the phones install a new one. */
const AUTHORITY_DAYS = 730;
const IP_BYTES = { V4: 4, V6: 16 } as const;
/** Every IPv4 and every IPv6 address, as an address and a mask of zeros (RFC 5280 4.2.1.10). */
const ALL_IPS = [IP_BYTES.V4, IP_BYTES.V6].map((n) => new Uint8Array(2 * n));
/** A serial number's random bytes: a positive INTEGER within RFC 5280 4.1.2.2's 20 octets. */
const SERIAL_BYTES = 16;
/**
 * Set in the serial's first byte, below its cleared sign bit: no leading 0x00 to drop, so every
 * serial is SERIAL_BYTES long.
 */
const SERIAL_LEAD_BIT = 0x40;
/** Bytes of a P-256 integer (r or s), as passkey.ts's P256_BYTES; a raw signature is r‖s. */
const P256_BYTES = 32;
/** The fingerprint's base: two hex digits a byte. */
const HEX = 16;
const EC = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;
/** Lowercase DNS labels joined by dots. */
const DNS = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

type Bytes = Uint8Array<ArrayBuffer>;

// --- The DER writer ---------------------------------------------------------------------------

/**
 * A DER length (X.690 8.1.3, definite, in as few bytes as it takes): below SHORT_BELOW one byte
 * (short form, 8.1.3.4); else LONG_FORM | the count of the bytes that follow (read back through
 * COUNT_MASK), then the length in base BASE, most significant byte first (long form, 8.1.3.5).
 */
const LENGTH = {
  SHORT_BELOW: 0x80,
  LONG_FORM: 0x80,
  COUNT_MASK: 0x7f,
  BASE: 256,
  LOW_BYTE: 0xff,
} as const;

/** An INTEGER's sign bit, the high bit of its first byte (X.690 8.3.3: two's complement). */
const SIGN_BIT = 0x80;

/**
 * An OBJECT IDENTIFIER's subidentifiers (X.690 8.19): the first two arcs as one,
 * FIRST_ARC_FACTOR·a + b (8.19.4); each in base 128, GROUP_BITS (GROUP_MASK) a byte, MORE set on
 * every byte but the last (8.19.2).
 */
const OID_ARC = { FIRST_ARC_FACTOR: 40, GROUP_BITS: 7, GROUP_MASK: 0x7f, MORE: 0x80 } as const;

/** A BIT STRING's first byte counts the unused bits of its last byte: 0 to 7 (X.690 8.6.2.2). */
const MAX_UNUSED_BITS = 7;

/** A DER BOOLEAN's TRUE: one byte, all eight bits set (X.690 11.1). */
const TRUE_BYTE = 0xff;

/** RFC 5280 4.1.2.5: a validity date through 2049 is a UTCTime, from this year a GeneralizedTime. */
const GENERALIZED_TIME_FROM_YEAR = 2050;
/** `toISOString()` up to the second: 'YYYY-MM-DDTHH:MM:SS', this many characters. */
const ISO_TO_SECOND = 19;

function concat(parts: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** One element: tag, length (short form below 128, else long form: LENGTH), contents. */
function tlv(tag: number, ...contents: Uint8Array[]): Bytes {
  const body = concat(contents);
  const len: number[] = [];
  for (let n = body.length; n > 0; n = Math.floor(n / LENGTH.BASE))
    len.unshift(n & LENGTH.LOW_BYTE);
  const head =
    body.length < LENGTH.SHORT_BELOW ? [body.length] : [LENGTH.LONG_FORM | len.length, ...len];
  return concat([Uint8Array.of(tag, ...head), body]);
}

const seq = (...items: Uint8Array[]) => tlv(TAG.SEQUENCE, ...items);
const utf8 = (text: string) => new TextEncoder().encode(text);

/** An INTEGER from unsigned big-endian bytes: minimal, with a 0x00 in front of a set high bit. */
function int(unsigned: Uint8Array): Bytes {
  let i = 0;
  while (i < unsigned.length - 1 && unsigned[i] === 0) i++;
  const body = unsigned.subarray(i);
  return (body[0] ?? 0) & SIGN_BIT
    ? tlv(TAG.INTEGER, Uint8Array.of(0), body)
    : tlv(TAG.INTEGER, body);
}

/** An OBJECT IDENTIFIER from its dotted form; each arc after the second in base 128. */
function oid(dotted: string): Bytes {
  const [a = 0, b = 0, ...rest] = dotted.split('.').map(Number);
  // ponytail: the first two arcs share one byte, true of every OID above (40·a + b < 128).
  const out = [OID_ARC.FIRST_ARC_FACTOR * a + b];
  for (const arc of rest) {
    const groups = [arc & OID_ARC.GROUP_MASK];
    for (let n = arc >>> OID_ARC.GROUP_BITS; n > 0; n >>>= OID_ARC.GROUP_BITS)
      groups.unshift((n & OID_ARC.GROUP_MASK) | OID_ARC.MORE);
    out.push(...groups);
  }
  return tlv(TAG.OID, Uint8Array.from(out));
}

/** keyUsage as DER wants a named-bit BIT STRING: trailing zero bits dropped, counted as unused. */
function usage(bits: number): Bytes {
  // ponytail: one byte, which holds every usage written here (decipherOnly would need a second).
  let unused = 0;
  while (unused < MAX_UNUSED_BITS && !((bits >> unused) & 1)) unused++;
  return tlv(TAG.BIT_STRING, Uint8Array.of(unused, bits));
}

/** RFC 5280 4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050; UTC, to the second. */
function time(at: Date): Bytes {
  const digits = `${at.toISOString().slice(0, ISO_TO_SECOND).replace(/\D/g, '')}Z`; // YYYYMMDDHHMMSSZ
  return at.getUTCFullYear() < GENERALIZED_TIME_FROM_YEAR
    ? tlv(TAG.UTC_TIME, utf8(digits.slice(2)))
    : tlv(TAG.GENERALIZED_TIME, utf8(digits));
}

/** A Name of one relative name: CN = `cn`, a UTF8String. */
const commonName = (cn: string) =>
  seq(tlv(TAG.SET, seq(oid(OID.COMMON_NAME), tlv(TAG.UTF8_STRING, utf8(cn)))));

const TRUE = tlv(TAG.BOOLEAN, Uint8Array.of(TRUE_BYTE));

/** Extension ::= SEQUENCE { extnID, critical BOOLEAN DEFAULT FALSE (absent if false), extnValue }. */
const extension = (id: string, critical: boolean, value: Uint8Array) =>
  seq(oid(id), ...(critical ? [TRUE] : []), tlv(TAG.OCTET_STRING, value));

/** AlgorithmIdentifier for ecdsa-with-SHA256; RFC 5758 says its parameters are absent. */
const ECDSA_SHA256 = seq(oid(OID.ECDSA_WITH_SHA256));

/**
 * WebCrypto's ECDSA signature (IEEE P1363: r‖s, 32 bytes each on P-256) → the Ecdsa-Sig-Value
 * X.509 carries: SEQUENCE { INTEGER r, INTEGER s }. passkey.ts's `derToRaw` is its inverse.
 */
export function sigToDer(raw: Uint8Array): Bytes {
  if (raw.length !== 2 * P256_BYTES) throw new Error('not a P-256 signature (r‖s, 64 bytes)');
  return seq(int(raw.subarray(0, P256_BYTES)), int(raw.subarray(P256_BYTES)));
}

// --- The DER reader (the authority's subject and key, for the host certificate) ----------------

interface Element {
  tag: number;
  /** Where the element starts (its tag). */
  at: number;
  /** Where its contents start. */
  start: number;
  end: number;
}

/**
 * The element at `at`. ponytail: meant for certificates this module wrote; an overrun throws,
 * nothing more is checked.
 */
function read(der: Uint8Array, at: number): Element {
  const tag = der[at];
  let len = der[at + 1];
  if (tag === undefined || len === undefined) throw new Error('the certificate is cut short');
  let start = at + 2;
  if (len & LENGTH.LONG_FORM) {
    const n = len & LENGTH.COUNT_MASK;
    len = 0;
    for (let k = 0; k < n; k++) len = len * LENGTH.BASE + (der[start++] ?? NaN);
  }
  const end = start + len;
  if (!(end <= der.length)) throw new Error('the certificate is cut short');
  return { tag, at, start, end };
}

function children(der: Uint8Array, parent: Element): Element[] {
  const out: Element[] = [];
  for (let at = parent.start; at < parent.end;) {
    const child = read(der, at);
    out.push(child);
    at = child.end;
  }
  return out;
}

/** RFC 5280 4.2.1.2 method 1: SHA-1 of the subjectPublicKey BIT STRING's bits (the EC point). */
async function keyId(spki: Uint8Array): Promise<Bytes> {
  const bits = children(spki, read(spki, 0))[1];
  if (bits?.tag !== TAG.BIT_STRING) throw new Error('not a SubjectPublicKeyInfo');
  return new Uint8Array(await crypto.subtle.digest('SHA-1', spki.slice(bits.start + 1, bits.end)));
}

/**
 * From the authority's certificate: its subject, byte for byte (the host certificate's issuer), and
 * its key identifier. ponytail: recomputed from its key by method 1, as makeAuthority writes it,
 * rather than read from its subjectKeyIdentifier.
 */
async function issuerOf(der: Uint8Array): Promise<{ name: Bytes; keyId: Bytes }> {
  const tbs = children(der, read(der, 0))[0];
  const fields = tbs ? children(der, tbs) : [];
  const [version, , , , , subject, spki] = fields;
  if (version?.tag !== TAG.VERSION || !subject || !spki)
    throw new Error('the authority is not an X.509 v3 certificate');
  return {
    name: der.slice(subject.at, subject.end),
    keyId: await keyId(der.slice(spki.at, spki.end)),
  };
}

// --- PEM and keys ------------------------------------------------------------------------------

function pem(label: string, der: Uint8Array): string {
  const lines =
    Buffer.from(der)
      .toString('base64')
      .match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

function fromPem(text: string, label: string): Bytes {
  const body = new RegExp(
    `-----BEGIN ${label}-----([A-Za-z0-9+/=\\s]+)-----END ${label}-----`,
  ).exec(text)?.[1];
  if (!body) throw new Error(`not a PEM ${label.toLowerCase()}`);
  return new Uint8Array(Buffer.from(body.replace(/\s+/g, ''), 'base64'));
}

const newKeyPair = () => crypto.subtle.generateKey(EC, true, ['sign', 'verify']);
const spkiOf = async (key: CryptoKey) => new Uint8Array(await crypto.subtle.exportKey('spki', key));
const pkcs8Pem = async (key: CryptoKey) =>
  pem(PEM.KEY, new Uint8Array(await crypto.subtle.exportKey('pkcs8', key)));

async function fingerprintOf(der: Bytes): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', der));
  return [...hash].map((b) => b.toString(HEX).padStart(2, '0').toUpperCase()).join(':');
}

function checkDays(days: number, max = Infinity): void {
  if (!Number.isInteger(days) || days < 1 || days > max)
    throw new Error(`validity must be 1 to ${max} whole days, not ${days}`);
}

// --- The certificates --------------------------------------------------------------------------

/** The authority may sign for `host` (and names under it), and for no other name or IP address. */
const nameConstraints = (host: string) =>
  extension(
    OID.NAME_CONSTRAINTS,
    true,
    seq(
      tlv(TAG.PERMITTED, seq(tlv(TAG.DNS_NAME, utf8(dnsName(host))))),
      tlv(TAG.EXCLUDED, ...ALL_IPS.map((ip) => seq(tlv(TAG.IP_ADDRESS, ip)))),
    ),
  );

/** Whether authority `der`, one this module made, can sign for `host` alone. */
export const isLimitedTo = (der: Uint8Array, host: string): boolean =>
  Buffer.from(der).includes(nameConstraints(host));

/** `host` lowercased, as browsers send it; throws for what isn't plain ASCII DNS labels. */
function dnsName(host: string): string {
  const name = host.toLowerCase();
  if (!DNS.test(name)) throw new Error(`${JSON.stringify(host)} is not a DNS name`);
  return name;
}

interface Fields {
  issuer: Uint8Array;
  subject: Uint8Array;
  spki: Uint8Array;
  days: number;
  extensions: Uint8Array[];
}

/** The certificate: TBSCertificate, the algorithm, and `signer`'s signature over the former. */
async function certificate(f: Fields, signer: CryptoKey): Promise<Bytes> {
  const serial = crypto.getRandomValues(new Uint8Array(SERIAL_BYTES));
  // positive, and never shortened to fewer bytes
  serial[0] = ((serial[0] ?? 0) & ~SIGN_BIT) | SERIAL_LEAD_BIT;
  const from = new Date(Math.floor((Date.now() - BACKDATE_MS) / MS_PER_SECOND) * MS_PER_SECOND);
  const to = new Date(from.getTime() + f.days * DAY_MS);
  const tbs = seq(
    tlv(TAG.VERSION, int(Uint8Array.of(X509_V3))),
    int(serial),
    ECDSA_SHA256,
    f.issuer,
    seq(time(from), time(to)),
    f.subject,
    f.spki,
    tlv(TAG.EXTENSIONS, seq(...f.extensions)),
  );
  const raw = new Uint8Array(await crypto.subtle.sign(SIGN, signer, tbs));
  return seq(tbs, ECDSA_SHA256, tlv(TAG.BIT_STRING, Uint8Array.of(0), sigToDer(raw)));
}

/**
 * A new self-signed authority named `name` for `host`'s certificates alone, valid `days`
 * (AUTHORITY_DAYS unless given) from now (an hour back, for skew).
 */
export async function makeAuthority(
  name: string,
  host: string,
  days = AUTHORITY_DAYS,
): Promise<Authority> {
  checkDays(days);
  const pair = await newKeyPair();
  const spki = await spkiOf(pair.publicKey);
  const subject = commonName(name);
  const der = await certificate(
    {
      issuer: subject,
      subject,
      spki,
      days,
      extensions: [
        extension(OID.BASIC_CONSTRAINTS, true, seq(TRUE, int(Uint8Array.of(0)))), // pathlen 0
        extension(OID.KEY_USAGE, true, usage(KEY_USAGE.KEY_CERT_SIGN | KEY_USAGE.CRL_SIGN)),
        extension(OID.SUBJECT_KEY_ID, false, tlv(TAG.OCTET_STRING, await keyId(spki))),
        nameConstraints(host),
      ],
    },
    pair.privateKey,
  );
  return {
    cert: pem(PEM.CERT, der),
    key: await pkcs8Pem(pair.privateKey),
    der,
    fingerprint: await fingerprintOf(der),
  };
}

/**
 * A TLS server certificate for `host` (lowercased, as browsers send it), signed by `ca`, and its
 * new key, both PEM: what `Bun.serve({ tls: { cert, key } })` takes. `ca` needs only its PEMs, so
 * an authority read back from disk works. Throws for a name that isn't plain ASCII DNS labels, or
 * a validity over MAX_HOST_DAYS.
 */
export async function makeHostCert(
  ca: Pick<Authority, 'cert' | 'key'>,
  host: string,
  days = MAX_HOST_DAYS,
): Promise<{ cert: string; key: string }> {
  checkDays(days, MAX_HOST_DAYS);
  const name = dnsName(host);
  const issuer = await issuerOf(fromPem(ca.cert, PEM.CERT));
  const signer = await crypto.subtle.importKey('pkcs8', fromPem(ca.key, PEM.KEY), EC, false, [
    'sign',
  ]);
  const pair = await newKeyPair();
  const spki = await spkiOf(pair.publicKey);
  const der = await certificate(
    {
      issuer: issuer.name,
      subject: commonName(name),
      spki,
      days,
      extensions: [
        extension(OID.BASIC_CONSTRAINTS, true, seq()), // cA DEFAULT FALSE: an empty SEQUENCE
        extension(OID.KEY_USAGE, true, usage(KEY_USAGE.DIGITAL_SIGNATURE)),
        extension(OID.EXT_KEY_USAGE, false, seq(oid(OID.SERVER_AUTH))),
        extension(OID.SUBJECT_ALT_NAME, false, seq(tlv(TAG.DNS_NAME, utf8(name)))),
        extension(OID.SUBJECT_KEY_ID, false, tlv(TAG.OCTET_STRING, await keyId(spki))),
        extension(OID.AUTHORITY_KEY_ID, false, seq(tlv(TAG.KEY_ID, issuer.keyId))),
      ],
    },
    signer,
  );
  return { cert: pem(PEM.CERT, der), key: await pkcs8Pem(pair.privateKey) };
}
