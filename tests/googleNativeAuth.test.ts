import assert from 'node:assert/strict';
import test from 'node:test';
import {OAuth2Client} from 'google-auth-library';
import {formatNativeAuthError} from '../src/lib/googlePopup.ts';
import {
  GoogleNativeVerifyError,
  verifyGoogleNativeIdToken,
} from '../src/server/googleOAuth.ts';

function mockVerifyIdToken(
  payload: Record<string, unknown> | null,
  throwError?: Error,
): () => void {
  const original = OAuth2Client.prototype.verifyIdToken;
  OAuth2Client.prototype.verifyIdToken = (async () => {
    if (throwError) {
      throw throwError;
    }
    return {
      getPayload: () => payload,
    };
  }) as unknown as typeof original;

  return () => {
    OAuth2Client.prototype.verifyIdToken = original;
  };
}

test('formatNativeAuthError appends stage and errorCode tags safely', () => {
  assert.equal(
    formatNativeAuthError('تعذر الاتصال', 'backend_verify', 'AUDIENCE_MISMATCH'),
    'تعذر الاتصال [backend_verify:AUDIENCE_MISMATCH]',
  );
  assert.equal(
    formatNativeAuthError('تعذر الاتصال', 'credential_manager', ''),
    'تعذر الاتصال [credential_manager]',
  );
  assert.equal(formatNativeAuthError('  '), 'تعذر إتمام المصادقة عبر Google');
});

test('verifyGoogleNativeIdToken rejects mismatched audience with AUDIENCE_MISMATCH', async () => {
  const restore = mockVerifyIdToken({
    aud: 'other-client.apps.googleusercontent.com',
    iss: 'https://accounts.google.com',
    exp: Math.floor(Date.now() / 1000) + 300,
    nonce: 'nonce-123',
    sub: 'google-sub-1',
    email: 'User@Example.com',
    email_verified: true,
  });

  try {
    await assert.rejects(
      verifyGoogleNativeIdToken({
        idToken: 'fake.jwt.token',
        clientId: 'expected-client.apps.googleusercontent.com',
        expectedNonce: 'nonce-123',
      }),
      (err: unknown) =>
        err instanceof GoogleNativeVerifyError &&
        err.code === 'AUDIENCE_MISMATCH',
    );
  } finally {
    restore();
  }
});

test('verifyGoogleNativeIdToken rejects mismatched nonce with NONCE_MISMATCH', async () => {
  const restore = mockVerifyIdToken({
    aud: 'expected-client.apps.googleusercontent.com',
    iss: 'https://accounts.google.com',
    exp: Math.floor(Date.now() / 1000) + 300,
    nonce: 'wrong-nonce',
    sub: 'google-sub-1',
    email: 'user@example.com',
    email_verified: true,
  });

  try {
    await assert.rejects(
      verifyGoogleNativeIdToken({
        idToken: 'fake.jwt.token',
        clientId: 'expected-client.apps.googleusercontent.com',
        expectedNonce: 'expected-nonce',
      }),
      (err: unknown) =>
        err instanceof GoogleNativeVerifyError &&
        err.code === 'NONCE_MISMATCH',
    );
  } finally {
    restore();
  }
});

test('verifyGoogleNativeIdToken classifies expired tokens as ID_TOKEN_EXPIRED', async () => {
  const restore = mockVerifyIdToken(
    null,
    new Error('Token used too late, 1700000000 > 1699999000'),
  );

  try {
    await assert.rejects(
      verifyGoogleNativeIdToken({
        idToken: 'fake.jwt.token',
        clientId: 'expected-client.apps.googleusercontent.com',
      }),
      (err: unknown) =>
        err instanceof GoogleNativeVerifyError &&
        err.code === 'ID_TOKEN_EXPIRED',
    );
  } finally {
    restore();
  }
});

test('verifyGoogleNativeIdToken normalizes email and returns verified profile', async () => {
  const restore = mockVerifyIdToken({
    aud: 'expected-client.apps.googleusercontent.com',
    iss: 'accounts.google.com',
    exp: Math.floor(Date.now() / 1000) + 300,
    nonce: 'nonce-ok',
    sub: '  10987654321  ',
    email: '  Customer@Gmail.COM ',
    email_verified: true,
    name: '  Nexin User ',
  });

  try {
    const profile = await verifyGoogleNativeIdToken({
      idToken: 'fake.jwt.token',
      clientId: 'expected-client.apps.googleusercontent.com',
      expectedNonce: 'nonce-ok',
    });

    assert.deepEqual(profile, {
      sub: '10987654321',
      email: 'customer@gmail.com',
      name: 'Nexin User',
    });
  } finally {
    restore();
  }
});
