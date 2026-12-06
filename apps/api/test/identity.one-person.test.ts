import { Wallet, type HDNodeWallet } from 'ethers';
import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { verifiedMeIdAdapter } from './helpers.js';

/**
 * "One person = one entry": two wallets that verify to the same ME ID must count as one participant
 * for lottery registration, FastPass queue slots and the per-person purchase limit (maxPerUser).
 */

type App = Awaited<ReturnType<typeof buildServer>>;

async function loginWith(app: App, wallet: HDNodeWallet): Promise<string> {
  const n = await app.inject({ method: 'POST', url: '/api/auth/nonce', payload: { address: wallet.address } });
  const { nonce, message } = n.json();
  const signature = await wallet.signMessage(message);
  const v = await app.inject({
    method: 'POST',
    url: '/api/auth/verify-signature',
    payload: { address: wallet.address, nonce, signature },
  });
  expect(v.statusCode).toBe(200);
  return String(v.headers['set-cookie']).split(';')[0];
}

async function createPublishedEvent(
  app: App,
  organizerCookie: string,
  payload: Record<string, unknown>
): Promise<{ eventId: string; ticketTypeId: string }> {
  const ev = await app.inject({
    method: 'POST',
    url: '/api/events',
    headers: { cookie: organizerCookie },
    payload: {
      description: 'one person one entry',
      venue: 'Test Hall',
      eventDate: '2026-12-25T12:00:00Z',
      ...payload,
    },
  });
  expect(ev.statusCode).toBe(201);
  const eventId = ev.json().id as string;
  const pub = await app.inject({ method: 'POST', url: `/api/events/${eventId}/publish`, headers: { cookie: organizerCookie } });
  expect(pub.statusCode).toBeLessThan(300);
  return { eventId, ticketTypeId: ev.json().ticketTypes[0].id as string };
}

describe('One ME ID = one participant across wallets', () => {
  const organizer = Wallet.createRandom();
  const walletA = Wallet.createRandom();
  const walletB = Wallet.createRandom();
  const stranger = Wallet.createRandom();

  async function setup() {
    // walletA and walletB are two wallets of the same person (same ME ID); stranger has their own ME ID.
    const app = await buildServer({
      config: loadApiConfig({ NODE_ENV: 'test' }),
      identityAdapter: verifiedMeIdAdapter({ [walletA.address]: 'person-1', [walletB.address]: 'person-1' }),
    });
    return {
      app,
      orgCookie: await loginWith(app, organizer),
      cookieA: await loginWith(app, walletA),
      cookieB: await loginWith(app, walletB),
      cookieStranger: await loginWith(app, stranger),
    };
  }

  it('lottery: the second wallet of the same ME ID cannot register again', async () => {
    const { app, orgCookie, cookieA, cookieB, cookieStranger } = await setup();
    const { eventId } = await createPublishedEvent(app, orgCookie, {
      title: 'One Entry Lottery',
      allocationMode: 'LUCKYDRAW',
      ticketTypes: [{ name: 'GA', price: '10', totalQuantity: 5, maxPerUser: 1, fastPassQuota: 0, lotteryQuota: 5 }],
    });
    const init = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/init`,
      headers: { cookie: orgCookie },
      payload: { secretSeed: 'one_person_secret_seed_0001', winnerQuota: 1, waitlistQuota: 1, expectedBeaconRound: 123 },
    });
    expect(init.statusCode).toBe(201);

    const regA = await app.inject({ method: 'POST', url: `/api/events/${eventId}/lottery/register`, headers: { cookie: cookieA } });
    expect(regA.statusCode).toBe(201);

    const regB = await app.inject({ method: 'POST', url: `/api/events/${eventId}/lottery/register`, headers: { cookie: cookieB } });
    expect(regB.statusCode).toBe(409);
    expect(regB.json().error).toBe('DUPLICATE_REGISTRATION');

    // Wallet B sees the entry made by wallet A as its own (same participantKey).
    const statusB = await app.inject({ method: 'GET', url: `/api/events/${eventId}/lottery`, headers: { cookie: cookieB } });
    expect(statusB.json().myRegistered).toBe(true);
    expect(statusB.json().myParticipantKey).toBe(regA.json().participantKey);

    // A different person can still register, so the rejection above is not a blanket refusal.
    const regStranger = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/register`,
      headers: { cookie: cookieStranger },
    });
    expect(regStranger.statusCode).toBe(201);
    expect(regStranger.json().participantKey).not.toBe(regA.json().participantKey);
    expect(regStranger.json().count).toBe(2);

    await app.close();
  });

  it('FastPass: one queue slot and one shared maxPerUser across both wallets', async () => {
    const { app, orgCookie, cookieA, cookieB, cookieStranger } = await setup();
    const { eventId, ticketTypeId } = await createPublishedEvent(app, orgCookie, {
      title: 'One Entry FastPass',
      allocationMode: 'FASTPASS',
      ticketTypes: [{ name: 'GA', price: '10', totalQuantity: 10, maxPerUser: 2, fastPassQuota: 10, lotteryQuota: 0 }],
    });

    const qA = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/queue`,
      headers: { cookie: cookieA },
      payload: { quantity: 1 },
    });
    expect(qA.statusCode).toBe(200);
    expect(qA.json().record.status).toBe('RESERVED');

    const qB = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/queue`,
      headers: { cookie: cookieB },
      payload: { quantity: 1 },
    });
    expect(qB.statusCode).toBe(409);
    expect(qB.json().error).toBe('DUPLICATE_PARTICIPANT');

    const qStranger = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/queue`,
      headers: { cookie: cookieStranger },
      payload: { quantity: 1 },
    });
    expect(qStranger.statusCode).toBe(200);

    // Wallet A orders 1 ticket; wallet B (same person) shares the slot and the limit of 2.
    const order = (cookie: string, quantity: number, key: string) =>
      app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie, 'idempotency-key': key },
        payload: { eventId, ticketTypeId, quantity, unitPriceCents: 1000 },
      });

    const oA = await order(cookieA, 1, 'one-person-a-1');
    expect(oA.statusCode).toBe(201);

    const oB2 = await order(cookieB, 2, 'one-person-b-2');
    expect(oB2.statusCode).toBe(409);
    expect(oB2.json().error).toBe('MAX_PER_USER_EXCEEDED');
    expect(oB2.json().alreadyHeld).toBe(1);

    const oB1 = await order(cookieB, 1, 'one-person-b-1');
    expect(oB1.statusCode).toBe(201);

    const oA3 = await order(cookieA, 1, 'one-person-a-3');
    expect(oA3.statusCode).toBe(409);
    expect(oA3.json().error).toBe('MAX_PER_USER_EXCEEDED');
    expect(oA3.json().alreadyHeld).toBe(2);

    await app.close();
  });

  it('events without requireMeId: verifying later does not give the same wallet a second entry', async () => {
    const { app, orgCookie, cookieA } = await setup();
    const { eventId } = await createPublishedEvent(app, orgCookie, {
      title: 'Open Lottery',
      allocationMode: 'LUCKYDRAW',
      requireMeId: false,
      ticketTypes: [{ name: 'GA', price: '10', totalQuantity: 5, maxPerUser: 1, fastPassQuota: 0, lotteryQuota: 5 }],
    });
    await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/init`,
      headers: { cookie: orgCookie },
      payload: { secretSeed: 'open_lottery_secret_seed_01', winnerQuota: 1, waitlistQuota: 0, expectedBeaconRound: 456 },
    });

    // Registers before any ME ID check (requireMeId=false needs none) ...
    const first = await app.inject({ method: 'POST', url: `/api/events/${eventId}/lottery/register`, headers: { cookie: cookieA } });
    expect(first.statusCode).toBe(201);

    // ... then verifies the ME ID of the same wallet and tries again.
    const verify = await app.inject({
      method: 'POST',
      url: '/api/identity/me-id/verify',
      headers: { cookie: cookieA },
      payload: { address: walletA.address },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json().boundToSession).toBe(true);

    const second = await app.inject({ method: 'POST', url: `/api/events/${eventId}/lottery/register`, headers: { cookie: cookieA } });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe('DUPLICATE_REGISTRATION');

    const status = await app.inject({ method: 'GET', url: `/api/events/${eventId}/lottery`, headers: { cookie: cookieA } });
    expect(status.json().myRegistered).toBe(true);
    expect(status.json().myParticipantKey).toBe(first.json().participantKey);

    await app.close();
  });
});
