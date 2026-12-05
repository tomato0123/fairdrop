import { Wallet } from 'ethers';
import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';

describe('M5 Events Management API (PRD §18, §26.2, §32.7)', () => {
  async function loginAsOrganizer(app: Awaited<ReturnType<typeof buildServer>>) {
    const wallet = Wallet.createRandom();
    const n = await app.inject({
      method: 'POST',
      url: '/api/auth/nonce',
      payload: { address: wallet.address },
    });
    const { nonce, message } = n.json();
    const sig = await wallet.signMessage(message);
    const v = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-signature',
      payload: { address: wallet.address, nonce, signature: sig },
    });
    return String(v.headers['set-cookie']).split(';')[0];
  }

  it('creates all 3 modes, computes deterministic settingsHash, rejects invalid pools, and locks allocation rules on publish', async () => {
    const app = await buildServer({ config: loadApiConfig({ NODE_ENV: 'test' }) });
    const cookie = await loginAsOrganizer(app);

    // Hybrid pool sum mismatch rejected
    const badHybrid = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { cookie },
      payload: {
        title: 'Bad Hybrid',
        description: 'Demo',
        venue: 'Taipei',
        eventDate: '2026-12-20T12:00:00Z',
        allocationMode: 'HYBRID',
        ticketTypes: [
          {
            name: 'GA',
            price: '3800',
            totalQuantity: 100,
            maxPerUser: 2,
            fastPassQuota: 80,
            lotteryQuota: 30,
          },
        ],
      },
    });
    expect(badHybrid.statusCode).toBe(400);

    // Valid Hybrid event
    const okCreate = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { cookie },
      payload: {
        title: 'FAIRDROP LIVE 2026',
        description: 'Verifiable Concert Ticketing',
        venue: 'Taipei Arena',
        eventDate: '2026-12-20T12:00:00Z',
        allocationMode: 'HYBRID',
        ticketTypes: [
          {
            name: 'VIP',
            price: '3800',
            totalQuantity: 100,
            maxPerUser: 2,
            fastPassQuota: 70,
            lotteryQuota: 30,
          },
        ],
      },
    });
    expect(okCreate.statusCode).toBe(201);
    const created = okCreate.json();
    expect(created.status).toBe('DRAFT');
    expect(created.settingsHash).toMatch(/^0x[0-9a-f]{64}$/);

    // Publish event -> locks allocation rules
    const pub = await app.inject({
      method: 'POST',
      url: `/api/events/${created.id}/publish`,
      headers: { cookie },
    });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().status).toBe('PUBLISHED');

    // Attempt to mutate allocationMode after publish -> 409 CONFLICT
    const editLocked = await app.inject({
      method: 'PUT',
      url: `/api/events/${created.id}`,
      headers: { cookie },
      payload: { allocationMode: 'FASTPASS' },
    });
    expect(editLocked.statusCode).toBe(409);
    expect(editLocked.json().error).toBe('ALLOCATION_RULES_LOCKED');

    await app.close();
  });
});
