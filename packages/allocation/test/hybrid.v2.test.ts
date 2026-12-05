import crypto from 'node:crypto';
import {
  DRAND_QUICKNET_CHAIN_HASH,
  drandRoundMessage,
  type DrandBeaconRecord,
  type ParticipantEntry,
} from '@fairdrop/lottery';
import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import { bls12_381 } from '@noble/curves/bls12-381';
import { describe, expect, it } from 'vitest';
import {
  FastPassServiceV2,
  InMemoryAllocationRepository,
  runHybridLotteryPhase,
} from '../src/index.js';

function makeSignedBeacon(round: number): DrandBeaconRecord {
  const privKey = bls12_381.utils.randomPrivateKey();
  const pubKey = bls12_381.getPublicKey(privKey);
  const sig = bls12_381.sign(drandRoundMessage(round), privKey);
  return {
    name: 'drand-quicknet-test',
    chainHash: DRAND_QUICKNET_CHAIN_HASH,
    publicKeyHex: Buffer.from(pubKey).toString('hex'),
    round,
    randomness: crypto.createHash('sha256').update(sig).digest('hex'),
    signature: Buffer.from(sig).toString('hex'),
  };
}

describe('M8 Hybrid Orchestrator (PRD §8, §13.3, Demo B)', () => {
  it('executes Demo B: 70 FastPass + 30 Lottery = 100, 2 timed-out FastPass reallocated to 32 Lottery, cross-pool exclusion', async () => {
    const repo = new InMemoryAllocationRepository();
    const eventId = 'evt_hybrid_demo_b';
    const nowMs = 1_700_000_000_000;
    const hmacSecret = 'hybrid-hmac-secret-32-chars-minimum';

    repo.setPoolConfig({
      eventId,
      totalCapacity: 100,
      fastPassQuota: 70,
      lotteryQuota: 30,
      maxPerUser: 1,
      salesOpensAtMs: nowMs,
      reservationTtlMs: 30_000,
      timeoutPolicy: 'LOTTERY_POOL',
    });

    const fp = new FastPassServiceV2(repo, 'hybrid-queue-secret-32-chars-minimum');
    const allUsers = Array.from({ length: 150 }, (_, i) =>
      deriveParticipantKey(hmacSecret, eventId, `did:me:hybrid_b_${i + 1}`)
    );

    // 70 users enter FastPass -> 68 pay, 2 time out
    const entered = await Promise.all(
      allUsers.slice(0, 70).map((k) => fp.enterQueue({ eventId, participantKey: k, nowMs }))
    );

    // Simulate 2 reservations expiring (by setting their expiry in the past via processExpiredReservations at a later time,
    // while 68 paid entries are marked PURCHASE_AVAILABLE/COMPLETED in repo)
    await repo.runInTransaction(async (tx) => {
      for (const e of entered.slice(0, 68)) {
        await tx.updateQueueStatus(e.record.id, 'RESERVED', nowMs + 600_000);
      }
      for (const e of entered.slice(68, 70)) {
        await tx.updateQueueStatus(e.record.id, 'RESERVED', nowMs + 10_000);
      }
    });

    const exp = await fp.processExpiredReservations(eventId, nowMs + 15_000);
    expect(exp.expiredCount).toBe(2);

    const poolAfter = repo.getPoolSnapshot(eventId)!;
    expect(poolAfter.fastPassQuota).toBe(68);
    expect(poolAfter.lotteryQuota).toBe(32);

    const paidSet = new Set(entered.slice(0, 68).map((e) => e.record.participantKey.toLowerCase()));
    const lotteryApplicants: ParticipantEntry[] = allUsers.map((k, idx) => ({
      participantKey: k,
      registeredAtIso: new Date(nowMs + idx * 1000).toISOString(),
      ticketTier: 'GA',
    }));

    const hybridRes = runHybridLotteryPhase({
      state: {
        eventId,
        totalCapacity: 100,
        fastPassPaidCount: 68,
        fastPassTimedOutCount: 2,
        lotteryQuota: poolAfter.lotteryQuota,
        participantsLocked: false,
        lockedParticipants: [],
      },
      fastPassPaidKeys: paidSet,
      allLotteryApplicants: lotteryApplicants,
      secretSeed: 'hybrid_demo_b_secret_seed_123456789',
      beacon: makeSignedBeacon(555555),
      waitlistQuota: 20,
    });

    expect(hybridRes.excludedFastPassHolders.length).toBe(68);
    expect(hybridRes.paymentEligibleWinners.length).toBe(32);
    expect(hybridRes.lotteryBundle.waitlistCount).toBe(20);
    expect(68 + hybridRes.paymentEligibleWinners.length).toBe(100);

    for (const w of hybridRes.paymentEligibleWinners) {
      expect(paidSet.has(w.toLowerCase())).toBe(false);
    }
  });
});
