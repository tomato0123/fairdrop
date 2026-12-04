import { describe, expect, it } from 'vitest';
import { FairDropTicketingEngine } from '../../src/fastpass/engine.js';
import { deriveParticipantKey } from '../../src/lottery/engine.js';

describe('FastPass Concurrency, Hybrid Pools, Mock Payment & QR Ticket PoC (Sections 11-14)', () => {
  const serverSecret = 'server-signing-secret-fairdrop-poc-2026';
  const hmacSecret = 'participant-hmac-secret-fairdrop-poc-2026';

  it('Section 11: handles 120 concurrent FastPass requests for 10 tickets with 0 oversell, monotonic sequence, and timeout promotion', async () => {
    const engine = new FairDropTicketingEngine(serverSecret);
    const eventId = 'evt_fastpass_10';
    engine.createEvent({
      eventId,
      totalQuota: 10,
      fastPassQuota: 10,
      lotteryQuota: 0,
      ticketPriceCents: 2500,
      ticketTier: 'VIP',
      timeoutReturnTarget: 'FASTPASS_WAITLIST',
    });

    const nowMs = 1_700_000_000_000;
    const participants = Array.from({ length: 120 }, (_, i) =>
      deriveParticipantKey(hmacSecret, eventId, `did:me:concurrent_${i + 1}`)
    );

    // Fire 120 concurrent requests + 10 duplicate attempts simultaneously
    const requests = [
      ...participants.map((p) =>
        engine.enterFastPassQueue({ eventId, participantKey: p, nowMs, reservationTtlMs: 60_000 })
      ),
      ...participants.slice(0, 10).map((p) =>
        engine.enterFastPassQueue({ eventId, participantKey: p, nowMs, reservationTtlMs: 60_000 })
      ),
    ];

    const settled = await Promise.allSettled(requests);
    const fulfilled = settled
      .filter((r): r is PromiseFulfilledResult<Awaited<(typeof requests)[number]>> => r.status === 'fulfilled')
      .map((r) => r.value);
    const rejected = settled.filter((r) => r.status === 'rejected');

    // Exactly 120 unique participants succeed in entering queue; 10 duplicate requests rejected
    expect(fulfilled.length).toBe(120);
    expect(rejected.length).toBe(10);

    // Monotonic unique sequences 1..120
    const sequences = fulfilled.map((f) => f.reservation.sequence).sort((a, b) => a - b);
    expect(sequences[0]).toBe(1);
    expect(sequences[119]).toBe(120);
    expect(new Set(sequences).size).toBe(120);

    // Only sequences 1..10 get RESERVED; 11..120 are WAITLISTED
    const reserved = fulfilled.filter((f) => f.reservation.status === 'RESERVED');
    const waitlisted = fulfilled.filter((f) => f.reservation.status === 'WAITLISTED');
    expect(reserved.length).toBe(10);
    expect(waitlisted.length).toBe(110);
    expect(reserved.every((r) => r.reservation.sequence <= 10)).toBe(true);

    // Frontend cannot tamper with sequence number in signed queue token
    const forgedToken = { ...waitlisted[0].token, sequence: 1 };
    await expect(
      engine.createOrderFromQueueToken({
        token: forgedToken,
        expectedTier: 'VIP',
        expectedAmountCents: 2500,
        nowMs,
      })
    ).rejects.toThrow(/Invalid or tampered queue token/);

    // Pay first 8 reserved slots; let 2 reserved slots time out!
    for (const r of reserved.slice(0, 8)) {
      const order = await engine.createOrderFromQueueToken({
        token: r.token,
        expectedTier: 'VIP',
        expectedAmountCents: 2500,
        nowMs,
      });
      await engine.settleMockPayment({
        orderId: order.orderId,
        outcome: 'SUCCESS',
        serverAuthSecret: serverSecret,
        nowMs,
      });
    }

    // Expire remaining 2 unpaid reservations -> promotes waitlist seq #11 and #12
    const expiredCount = await engine.expireTimedOutReservations(eventId, nowMs + 61_000);
    expect(expiredCount).toBe(2);

    const summary = engine.getEventSummary(eventId);
    expect(summary.activeFastPass).toBe(10); // 8 PAID + 2 newly RESERVED from waitlist
    expect(summary.issuedTickets).toBe(8);
    expect(summary.totalAllocated).toBeLessThanOrEqual(10);
  });

  it('Section 12: enforces Hybrid 70 FastPass + 30 Lottery = 100 invariant, cross-pool exclusion, and timeout reallocation', async () => {
    const engine = new FairDropTicketingEngine(serverSecret);
    const eventId = 'evt_hybrid_100';

    // Invalid pool sum rejected
    expect(() =>
      engine.createEvent({
        eventId: 'bad_event',
        totalQuota: 100,
        fastPassQuota: 75,
        lotteryQuota: 30,
        ticketPriceCents: 1000,
        ticketTier: 'GA',
      })
    ).toThrow(/Pool invariant violated/);

    engine.createEvent({
      eventId,
      totalQuota: 100,
      fastPassQuota: 70,
      lotteryQuota: 30,
      ticketPriceCents: 1000,
      ticketTier: 'GA',
      timeoutReturnTarget: 'LOTTERY_POOL',
    });

    const nowMs = 1_700_000_000_000;
    const allUsers = Array.from({ length: 150 }, (_, i) =>
      deriveParticipantKey(hmacSecret, eventId, `did:me:hybrid_${i + 1}`)
    );

    // 80 users rush FastPass -> 70 get RESERVED, 10 WAITLISTED
    const fpEntries = await Promise.all(
      allUsers.slice(0, 80).map((p) =>
        engine.enterFastPassQueue({ eventId, participantKey: p, nowMs, reservationTtlMs: 30_000 })
      )
    );
    const reserved = fpEntries.filter((e) => e.reservation.status === 'RESERVED');
    expect(reserved.length).toBe(70);

    // 68 pay successfully; 2 time out -> policy returns those 2 slots to LOTTERY_POOL (68 FP + 32 Lottery = 100)
    for (const r of reserved.slice(0, 68)) {
      const ord = await engine.createOrderFromQueueToken({
        token: r.token,
        expectedTier: 'GA',
        expectedAmountCents: 1000,
        nowMs,
      });
      await engine.settleMockPayment({
        orderId: ord.orderId,
        outcome: 'SUCCESS',
        serverAuthSecret: serverSecret,
        nowMs,
      });
    }

    const timedOut = await engine.expireTimedOutReservations(eventId, nowMs + 35_000);
    expect(timedOut).toBe(2);

    const midSummary = engine.getEventSummary(eventId);
    expect(midSummary.fastPassQuota).toBe(68);
    expect(midSummary.lotteryQuota).toBe(32);
    expect(midSummary.fastPassQuota + midSummary.lotteryQuota).toBe(100);

    // Feed all 150 users into Hybrid Lottery allocation -> the 68 FastPass holders MUST be excluded!
    const { allocatedWinners, excludedFastPassHolders } = await engine.allocateHybridLotteryWinners({
      eventId,
      orderedLotteryCandidates: allUsers,
      nowMs: nowMs + 40_000,
    });

    expect(excludedFastPassHolders.length).toBe(68);
    expect(allocatedWinners.length).toBe(32);

    // Zero overlap between FastPass paid holders and Lottery winners
    const fpWinnerKeys = new Set(reserved.slice(0, 68).map((r) => r.reservation.participantKey));
    for (const lotWinner of allocatedWinners) {
      expect(fpWinnerKeys.has(lotWinner)).toBe(false);
    }

    const finalSummary = engine.getEventSummary(eventId);
    expect(finalSummary.totalAllocated).toBe(100);
    expect(finalSummary.issuedTickets).toBe(100);
  });

  it('Section 13 & 14: enforces Mock Payment security, atomic QR check-in, and official transfer invalidating old QR tokens', async () => {
    const engine = new FairDropTicketingEngine(serverSecret);
    const eventId = 'evt_qr_payment';
    engine.createEvent({
      eventId,
      totalQuota: 5,
      fastPassQuota: 5,
      lotteryQuota: 0,
      ticketPriceCents: 5000,
      ticketTier: 'STD',
    });

    const alice = deriveParticipantKey(hmacSecret, eventId, 'did:me:alice');
    const bob = deriveParticipantKey(hmacSecret, eventId, 'did:me:bob');
    const carol = deriveParticipantKey(hmacSecret, eventId, 'did:me:carol');

    const { token } = await engine.enterFastPassQueue({ eventId, participantKey: alice });
    const order = await engine.createOrderFromQueueToken({
      token,
      expectedTier: 'STD',
      expectedAmountCents: 5000,
    });
    expect(order.demoNotice).toContain('Demo 模擬付款，不會產生真實金流');

    // Client cannot forge SUCCESS without server secret
    await expect(
      engine.settleMockPayment({
        orderId: order.orderId,
        outcome: 'SUCCESS',
        serverAuthSecret: 'client-forged-secret',
      })
    ).rejects.toThrow(/Unauthorized client attempt/);

    // Legitimate settlement issues ticket
    const { ticket } = await engine.settleMockPayment({
      orderId: order.orderId,
      outcome: 'SUCCESS',
      serverAuthSecret: serverSecret,
    });
    expect(ticket).toBeDefined();

    // Duplicate payment on same order rejected
    await expect(
      engine.settleMockPayment({
        orderId: order.orderId,
        outcome: 'SUCCESS',
        serverAuthSecret: serverSecret,
      })
    ).rejects.toThrow(/already finalized/);

    // Alice generates QR v1, then transfers ticket officially to Bob -> Alice's QR v1 becomes STALE!
    const aliceOldQr = engine.generateQrToken(ticket!.ticketId);
    expect(JSON.stringify(aliceOldQr)).not.toContain('did:me:alice');

    await engine.officialTransferTicket({
      ticketId: ticket!.ticketId,
      fromParticipantKey: alice,
      toParticipantKey: bob,
    });

    const staleCheck = await engine.verifyAndCheckInQr(aliceOldQr);
    expect(staleCheck.ok).toBe(false);
    expect(staleCheck.reason).toBe('STALE_TRANSFERRED_TOKEN');

    // Bob generates QR v2; fire 10 concurrent check-in scans -> ONLY ONE succeeds atomically!
    const bobQr = engine.generateQrToken(ticket!.ticketId);
    const scans = await Promise.all(
      Array.from({ length: 10 }, () => engine.verifyAndCheckInQr(bobQr))
    );
    const okScans = scans.filter((s) => s.ok);
    const replayScans = scans.filter((s) => !s.ok && s.reason === 'ALREADY_CHECKED_IN');
    expect(okScans.length).toBe(1);
    expect(replayScans.length).toBe(9);

    // Checked-in ticket cannot be transferred
    await expect(
      engine.officialTransferTicket({
        ticketId: ticket!.ticketId,
        fromParticipantKey: bob,
        toParticipantKey: carol,
      })
    ).rejects.toThrow(/cannot be transferred/);
  });
});
