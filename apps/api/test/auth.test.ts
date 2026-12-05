import { Wallet } from 'ethers';
import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config.js';
import { InMemoryAuthStore } from '../src/lib/auth-store.js';
import { redactSensitiveText } from '../src/lib/logger.js';
import { buildServer } from '../src/server.js';

describe('M3 Auth & API Skeleton (PRD §27.1, §32.1)', () => {
  it('issues one-time expiring nonces, verifies wallet signature, sets HttpOnly cookie, and blocks replay/expiry', async () => {
    let currentMs = 1_700_000_000_000;
    const config = loadApiConfig({
      NODE_ENV: 'test',
      ME_EVM_CHAIN_ID: '400',
      SESSION_SECRET: 'test-session-secret-32-characters-long',
    });
    const authStore = new InMemoryAuthStore();
    const app = await buildServer({
      config,
      authStore,
      now: () => new Date(currentMs),
    });

    const wallet = Wallet.createRandom();

    // 1. Request nonce
    const nonceRes = await app.inject({
      method: 'POST',
      url: '/api/auth/nonce',
      payload: { address: wallet.address },
    });
    expect(nonceRes.statusCode).toBe(200);
    const { nonce, message } = nonceRes.json();
    expect(nonce).toBeDefined();
    expect(message).toContain(wallet.address);

    // 2. Wrong signer rejected
    const imposter = Wallet.createRandom();
    const badSig = await imposter.signMessage(message);
    const badVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-signature',
      payload: { address: wallet.address, nonce, signature: badSig },
    });
    expect(badVerify.statusCode).toBe(401);

    // 3. Valid signature succeeds & sets HttpOnly cookie
    const goodSig = await wallet.signMessage(message);
    const okVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-signature',
      payload: { address: wallet.address, nonce, signature: goodSig },
    });
    expect(okVerify.statusCode).toBe(200);
    const setCookieHeader = okVerify.headers['set-cookie'];
    expect(String(setCookieHeader)).toContain('HttpOnly');

    // Extract cookie for /api/auth/me
    const cookieVal = String(setCookieHeader).split(';')[0];
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookieVal },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.address.toLowerCase()).toBe(wallet.address.toLowerCase());

    // 4. Replaying same nonce MUST fail
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-signature',
      payload: { address: wallet.address, nonce, signature: goodSig },
    });
    expect(replayRes.statusCode).toBe(401);

    // 5. Expired nonce MUST fail
    const nonceRes2 = await app.inject({
      method: 'POST',
      url: '/api/auth/nonce',
      payload: { address: wallet.address },
    });
    const body2 = nonceRes2.json();
    const sig2 = await wallet.signMessage(body2.message);
    currentMs += 6 * 60_000; // advance 6 minutes past 5-min TTL
    const expiredRes = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-signature',
      payload: { address: wallet.address, nonce: body2.nonce, signature: sig2 },
    });
    expect(expiredRes.statusCode).toBe(401);

    await app.close();
  });

  it('redacts wallet addresses and DIDs in log output', () => {
    const sample =
      'Login address 0x1234567890abcdef1234567890abcdef12345678 me1dvx5t5652k8546cjdzlqd05k8a0xcstukjc342 did:me:5010874248025';
    const redacted = redactSensitiveText(sample);
    expect(redacted).not.toContain('1234567890abcdef1234567890abcdef');
    expect(redacted).not.toContain('dvx5t5652k8546cjdzlqd05k8a0xcst');
    expect(redacted).not.toContain('5010874248025');
  });
});
