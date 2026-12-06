import { Wallet } from 'ethers';
import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { verifiedMeIdAdapter } from './helpers.js';

type App = Awaited<ReturnType<typeof buildServer>>;

const MIN = 60_000;

async function login(app: App): Promise<string> {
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

async function createEvent(
  app: App,
  cookie: string,
  zone: { total: number; maxPerUser?: number }
): Promise<{ eventId: string; ticketTypeId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/events',
    headers: { cookie },
    payload: {
      title: 'Venue Exception Test Concert',
      description: 'PRD v2.1 venue queue and exception handling',
      venue: 'Taipei Arena (Demo)',
      eventDate: '2026-12-31T12:00:00Z',
      allocationMode: 'FASTPASS',
      ticketTypes: [
        {
          name: 'Zone A',
          price: '1000',
          totalQuantity: zone.total,
          maxPerUser: zone.maxPerUser ?? 1,
          fastPassQuota: zone.total,
          lotteryQuota: 0,
        },
      ],
    },
  });
  expect(res.statusCode).toBe(201);
  const eventId = res.json().id as string;
  const ticketTypeId = res.json().ticketTypes[0].id as string;
  await app.inject({ method: 'POST', url: `/api/events/${eventId}/publish`, headers: { cookie } });
  return { eventId, ticketTypeId };
}

let idemCounter = 0;
function join(app: App, eventId: string, cookie: string, stageInWaitingRoom = false) {
  return app.inject({
    method: 'POST',
    url: `/api/events/${eventId}/queue`,
    headers: { cookie, 'idempotency-key': `idem-${++idemCounter}` },
    payload: { quantity: 1, stageInWaitingRoom },
  });
}

async function queueView(app: App, eventId: string, cookie: string) {
  const r = await app.inject({
    method: 'GET',
    url: `/api/events/${eventId}/queue/status`,
    headers: { cookie },
  });
  return r.json().publicView;
}

async function venue(app: App, eventId: string, cookie: string) {
  const r = await app.inject({ method: 'GET', url: `/api/events/${eventId}/venue`, headers: { cookie } });
  return r.json();
}

function lockSeats(
  app: App,
  cookie: string,
  eventId: string,
  ticketTypeId: string,
  seatIds: string[]
) {
  return app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: { cookie },
    payload: {
      eventId,
      ticketTypeId,
      seatIds,
      quantity: seatIds.length,
      unitPriceCents: 100000,
    },
  });
}

function seatStatus(snap: any, seatId: string): string {
  return snap.seats.find((s: any) => s.seatId === seatId)?.status;
}

describe('PRD v2.1 venue ticketing: seat selection, queue and exception handling', () => {
  it('exposes venue zones, labels the map as Demo, and hides raw queue sequence from buyers', async () => {
    const app = await buildServer({ config: loadApiConfig({ NODE_ENV: 'test' }), identityAdapter: verifiedMeIdAdapter() });
    const a = await login(app);
    const { eventId } = await createEvent(app, a, { total: 4 });

    const snap = await venue(app, eventId, a);
    expect(snap.zones).toHaveLength(1);
    expect(snap.zones[0].totalSeats).toBe(4);
    expect(snap.zones[0].availableCount).toBe(4);
    expect(snap.disclaimer).toContain('Demo');
    expect(snap.seats.every((s: any) => s.status === 'AVAILABLE')).toBe(true);

    await join(app, eventId, a);
    const view = await queueView(app, eventId, a);
    expect(view.status).toBe('RESERVED');
    expect(view).not.toHaveProperty('sequence');
    await app.close();
  });

  it('locks seats atomically, then voluntary cancel releases the seat and promotes the waitlist', async () => {
    const app = await buildServer({ config: loadApiConfig({ NODE_ENV: 'test' }), identityAdapter: verifiedMeIdAdapter() });
    const [a, b, c] = [await login(app), await login(app), await login(app)];
    const { eventId, ticketTypeId } = await createEvent(app, a, { total: 2 });

    expect((await join(app, eventId, a)).json().record.status).toBe('RESERVED');
    expect((await join(app, eventId, b)).json().record.status).toBe('RESERVED');
    expect((await join(app, eventId, c)).json().record.status).toBe('WAITLISTED');

    const lockA = await lockSeats(app, a, eventId, ticketTypeId, ['A-01']);
    expect(lockA.statusCode).toBe(201);
    expect(lockA.json().seatIds).toEqual(['A-01']);
    expect(lockA.json().status).toBe('PENDING');
    expect(seatStatus(await venue(app, eventId, a), 'A-01')).toBe('RESERVED');

    // another buyer cannot take the same seat
    const lockB = await lockSeats(app, b, eventId, ticketTypeId, ['A-01']);
    expect(lockB.statusCode).toBe(409);
    expect(lockB.json().error).toBe('SEAT_NOT_AVAILABLE');

    // voluntary cancel -> seat back to AVAILABLE, waitlist #1 promoted, audit log written
    const cancel = await app.inject({
      method: 'POST',
      url: `/api/orders/${lockA.json().id}/cancel`,
      headers: { cookie: a },
      payload: {},
    });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().status).toBe('CANCELLED');
    expect(cancel.json().promotedWaitlist).toBe(true);

    const after = await venue(app, eventId, a);
    expect(seatStatus(after, 'A-01')).toBe('AVAILABLE');
    expect(after.releaseLogs[0].reason).toBe('USER_CANCELLED_ORDER');
    expect(after.releaseLogs[0].seatIds).toEqual(['A-01']);
    expect((await queueView(app, eventId, c)).status).toBe('PURCHASE_AVAILABLE');

    // promoted buyer takes the freed seat and pays -> SOLD
    const lockC = await lockSeats(app, c, eventId, ticketTypeId, ['A-01']);
    expect(lockC.statusCode).toBe(201);
    const pay = await app.inject({
      method: 'POST',
      url: `/api/orders/${lockC.json().id}/mock-payment`,
      headers: { cookie: c },
      payload: { outcome: 'SUCCESS' },
    });
    expect(pay.statusCode).toBe(200);
    expect(seatStatus(await venue(app, eventId, c), 'A-01')).toBe('SOLD');
    await app.close();
  });

  it('only one of two concurrent buyers wins the same seat', async () => {
    const app = await buildServer({ config: loadApiConfig({ NODE_ENV: 'test' }), identityAdapter: verifiedMeIdAdapter() });
    const [a, b] = [await login(app), await login(app)];
    const { eventId, ticketTypeId } = await createEvent(app, a, { total: 2 });
    await join(app, eventId, a);
    await join(app, eventId, b);

    const [ra, rb] = await Promise.all([
      lockSeats(app, a, eventId, ticketTypeId, ['A-02']),
      lockSeats(app, b, eventId, ticketTypeId, ['A-02']),
    ]);
    expect([ra.statusCode, rb.statusCode].sort()).toEqual([201, 409]);
    await app.close();
  });

  it('voluntary leave from the waiting room cancels the queue entry immediately', async () => {
    const app = await buildServer({ config: loadApiConfig({ NODE_ENV: 'test' }), identityAdapter: verifiedMeIdAdapter() });
    const a = await login(app);
    const { eventId } = await createEvent(app, a, { total: 2 });

    expect((await join(app, eventId, a, true)).json().record.status).toBe('WAITING');
    const leave = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/queue/leave`,
      headers: { cookie: a },
      payload: {},
    });
    expect(leave.statusCode).toBe(200);
    expect(leave.json().status).toBe('CANCELLED');
    expect((await queueView(app, eventId, a)).status).toBe('CANCELLED');

    const snap = await venue(app, eventId, a);
    expect(snap.releaseLogs[0].reason).toBe('USER_LEFT_QUEUE');

    // leaving does not lock the user out: they can queue again
    expect((await join(app, eventId, a)).statusCode).toBe(200);
    await app.close();
  });

  it('disconnect within the grace period recovers the queue; beyond it becomes ABANDONED', async () => {
    let t = Date.now();
    const app = await buildServer({
      config: loadApiConfig({ NODE_ENV: 'test' }),
      identityAdapter: verifiedMeIdAdapter(),
      now: () => new Date(t),
    });
    const a = await login(app);
    const { eventId } = await createEvent(app, a, { total: 2 });

    expect((await join(app, eventId, a, true)).json().record.status).toBe('WAITING');

    // 22s of silence: past the 15s heartbeat timeout but inside the 35s grace window
    t += 22_000;
    const grace = await queueView(app, eventId, a);
    expect(grace.status).toBe('WAITING');
    expect(grace.connectionHealth).toBe('GRACE_PERIOD_RECOVERABLE');
    expect(grace.remainingGraceSec).toBeGreaterThan(0);

    const hb = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/queue/heartbeat`,
      headers: { cookie: a },
      payload: {},
    });
    expect(hb.statusCode).toBe(200);
    expect(hb.json().recoveredFromGrace).toBe(true);
    expect((await queueView(app, eventId, a)).connectionHealth).toBe('CONNECTED');

    // 40s of silence: beyond the grace window -> ABANDONED by backend sweep
    t += 40_000;
    const lost = await queueView(app, eventId, a);
    expect(lost.status).toBe('ABANDONED');
    expect(lost.connectionHealth).toBe('ABANDONED');

    const late = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/queue/heartbeat`,
      headers: { cookie: a },
      payload: {},
    });
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('QUEUE_TERMINATED');

    const snap = await venue(app, eventId, a);
    expect(snap.releaseLogs.some((l: any) => l.reason === 'QUEUE_HEARTBEAT_ABANDONED')).toBe(true);

    // an abandoned user may rejoin
    expect((await join(app, eventId, a)).statusCode).toBe(200);
    await app.close();
  });

  it('a reserved seat survives disconnect, but an unpaid order expires and promotes the waitlist', async () => {
    let t = Date.now();
    const app = await buildServer({
      config: loadApiConfig({ NODE_ENV: 'test' }),
      identityAdapter: verifiedMeIdAdapter(),
      now: () => new Date(t),
    });
    const [a, b, c] = [await login(app), await login(app), await login(app)];
    const { eventId, ticketTypeId } = await createEvent(app, a, { total: 2 });
    await join(app, eventId, a);
    await join(app, eventId, b);
    expect((await join(app, eventId, c)).json().record.status).toBe('WAITLISTED');

    const lockA = await lockSeats(app, a, eventId, ticketTypeId, ['A-01']);
    expect(lockA.statusCode).toBe(201);

    // 10 minutes offline (< 15 min payment window): the held seat must NOT be released
    t += 10 * MIN;
    expect(seatStatus(await venue(app, eventId, a), 'A-01')).toBe('RESERVED');
    expect((await queueView(app, eventId, a)).status).toBe('RESERVED');

    // payment window (15 min) elapses without payment -> EXPIRED, seat freed, waitlist promoted
    t += 6 * MIN;
    const snap = await venue(app, eventId, a);
    expect(seatStatus(snap, 'A-01')).toBe('AVAILABLE');
    expect(snap.releaseLogs.some((l: any) => l.reason === 'PAYMENT_TIMEOUT')).toBe(true);
    expect((await queueView(app, eventId, c)).status).toBe('PURCHASE_AVAILABLE');

    const orders = await app.inject({ method: 'GET', url: '/api/orders', headers: { cookie: a } });
    expect(orders.json().items[0].status).toBe('EXPIRED');

    const latePay = await app.inject({
      method: 'POST',
      url: `/api/orders/${lockA.json().id}/mock-payment`,
      headers: { cookie: a },
      payload: { outcome: 'SUCCESS' },
    });
    expect(latePay.statusCode).toBe(409);

    // B never created an order: the purchase qualification itself expired
    expect((await queueView(app, eventId, b)).status).toBe('EXPIRED');
    await app.close();
  });

  it('never releases a paid ticket when its queue qualification window elapses', async () => {
    let t = Date.now();
    const app = await buildServer({
      config: loadApiConfig({ NODE_ENV: 'test' }),
      identityAdapter: verifiedMeIdAdapter(),
      now: () => new Date(t),
    });
    const [a, b] = [await login(app), await login(app)];
    const { eventId, ticketTypeId } = await createEvent(app, a, { total: 2 });
    await join(app, eventId, a);
    await join(app, eventId, b);

    const lock = await lockSeats(app, a, eventId, ticketTypeId, ['A-01']);
    const pay = await app.inject({
      method: 'POST',
      url: `/api/orders/${lock.json().id}/mock-payment`,
      headers: { cookie: a },
      payload: { outcome: 'SUCCESS' },
    });
    expect(pay.statusCode).toBe(200);

    t += 20 * MIN;
    const snap = await venue(app, eventId, a);
    expect(seatStatus(snap, 'A-01')).toBe('SOLD');
    expect((await queueView(app, eventId, a)).status).toBe('RESERVED');
    expect((await queueView(app, eventId, b)).status).toBe('EXPIRED');
    await app.close();
  });

  it('demo exception simulator drives crowd, grace recovery, abandonment and payment timeout', async () => {
    const app = await buildServer({ config: loadApiConfig({ NODE_ENV: 'test' }), identityAdapter: verifiedMeIdAdapter() });
    const simulate = (eventId: string, cookie: string, scenario: string) =>
      app.inject({
        method: 'POST',
        url: `/api/events/${eventId}/demo/simulate-exception`,
        headers: { cookie },
        payload: { scenario },
      });

    // crowd seeding: sold + held seats appear on the map
    const a = await login(app);
    const crowd = await createEvent(app, a, { total: 10, maxPerUser: 2 });
    await join(app, crowd.eventId, a);
    expect((await simulate(crowd.eventId, a, 'SEED_CROWD')).statusCode).toBe(200);
    const crowdSnap = await venue(app, crowd.eventId, a);
    expect(crowdSnap.zones[0].soldCount).toBe(2);
    expect(crowdSnap.zones[0].reservedCount).toBe(2);

    // scenarios that need a WAITING entry reject otherwise
    expect((await simulate(crowd.eventId, a, 'ENTER_DISCONNECT_GRACE')).statusCode).toBe(409);
    expect((await simulate(crowd.eventId, a, 'EXPIRE_MY_PENDING_ORDER')).statusCode).toBe(409);

    // grace + abandonment on a waiting entry
    const w = await login(app);
    const waitEv = await createEvent(app, w, { total: 2 });
    await join(app, waitEv.eventId, w, true);
    expect((await simulate(waitEv.eventId, w, 'ENTER_DISCONNECT_GRACE')).statusCode).toBe(200);
    expect((await queueView(app, waitEv.eventId, w)).connectionHealth).toBe('GRACE_PERIOD_RECOVERABLE');
    const rec = await app.inject({
      method: 'POST',
      url: `/api/events/${waitEv.eventId}/queue/heartbeat`,
      headers: { cookie: w },
      payload: {},
    });
    expect(rec.json().recoveredFromGrace).toBe(true);
    expect((await simulate(waitEv.eventId, w, 'EXCEED_DISCONNECT_GRACE')).statusCode).toBe(200);
    expect((await queueView(app, waitEv.eventId, w)).status).toBe('ABANDONED');

    // forced payment timeout frees the seat and promotes the waitlist
    const [p, q, r] = [await login(app), await login(app), await login(app)];
    const ev = await createEvent(app, p, { total: 2 });
    await join(app, ev.eventId, p);
    await join(app, ev.eventId, q);
    await join(app, ev.eventId, r);
    const lock = await lockSeats(app, p, ev.eventId, ev.ticketTypeId, ['A-01']);
    expect(lock.statusCode).toBe(201);
    const expire = await simulate(ev.eventId, p, 'EXPIRE_MY_PENDING_ORDER');
    expect(expire.statusCode).toBe(200);
    expect(expire.json().promotedWaitlist).toBe(true);
    expect(seatStatus(await venue(app, ev.eventId, p), 'A-01')).toBe('AVAILABLE');
    expect((await queueView(app, ev.eventId, r)).status).toBe('PURCHASE_AVAILABLE');

    const pay = await app.inject({
      method: 'POST',
      url: `/api/orders/${lock.json().id}/mock-payment`,
      headers: { cookie: p },
      payload: { outcome: 'SUCCESS' },
    });
    expect(pay.statusCode).toBe(409);
    await app.close();
  });
});
