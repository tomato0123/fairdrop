import { describe, expect, it } from 'vitest';
import { QR_EXPIRY_GRACE_MS, TicketingServiceV2 } from '../src/index.js';

const qrSecret = 'qr-hmac-secret-32-chars-minimum-01';
const settleSecret = 'settlement-secret-32-chars-minimum';
const T0 = 1_800_000_000_000;

async function issueTicket(svc: TicketingServiceV2, unitPriceCents = 120_000) {
  const order = await svc.createOrder({
    userId: 'user_alice',
    eventId: 'evt_pdf',
    ticketTypeId: 'tt_ga',
    participantKey: '0x' + 'a'.repeat(64),
    quantity: 2,
    unitPriceCents,
    idempotencyKey: `idem-${Math.random()}`,
    nowMs: T0,
  });
  const res = await svc.settleMockPayment({
    orderId: order.id,
    outcome: 'SUCCESS',
    settlementAuthSecret: settleSecret,
    nowMs: T0,
    ticketExpiresAtMs: T0 + 86_400_000,
  });
  return res.tickets[0];
}

describe('SPEC §6 rotating QR', () => {
  it('signs issuedAtMs/expiresAtMs and rejects a QR older than the rotation window + 5 s grace', async () => {
    const svc = new TicketingServiceV2(qrSecret, settleSecret);
    const ticket = await issueTicket(svc);
    const qr = svc.generateQrToken(ticket.id, 'user_alice', { nowMs: T0, rotationSec: 30 });
    expect(qr.issuedAtMs).toBe(T0);
    expect(qr.expiresAtMs).toBe(T0 + 30_000);

    // Within window + grace: accepted only once (exactly at the grace edge)
    const scan = (nowMs: number, q = qr, key = 'k') =>
      svc.verifyAndCheckInQr({ qr: q, scannerEventId: 'evt_pdf', scannerId: 'gate', idempotencyKey: key, nowMs });
    const expired = await scan(T0 + 30_000 + QR_EXPIRY_GRACE_MS + 1);
    expect(expired).toMatchObject({ ok: false, result: 'QR_EXPIRED' });

    // Extending the expiry in the payload breaks the signature
    const forged = await scan(T0 + 40_000, { ...qr, expiresAtMs: qr.expiresAtMs + 60_000 });
    expect(forged.result).toBe('INVALID_SIGNATURE');

    // Missing timestamps (legacy v2 token shape) are rejected
    const legacy = await scan(T0, { ...qr, issuedAtMs: undefined as unknown as number });
    expect(legacy.result).toBe('INVALID_SIGNATURE');

    const ok = await scan(T0 + 30_000 + QR_EXPIRY_GRACE_MS);
    expect(ok).toMatchObject({ ok: true, result: 'CHECKED_IN' });
  });
});

describe('SPEC §5 resale price cap', () => {
  it('stores askPriceCents, defaults to a gift, and enforces face value when the cap is on', async () => {
    const svc = new TicketingServiceV2(qrSecret, settleSecret);
    const ticket = await issueTicket(svc, 120_000);
    expect(ticket.faceValueCents).toBe(120_000);

    await expect(
      svc.requestTransfer({
        ticketId: ticket.id,
        fromUserId: 'user_alice',
        toUserId: 'user_bob',
        toParticipantKey: '0xb',
        askPriceCents: 120_001,
        enforcePriceCap: true,
        nowMs: T0,
      })
    ).rejects.toMatchObject({ code: 'PRICE_CAP_EXCEEDED', statusCode: 409 });

    await expect(
      svc.requestTransfer({
        ticketId: ticket.id,
        fromUserId: 'user_alice',
        toUserId: 'user_bob',
        toParticipantKey: '0xb',
        askPriceCents: -1,
        nowMs: T0,
      })
    ).rejects.toMatchObject({ code: 'INVALID_ASK_PRICE' });

    const gift = await svc.requestTransfer({
      ticketId: ticket.id,
      fromUserId: 'user_alice',
      toUserId: 'user_bob',
      toParticipantKey: '0xb',
      nowMs: T0,
    });
    expect(gift.askPriceCents).toBe(0);

    const atCap = await svc.requestTransfer({
      ticketId: ticket.id,
      fromUserId: 'user_alice',
      toUserId: 'user_bob',
      toParticipantKey: '0xb',
      askPriceCents: 120_000,
      enforcePriceCap: true,
      nowMs: T0,
    });
    expect(atCap.askPriceCents).toBe(120_000);

    // With the cap off, any price is accepted
    const uncapped = await svc.requestTransfer({
      ticketId: ticket.id,
      fromUserId: 'user_alice',
      toUserId: 'user_bob',
      toParticipantKey: '0xb',
      askPriceCents: 999_999,
      enforcePriceCap: false,
      nowMs: T0,
    });
    expect(uncapped.askPriceCents).toBe(999_999);

    // Accepting with a key resolved at accept time re-keys the ticket owner
    const accepted = await svc.acceptTransfer({
      transferId: gift.id,
      acceptingUserId: 'user_bob',
      toParticipantKey: '0xbob-verified',
      nowMs: T0,
    });
    expect(accepted.ticket.ownerParticipantKey).toBe('0xbob-verified');
    expect(svc.hasValidTicket('evt_pdf', '0xbob-verified')).toBe(true);
  });

  it('counts paid + live pending quantity per participant and ticket type', async () => {
    const svc = new TicketingServiceV2(qrSecret, settleSecret);
    await issueTicket(svc);
    const key = '0x' + 'a'.repeat(64);
    expect(svc.countActiveQuantity('evt_pdf', key, 'tt_ga', T0)).toBe(2);
    await svc.createOrder({
      userId: 'user_alice',
      eventId: 'evt_pdf',
      ticketTypeId: 'tt_ga',
      participantKey: key,
      quantity: 1,
      unitPriceCents: 1,
      idempotencyKey: 'pending-1',
      ttlMs: 1000,
      nowMs: T0,
    });
    expect(svc.countActiveQuantity('evt_pdf', key, 'tt_ga', T0)).toBe(3);
    // the pending order stops counting once its payment window has passed
    expect(svc.countActiveQuantity('evt_pdf', key, 'tt_ga', T0 + 5000)).toBe(2);
    expect(svc.countActiveQuantity('evt_pdf', key, 'other', T0)).toBe(0);
  });
});
