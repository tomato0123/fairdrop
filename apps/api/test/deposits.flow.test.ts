import { Wallet, type HDNodeWallet } from 'ethers';
import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';

/**
 * API-level integration of docs/SPEC_DEPOSIT_BOND.md: participant deposits, organizer bond,
 * missing-reveal cancellation, no-show settlement and the demo-only time-travel endpoint.
 */

type App = Awaited<ReturnType<typeof buildServer>>;
const DAY_MS = 86_400_000;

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

async function demoApp(): Promise<App> {
  return buildServer({ config: loadApiConfig({ NODE_ENV: 'test', ME_ID_MODE: 'demo' }) });
}

async function lotteryEvent(app: App, orgCookie: string, title: string) {
  const ev = await app.inject({
    method: 'POST',
    url: '/api/events',
    headers: { cookie: orgCookie },
    payload: {
      title,
      description: 'deposit / bond flow',
      venue: 'Demo Hall',
      eventDate: new Date(Date.now() + 10 * DAY_MS).toISOString(),
      allocationMode: 'LUCKYDRAW',
      revealDeadline: new Date(Date.now() + 3 * DAY_MS).toISOString(),
      depositAmountMec: '50',
      organizerBondMec: '500',
      noShowPolicy: 'TO_ATTENDEES',
      ticketTypes: [{ name: 'GA', price: '10', totalQuantity: 2, maxPerUser: 1, fastPassQuota: 0, lotteryQuota: 2 }],
    },
  });
  expect(ev.statusCode).toBe(201);
  const eventId = ev.json().id as string;
  const pub = await app.inject({ method: 'POST', url: `/api/events/${eventId}/publish`, headers: { cookie: orgCookie } });
  expect(pub.statusCode).toBeLessThan(300);
  return { eventId, ticketTypeId: ev.json().ticketTypes[0].id as string };
}

const balanceOf = async (app: App, cookie: string) =>
  Number((await app.inject({ method: 'GET', url: '/api/me/deposits', headers: { cookie } })).json().demoBalanceMec);

describe('Deposits, organizer bond and no-show settlement (SPEC_DEPOSIT_BOND)', () => {
  it('lottery deposits: losers refunded at draw, attendee refunded at check-in, no-show forfeited to attendees', async () => {
    const app = await demoApp();
    const orgCookie = await loginWith(app, Wallet.createRandom());
    const users = await Promise.all([0, 1, 2, 3].map(() => loginWith(app, Wallet.createRandom())));
    const { eventId, ticketTypeId } = await lotteryEvent(app, orgCookie, 'Deposit Lottery');

    // Bond is locked when the seed commitment is published.
    const seed = 'deposit_flow_secret_seed_0001';
    const init = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/init`,
      headers: { cookie: orgCookie },
      payload: { secretSeed: seed, winnerQuota: 2, waitlistQuota: 0, expectedBeaconRound: 1000 },
    });
    expect(init.statusCode).toBe(201);
    expect(init.json().bond.status).toBe('LOCKED');
    expect(Number(init.json().bond.amountMec)).toBe(500);
    expect(await balanceOf(app, orgCookie)).toBe(500);

    // Every registration locks a 50 MEC deposit (demo ledger starts at 1000 MEC).
    for (const cookie of users) {
      const reg = await app.inject({ method: 'POST', url: `/api/events/${eventId}/lottery/register`, headers: { cookie } });
      expect(reg.statusCode).toBe(201);
      expect(reg.json().deposit.status).toBe('LOCKED');
      expect(await balanceOf(app, cookie)).toBe(950);
    }
    let summary = (await app.inject({ method: 'GET', url: `/api/events/${eventId}/deposits/summary` })).json();
    expect(summary.lockedCount).toBe(4);
    expect(Number(summary.lockedMec)).toBe(200);

    // A participant cannot run the draw; the organizer can.
    const strangerExec = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/execute`,
      headers: { cookie: users[0] },
      payload: { revealedSeed: seed, useSignedTestBeacon: true },
    });
    expect(strangerExec.statusCode).toBe(403);
    await app.inject({ method: 'POST', url: `/api/events/${eventId}/lottery/lock`, headers: { cookie: orgCookie } });
    const exec = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/execute`,
      headers: { cookie: orgCookie },
      payload: { revealedSeed: seed, useSignedTestBeacon: true },
    });
    expect(exec.statusCode).toBe(200);
    expect(exec.json().status).toBe('COMPLETED');
    expect(exec.json().refundedCount).toBe(2);
    expect(exec.json().bond.status).toBe('RETURNED');
    expect(await balanceOf(app, orgCookie)).toBe(1000);

    // Sort users into winners and losers from their own view of the result.
    const winners: string[] = [];
    for (const cookie of users) {
      const st = (await app.inject({ method: 'GET', url: `/api/events/${eventId}/lottery`, headers: { cookie } })).json();
      if (st.myQualification === 'WINNER') {
        winners.push(cookie);
        expect(st.myDeposit.status).toBe('LOCKED');
      } else {
        expect(st.myDeposit.status).toBe('REFUNDED');
        expect(st.myDeposit.settleReason).toBe('NOT_SELECTED');
        expect(await balanceOf(app, cookie)).toBe(1000);
      }
    }
    expect(winners).toHaveLength(2);
    const [attendee, noShow] = winners;

    // Both winners buy; the lottery deposit is reused by the order (not charged twice).
    const ticketIds: string[] = [];
    for (const cookie of winners) {
      const ord = await app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie },
        payload: { eventId, ticketTypeId, quantity: 1, unitPriceCents: 1000 },
      });
      expect(ord.statusCode).toBe(201);
      expect(await balanceOf(app, cookie)).toBe(950);
      const pay = await app.inject({
        method: 'POST',
        url: `/api/orders/${ord.json().id}/mock-payment`,
        headers: { cookie },
        payload: { outcome: 'SUCCESS' },
      });
      expect(pay.statusCode).toBe(200);
      ticketIds.push(pay.json().tickets[0].id);
    }

    // Losers are not qualified to buy.
    const loser = users.find((c) => !winners.includes(c))!;
    const loserOrder = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: loser },
      payload: { eventId, ticketTypeId, quantity: 1, unitPriceCents: 1000 },
    });
    expect(loserOrder.statusCode).toBe(403);
    expect(loserOrder.json().error).toBe('NOT_QUALIFIED');

    // The attendee checks in: deposit refunded (ATTENDED).
    const qr = (
      await app.inject({ method: 'GET', url: `/api/tickets/${ticketIds[0]}/qr`, headers: { cookie: attendee } })
    ).json();
    const scan = await app.inject({
      method: 'POST',
      url: '/api/check-in/verify',
      headers: { cookie: orgCookie },
      payload: { qr, scannerEventId: eventId, scannerId: 'gate_1' },
    });
    expect(scan.json().ok).toBe(true);
    expect(scan.json().deposit.status).toBe('REFUNDED');
    expect(scan.json().deposit.settleReason).toBe('ATTENDED');
    expect(await balanceOf(app, attendee)).toBe(1000);

    // Settlement is refused before the event, and time travel is the organizer's only.
    const early = await app.inject({ method: 'POST', url: `/api/events/${eventId}/settle-no-shows`, headers: { cookie: orgCookie } });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe('EVENT_NOT_ENDED');
    const strangerTravel = await app.inject({
      method: 'POST',
      url: '/api/demo/time-travel',
      headers: { cookie: users[0] },
      payload: { eventId, to: 'AFTER_EVENT' },
    });
    expect(strangerTravel.statusCode).toBe(403);
    const travel = await app.inject({
      method: 'POST',
      url: '/api/demo/time-travel',
      headers: { cookie: orgCookie },
      payload: { eventId, to: 'AFTER_EVENT' },
    });
    expect(travel.statusCode).toBe(200);
    expect(travel.json().isDemo).toBe(true);

    // The no-show's 50 MEC is forfeited and shared by the one attendee (TO_ATTENDEES).
    const settle = await app.inject({ method: 'POST', url: `/api/events/${eventId}/settle-no-shows`, headers: { cookie: orgCookie } });
    expect(settle.statusCode).toBe(200);
    expect(settle.json().policy).toBe('TO_ATTENDEES');
    expect(settle.json().forfeitedCount).toBe(1);
    expect(Number(settle.json().forfeitedMec)).toBe(50);
    expect(Number(settle.json().perAttendeeBonusMec)).toBe(50);
    expect(await balanceOf(app, noShow)).toBe(950);
    expect(await balanceOf(app, attendee)).toBe(1050);

    const again = await app.inject({ method: 'POST', url: `/api/events/${eventId}/settle-no-shows`, headers: { cookie: orgCookie } });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('ALREADY_SETTLED');
    expect(await balanceOf(app, attendee)).toBe(1050);

    summary = (await app.inject({ method: 'GET', url: `/api/events/${eventId}/deposits/summary` })).json();
    expect(summary.noShowSettled).toBe(true);
    expect(summary.lockedCount).toBe(0);
    expect(summary.forfeitedCount).toBe(1);

    await app.close();
  });

  it('missing reveal: after revealDeadline anyone cancels, deposits are refunded and the bond is split', async () => {
    const app = await demoApp();
    const orgCookie = await loginWith(app, Wallet.createRandom());
    const users = await Promise.all([0, 1, 2, 3].map(() => loginWith(app, Wallet.createRandom())));
    const { eventId } = await lotteryEvent(app, orgCookie, 'Missing Reveal Lottery');

    const seed = 'missing_reveal_secret_seed_01';
    await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/init`,
      headers: { cookie: orgCookie },
      payload: { secretSeed: seed, winnerQuota: 2, waitlistQuota: 0, expectedBeaconRound: 2000 },
    });
    for (const cookie of users) {
      const reg = await app.inject({ method: 'POST', url: `/api/events/${eventId}/lottery/register`, headers: { cookie } });
      expect(reg.statusCode).toBe(201);
    }

    const tooEarly = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/cancel-missing-reveal`,
      headers: { cookie: users[0] },
    });
    expect(tooEarly.statusCode).toBe(409);
    expect(tooEarly.json().error).toBe('REVEAL_NOT_OVERDUE');

    const travel = await app.inject({
      method: 'POST',
      url: '/api/demo/time-travel',
      headers: { cookie: orgCookie },
      payload: { eventId, to: 'AFTER_REVEAL_DEADLINE' },
    });
    expect(travel.statusCode).toBe(200);

    // The organizer can no longer reveal ...
    const late = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/execute`,
      headers: { cookie: orgCookie },
      payload: { revealedSeed: seed, useSignedTestBeacon: true },
    });
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('REVEAL_DEADLINE_PASSED');

    // ... and any participant can cancel: 4 deposits back, 500 MEC bond split 125 each.
    const cancel = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/cancel-missing-reveal`,
      headers: { cookie: users[1] },
    });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().status).toBe('CANCELLED_MISSING_REVEAL');
    expect(cancel.json().registrantCount).toBe(4);
    expect(cancel.json().refundedCount).toBe(4);
    expect(Number(cancel.json().bondSlashedMec)).toBe(500);
    expect(Number(cancel.json().perParticipantBonusMec)).toBe(125);
    for (const cookie of users) expect(await balanceOf(app, cookie)).toBe(1125);
    expect(await balanceOf(app, orgCookie)).toBe(500);

    const status = (await app.inject({ method: 'GET', url: `/api/events/${eventId}/lottery` })).json();
    expect(status.status).toBe('CANCELLED_MISSING_REVEAL');

    await app.close();
  });

  it('refuses a lottery event with deposit or bond but no reveal deadline', async () => {
    const app = await demoApp();
    const orgCookie = await loginWith(app, Wallet.createRandom());
    const base = {
      title: 'No Deadline Lottery',
      description: 'no reveal deadline',
      venue: 'Demo Hall',
      eventDate: new Date(Date.now() + 10 * DAY_MS).toISOString(),
      allocationMode: 'LUCKYDRAW',
      ticketTypes: [{ name: 'GA', price: '10', totalQuantity: 2, maxPerUser: 1, fastPassQuota: 0, lotteryQuota: 2 }],
    };
    const refused = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { cookie: orgCookie },
      payload: { ...base, depositAmountMec: '50', organizerBondMec: '500' },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe('REVEAL_DEADLINE_REQUIRED');

    // Still allowed: no money at stake, or regClosesAt given (deadline defaults to +24 h).
    const free = await app.inject({ method: 'POST', url: '/api/events', headers: { cookie: orgCookie }, payload: base });
    expect(free.statusCode).toBe(201);
    const regClosesAt = new Date(Date.now() + 2 * DAY_MS).toISOString();
    const withClose = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { cookie: orgCookie },
      payload: { ...base, depositAmountMec: '50', organizerBondMec: '500', regClosesAt },
    });
    expect(withClose.statusCode).toBe(201);
    expect(withClose.json().revealDeadline).toBe(new Date(Date.parse(regClosesAt) + DAY_MS).toISOString());
    await app.close();
  });

  it('time travel does not exist outside demo mode', async () => {
    const app = await buildServer({ config: loadApiConfig({ NODE_ENV: 'test' }) });
    const cookie = await loginWith(app, Wallet.createRandom());
    const res = await app.inject({
      method: 'POST',
      url: '/api/demo/time-travel',
      headers: { cookie },
      payload: { eventId: 'any', to: 'AFTER_EVENT' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
