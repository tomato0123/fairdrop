import { MOCK_PAYMENT_NOTICE } from '@fairdrop/shared';
import { describe, expect, it } from 'vitest';
import { TicketingServiceV2 } from '../src/index.js';

describe('M9 Ticketing, Mock Payment, QR Check-in & 2-Step Official Transfer (PRD §14-16, §32.5)', () => {
  const qrSecret = 'qr-hmac-secret-32-chars-minimum-01';
  const settleSecret = 'settlement-secret-32-chars-minimum';

  it('enforces Mock Payment notice, idempotency, atomic 10-scanner QR check-in, and 2-step transfer invalidating old QR', async () => {
    const svc = new TicketingServiceV2(qrSecret, settleSecret);
    const eventId = 'evt_ticketing_v2';

    const order = await svc.createOrder({
      userId: 'user_alice',
      eventId,
      ticketTypeId: 'tt_vip',
      participantKey: '0x' + 'a'.repeat(64),
      quantity: 1,
      unitPriceCents: 380_000,
      idempotencyKey: 'idem_order_1',
    });
    expect(order.demoNotice).toBe(MOCK_PAYMENT_NOTICE);

    // Client cannot forge settlement
    await expect(
      svc.settleMockPayment({
        orderId: order.id,
        outcome: 'SUCCESS',
        settlementAuthSecret: 'forged',
      })
    ).rejects.toThrow(/forge payment status/);

    const settled = await svc.settleMockPayment({
      orderId: order.id,
      outcome: 'SUCCESS',
      settlementAuthSecret: settleSecret,
      maxTransfers: 1,
    });
    expect(settled.tickets.length).toBe(1);
    const ticket = settled.tickets[0];
    expect(ticket.ticketStatus).toBe('VALID');

    // Duplicate payment rejected
    await expect(
      svc.settleMockPayment({
        orderId: order.id,
        outcome: 'SUCCESS',
        settlementAuthSecret: settleSecret,
      })
    ).rejects.toThrow(/already in status SUCCESS/);

    // Alice generates QR v1, then initiates 2-step official transfer to Bob
    const aliceQrV1 = svc.generateQrToken(ticket.id);
    const req = await svc.requestTransfer({
      ticketId: ticket.id,
      fromUserId: 'user_alice',
      toUserId: 'user_bob',
      toParticipantKey: '0x' + 'b'.repeat(64),
    });
    expect(req.status).toBe('PENDING');

    const accepted = await svc.acceptTransfer({
      transferId: req.id,
      acceptingUserId: 'user_bob',
    });
    expect(accepted.ticket.tokenVersion).toBe(2);
    expect(accepted.ticket.ownerUserId).toBe('user_bob');

    // Old QR v1 is now STALE
    const staleRes = await svc.verifyAndCheckInQr({
      qr: aliceQrV1,
      scannerEventId: eventId,
      scannerId: 'gate_1',
      idempotencyKey: 'scan_stale',
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.result).toBe('STALE_TRANSFERRED_TOKEN');

    // Wrong event scanner rejected
    const bobQrV2 = svc.generateQrToken(ticket.id);
    const wrongEvent = await svc.verifyAndCheckInQr({
      qr: bobQrV2,
      scannerEventId: 'wrong_event',
      scannerId: 'gate_1',
      idempotencyKey: 'scan_wrong_evt',
    });
    expect(wrongEvent.ok).toBe(false);
    expect(wrongEvent.result).toBe('WRONG_EVENT_SCANNER');

    // 10 concurrent scanners scan Bob's QR v2 -> ONLY 1 succeeds!
    const scans = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        svc.verifyAndCheckInQr({
          qr: bobQrV2,
          scannerEventId: eventId,
          scannerId: `gate_${idx}`,
          idempotencyKey: `scan_${idx}`,
        })
      )
    );
    expect(scans.filter((s) => s.ok).length).toBe(1);
    expect(scans.filter((s) => !s.ok && s.result === 'ALREADY_CHECKED_IN').length).toBe(9);

    // Checked-in ticket cannot be transferred
    await expect(
      svc.requestTransfer({
        ticketId: ticket.id,
        fromUserId: 'user_bob',
        toUserId: 'user_carol',
        toParticipantKey: '0x' + 'c'.repeat(64),
      })
    ).rejects.toThrow(/Cannot transfer ticket/);
  });
});
