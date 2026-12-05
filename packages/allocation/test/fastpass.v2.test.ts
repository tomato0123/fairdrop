import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import { describe, expect, it } from 'vitest';
import { FastPassServiceV2, InMemoryAllocationRepository } from '../src/index.js';

describe('M6 FastPass v2 Allocation Engine (PRD §7, §12, §32.2)', () => {
  const queueSecret = 'fastpass-v2-hmac-secret-32-chars-min';
  const hmacSecret = 'participant-hmac-secret-32-chars-min';

  it('rejects requests before salesOpensAtMs, supports maxPerUser=2, and handles Idempotency-Key safely', async () => {
    const repo = new InMemoryAllocationRepository();
    const eventId = 'evt_fp_v2_01';
    const salesOpensAtMs = 1_700_000_100_000;

    repo.setPoolConfig({
      eventId,
      totalCapacity: 10,
      fastPassQuota: 10,
      lotteryQuota: 0,
      maxPerUser: 2,
      salesOpensAtMs,
      reservationTtlMs: 60_000,
      timeoutPolicy: 'FASTPASS_WAITLIST',
    });

    const svc = new FastPassServiceV2(repo, queueSecret);
    const alice = deriveParticipantKey(hmacSecret, eventId, 'did:me:alice');

    // Before sales open
    await expect(
      svc.enterQueue({ eventId, participantKey: alice, quantity: 1, nowMs: salesOpensAtMs - 1000 })
    ).rejects.toThrow(/not opened/);

    // Exceeds maxPerUser=2
    await expect(
      svc.enterQueue({ eventId, participantKey: alice, quantity: 3, nowMs: salesOpensAtMs + 1000 })
    ).rejects.toThrow(/exceeds maxPerUser/);

    // Valid request with Idempotency-Key for 2 tickets
    const first = await svc.enterQueue({
      eventId,
      participantKey: alice,
      quantity: 2,
      idempotencyKey: 'idem-alice-1',
      nowMs: salesOpensAtMs + 1000,
    });
    expect(first.idempotentReplay).toBe(false);
    expect(first.record.status).toBe('RESERVED');
    expect(first.record.quantity).toBe(2);
    expect(svc.verifyQueueToken(first.token, salesOpensAtMs + 1000)).toBe(true);

    // Replay with same Idempotency-Key returns same sequence without consuming extra quota
    const replay = await svc.enterQueue({
      eventId,
      participantKey: alice,
      quantity: 2,
      idempotencyKey: 'idem-alice-1',
      nowMs: salesOpensAtMs + 2000,
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.record.sequence).toBe(first.record.sequence);
  });

  it('handles 120 concurrent requests for 10 tickets with zero oversell and promotes waitlist on expiry', async () => {
    const repo = new InMemoryAllocationRepository();
    const eventId = 'evt_fp_v2_concurrent';
    const nowMs = 1_700_000_000_000;

    repo.setPoolConfig({
      eventId,
      totalCapacity: 10,
      fastPassQuota: 10,
      lotteryQuota: 0,
      maxPerUser: 1,
      salesOpensAtMs: nowMs,
      reservationTtlMs: 30_000,
      timeoutPolicy: 'FASTPASS_WAITLIST',
    });

    const svc = new FastPassServiceV2(repo, queueSecret);
    const keys = Array.from({ length: 120 }, (_, i) =>
      deriveParticipantKey(hmacSecret, eventId, `did:me:fp_user_${i + 1}`)
    );

    const results = await Promise.all(
      keys.map((k) => svc.enterQueue({ eventId, participantKey: k, quantity: 1, nowMs }))
    );

    const reserved = results.filter((r) => r.record.status === 'RESERVED');
    const waitlisted = results.filter((r) => r.record.status === 'WAITLISTED');
    expect(reserved.length).toBe(10);
    expect(waitlisted.length).toBe(110);

    // Expire all 10 reserved -> promotes next 10 waitlisted (seq 11..20)
    const exp = await svc.processExpiredReservations(eventId, nowMs + 31_000);
    expect(exp.expiredCount).toBe(10);
    expect(exp.promotedSequences).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  });
});
