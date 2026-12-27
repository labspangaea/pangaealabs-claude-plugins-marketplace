import { describe, expect, it } from 'bun:test';
import {
  b64url,
  derToRaw,
  fromB64url,
  newChallenge,
  verifyAssertion,
  verifyRegistration,
  type Passkey,
} from '../../../plugins/tree-web/skills/tree-web/scripts/passkey';
import { rawToDer, softKey } from './softkey';

/**
 * passkey.ts: registration and approval checks, on a real assertion (recorded 27 Nov 2026 from
 * Playwright's Chromium with a CDP virtual authenticator, ctap2, internal, user-verifying, on
 * http://localhost:4399: a throwaway key, nobody's passkey) and on a software key that signs in
 * DER like an authenticator. Not in CI (the `./` matters):
 *   bun test ./dev/tree-web-workspace/tests/
 */

const RECORDED = {
  origin: 'http://localhost:4399',
  passkey: {
    id: '6Z61-_Mvsu7Yg4buzJvBa1Rv1oXJKhDYbtaTd3_Unk8',
    spki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEP8UqEErVz4zB8svYCZJI2N64Id0ssQf7IqNenuNEdMlYcf2QjTs6y6o4ZUz9B76HC2BnShQALwU--cPKS5DvVw',
    alg: -7,
    created: '2026-11-27T06:55:00.000Z',
  } satisfies Passkey,
  challenge: 'D6qVgZC96LNc7ZCmYIlPP7FMXwu0wRDLCa_eGMwSwns',
  assertion: {
    id: '6Z61-_Mvsu7Yg4buzJvBa1Rv1oXJKhDYbtaTd3_Unk8',
    clientDataJSON:
      'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0IiwiY2hhbGxlbmdlIjoiRDZxVmdaQzk2TE5jN1pDbVlJbFBQN0ZNWHd1MHdSRExDYV9lR013U3ducyIsIm9yaWdpbiI6Imh0dHA6Ly9sb2NhbGhvc3Q6NDM5OSIsImNyb3NzT3JpZ2luIjpmYWxzZX0',
    authenticatorData: ['SZYN5YgOjGh0NBcPZHZgW4_', 'krrmihjLHmVzzuoMdl2MFAAAAAg'].join(''),
    signature:
      'MEQCIFtc-0mds2klrti35plpQeWvPXuoIJIbfWchZ42eSgFqAiAqej9xsIzMDz4n4iP8FP930I1dWxwLbvWdOpDVpCHnzg',
  },
};
const ORIGIN = 'http://localhost:4317';

describe('verifyAssertion', () => {
  it('accepts a real authenticator’s approval (DER signature, UP and UV set, sign count 2)', async () => {
    await verifyAssertion(RECORDED.passkey, RECORDED.assertion, {
      challenge: RECORDED.challenge,
      origin: RECORDED.origin,
    });
  });

  it('refuses another challenge, another origin and another passkey', async () => {
    const expected = { challenge: RECORDED.challenge, origin: RECORDED.origin };
    await expect(
      verifyAssertion(RECORDED.passkey, RECORDED.assertion, {
        ...expected,
        challenge: newChallenge(),
      }),
    ).rejects.toThrow('not this request');
    await expect(
      verifyAssertion(RECORDED.passkey, RECORDED.assertion, { ...expected, origin: ORIGIN }),
    ).rejects.toThrow('signed for http://localhost:4399');
    await expect(
      verifyAssertion({ ...RECORDED.passkey, id: 'b3RoZXI' }, RECORDED.assertion, expected),
    ).rejects.toThrow('another passkey');
  });

  it('refuses a tampered signature or authenticator data, and one without user verification', async () => {
    const expected = { challenge: RECORDED.challenge, origin: RECORDED.origin };
    const sig = fromB64url(RECORDED.assertion.signature, 's');
    sig[10] = (sig[10] ?? 0) ^ 1;
    await expect(
      verifyAssertion(
        RECORDED.passkey,
        { ...RECORDED.assertion, signature: b64url(sig) },
        expected,
      ),
    ).rejects.toThrow('does not match');
    const auth = fromB64url(RECORDED.assertion.authenticatorData, 'a');
    auth[36] = 9; // the sign count: covered by the signature
    await expect(
      verifyAssertion(
        RECORDED.passkey,
        { ...RECORDED.assertion, authenticatorData: b64url(auth) },
        expected,
      ),
    ).rejects.toThrow('does not match');
    const key = await softKey();
    const passkey = await verifyRegistration(key.register('c1', ORIGIN), {
      challenge: 'c1',
      origin: ORIGIN,
    });
    const presentOnly = await key.sign('c2', ORIGIN, 0x01);
    await expect(
      verifyAssertion(passkey, presentOnly, { challenge: 'c2', origin: ORIGIN }),
    ).rejects.toThrow('no user verification');
    await verifyAssertion(passkey, await key.sign('c3', ORIGIN), {
      challenge: 'c3',
      origin: ORIGIN,
    });
  });

  it('checks the rpIdHash against the RP ID given (localhost unless given): a device’s key for its host name', async () => {
    const host = 'my-mac.local';
    const origin = `https://${host}:4318`;
    const device = await softKey(host);
    const passkey = await verifyRegistration(device.register('r', origin), {
      challenge: 'r',
      origin,
      rpId: host,
    });
    await expect(
      verifyRegistration(device.register('r', origin), { challenge: 'r', origin }),
    ).rejects.toThrow('not signed for localhost');
    const signed = await device.sign('c', origin);
    await verifyAssertion(passkey, signed, { challenge: 'c', origin, rpId: host });
    await expect(verifyAssertion(passkey, signed, { challenge: 'c', origin })).rejects.toThrow(
      'not signed for localhost',
    );
    const local = await softKey();
    const localKey = { ...passkey, id: local.id, spki: local.register('x', origin).spki };
    await expect(
      verifyAssertion(localKey, await local.sign('c', origin), {
        challenge: 'c',
        origin,
        rpId: host,
      }),
    ).rejects.toThrow(`not signed for ${host}`);
  });

  it('refuses a raw (non-DER) signature instead of guessing its format', async () => {
    const der = fromB64url(RECORDED.assertion.signature, 's');
    const raw = derToRaw(der);
    expect(raw).toHaveLength(64);
    expect(rawToDer(raw)).toEqual(der);
    await expect(
      verifyAssertion(
        RECORDED.passkey,
        { ...RECORDED.assertion, signature: b64url(raw) },
        {
          challenge: RECORDED.challenge,
          origin: RECORDED.origin,
        },
      ),
    ).rejects.toThrow('not DER');
  });
});

describe('verifyRegistration', () => {
  it('keeps a P-256 key registered for this challenge and origin, user verified', async () => {
    const key = await softKey();
    const passkey = await verifyRegistration(key.register('ch', ORIGIN), {
      challenge: 'ch',
      origin: ORIGIN,
    });
    expect(passkey).toMatchObject({ id: key.id, alg: -7 });
    expect(passkey.spki.length).toBeGreaterThan(80);
  });

  it('refuses another challenge or origin, a get instead of a create, and another algorithm', async () => {
    const key = await softKey();
    const reg = key.register('ch', ORIGIN);
    await expect(verifyRegistration(reg, { challenge: 'other', origin: ORIGIN })).rejects.toThrow(
      'challenge',
    );
    await expect(
      verifyRegistration(reg, { challenge: 'ch', origin: 'http://127.0.0.1:4317' }),
    ).rejects.toThrow('signed for');
    await expect(
      verifyRegistration({ ...reg, alg: -257 }, { challenge: 'ch', origin: ORIGIN }),
    ).rejects.toThrow('only ES256');
    const asGet = await key.sign('ch', ORIGIN);
    await expect(
      verifyRegistration(
        { ...reg, clientDataJSON: asGet.clientDataJSON },
        { challenge: 'ch', origin: ORIGIN },
      ),
    ).rejects.toThrow('webauthn.get, not webauthn.create');
    await expect(
      verifyRegistration(
        { ...reg, spki: b64url(new Uint8Array([1, 2, 3])) },
        { challenge: 'ch', origin: ORIGIN },
      ),
    ).rejects.toThrow('not a P-256 key');
  });
});
