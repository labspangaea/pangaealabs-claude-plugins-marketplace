import { describe, expect, it } from 'bun:test';
import { X509Certificate, createHash } from 'node:crypto';
import { derToRaw } from '../../../plugins/tree-web/skills/tree-web/scripts/passkey';
import {
  MAX_HOST_DAYS,
  isLimitedTo,
  makeAuthority,
  makeHostCert,
  sigToDer,
} from '../../../plugins/tree-web/skills/tree-web/scripts/tls';

/**
 * tls.ts: the certificates it writes, judged by the platform rather than by reading our own bytes
 * back. Bun's TLS checks the chain and the name in a real handshake; node:crypto parses the
 * certificates and checks the signatures. Not in CI (the `./` matters):
 *   bun test ./dev/tree-web-workspace/tests/
 */

const ca = await makeAuthority('tree-web test authority', 'localhost');

/** Serves `tls` on 127.0.0.1 and fetches https://localhost from it, trusting `trust` when given. */
async function handshake(tls: { cert: string; key: string }, trust?: string): Promise<string> {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls,
    fetch: () => new Response('ok'),
  });
  try {
    const res = await fetch(
      `https://localhost:${server.port}/`,
      trust ? { tls: { ca: trust } } : {},
    );
    return await res.text();
  } finally {
    await server.stop(true);
  }
}

describe('a TLS handshake with the host certificate', () => {
  it('succeeds for localhost when the client trusts the authority', async () => {
    expect(await handshake(await makeHostCert(ca, 'localhost'), ca.cert)).toBe('ok');
  });

  it('fails the chain without the authority, and the name for a certificate made for another host', async () => {
    const leaf = await makeHostCert(ca, 'localhost');
    await expect(handshake(leaf)).rejects.toMatchObject({
      code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    });
    const theirs = await makeAuthority('another authority', 'elsewhere.local');
    const other = await makeHostCert(theirs, 'elsewhere.local');
    await expect(handshake(other, theirs.cert)).rejects.toMatchObject({
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
  });

  it('the authority’s key signs for its own host alone: a certificate it signs for another is refused by a client that trusts it (A1 M4)', async () => {
    const mine = await makeAuthority('tree-web', 'my-mac.local');
    const forged = await makeHostCert(mine, 'localhost');
    await expect(handshake(forged, mine.cert)).rejects.toThrow('permitted subtree violation');
    // As openssl reads it: critical name constraints, no authority below it, two years at most.
    const text = Bun.spawnSync(['openssl', 'x509', '-noout', '-text'], {
      stdin: Buffer.from(mine.cert),
    }).stdout.toString();
    expect(text).toContain('CA:TRUE, pathlen:0');
    expect(text).toMatch(/Name Constraints: critical\s+Permitted:\s+DNS:my-mac\.local\s+Excluded:/);
    expect(text).toContain('IP:0.0.0.0/0.0.0.0');
    const { validFromDate, validToDate } = new X509Certificate(mine.cert);
    expect(validToDate.getTime() - validFromDate.getTime()).toBe(730 * 86_400_000);
    expect(isLimitedTo(mine.der, 'my-mac.local')).toBe(true);
    expect(isLimitedTo(mine.der, 'mac.local')).toBe(false);
  });
});

describe('the certificates, as node:crypto reads them', () => {
  it('the authority is a self-signed CA; the host certificate is issued and signed by it for the host lowercased', async () => {
    const root = new X509Certificate(ca.cert);
    const leaf = new X509Certificate((await makeHostCert(ca, 'Tw-Host.Local')).cert);
    expect(root.ca).toBe(true);
    expect(root.verify(root.publicKey)).toBe(true);
    expect(leaf.ca).toBe(false);
    expect(leaf.subjectAltName).toBe('DNS:tw-host.local');
    expect(leaf.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']); // node's keyUsage lists the extended key usage: serverAuth
    expect(leaf.checkIssued(root)).toBeTruthy();
    expect(leaf.verify(root.publicKey)).toBe(true);
    const days = (leaf.validToDate.getTime() - leaf.validFromDate.getTime()) / 86_400_000;
    expect(days).toBe(MAX_HOST_DAYS);
  });

  it('the fingerprint is SHA-256 of the DER, uppercase hex with colons', () => {
    const hex = createHash('sha256').update(ca.der).digest('hex').toUpperCase();
    expect(ca.fingerprint).toBe(hex.match(/../g)?.join(':') ?? '');
    expect(new X509Certificate(ca.cert).fingerprint256).toBe(ca.fingerprint);
  });

  it('writes GeneralizedTime from 2050, and refuses a host certificate longer than Apple allows or a name that is not DNS', async () => {
    const far = new X509Certificate((await makeAuthority('far', 'localhost', 40 * 365)).cert);
    expect(far.validToDate.getUTCFullYear()).toBeGreaterThanOrEqual(2050);
    await expect(makeHostCert(ca, 'localhost', MAX_HOST_DAYS + 1)).rejects.toThrow('validity');
    await expect(makeHostCert(ca, 'my host.local')).rejects.toThrow('not a DNS name');
  });
});

describe('sigToDer', () => {
  it('writes minimal INTEGERs, with a 0x00 before a set high bit, that derToRaw reads back', () => {
    const raw = new Uint8Array(64);
    raw.fill(0x80, 0, 32); // r: high bit set → 0x00 in front, 33 bytes
    raw.fill(0x11, 34); // s: two leading zero bytes → dropped, 30 bytes
    const der = sigToDer(raw);
    expect([...der.subarray(0, 5)]).toEqual([0x30, 2 + 33 + 2 + 30, 0x02, 33, 0x00]);
    expect([...der.subarray(2 + 2 + 33, 2 + 2 + 33 + 2)]).toEqual([0x02, 30]);
    expect(derToRaw(der)).toEqual(raw);
  });
});
