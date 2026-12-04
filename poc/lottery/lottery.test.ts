import { describe, expect, it } from 'vitest';
import {
  LOTTERY_ALGORITHM_VERSION,
  computeParticipantMerkleRoot,
  createSeedCommitment,
  deriveParticipantKey,
  executeDeterministicLottery,
  verifyLotteryBundle,
  type ParticipantEntry,
} from '../../src/lottery/engine.js';

describe('FairDrop Lottery PoC (Section 9)', () => {
  const hmacSecret = 'test-hmac-secret-fairdrop-2026-poc';
  const eventId = 'evt_test_lottery_001';
  const secretSeed = 'organizer_secret_seed_v1_9876543210abcdef';
  const seedCommitment = createSeedCommitment(secretSeed);
  const beaconEvidence = {
    provider: 'drand-quicknet',
    round: 999123,
    randomnessHex: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  };

  const buildParticipants = (count: number): ParticipantEntry[] =>
    Array.from({ length: count }, (_, i) => ({
      participantKey: deriveParticipantKey(hmacSecret, eventId, `did:me:user_${i + 1}`),
      registeredAtIso: new Date(Date.UTC(2026, 11, 5, 1, i % 60, 0)).toISOString(),
      ticketTier: 'STANDARD',
    }));

  it('produces 100% identical winners, waitlist, and roots across 100 runs (even with shuffled input order)', () => {
    const participants = buildParticipants(40);
    const baseline = executeDeterministicLottery({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION,
        quota: 10,
        seedCommitment,
        beaconRound: beaconEvidence.round,
      },
      participants,
      revealedSecretSeed: secretSeed,
      beaconEvidence,
    });

    expect(baseline.status).toBe('COMPLETED');
    expect(baseline.winners.length).toBe(10);
    expect(baseline.waitlist.length).toBe(30);

    for (let i = 0; i < 100; i++) {
      // Deterministically rotate input order to verify canonical sorting invariance
      const rotated = [...participants.slice(i % participants.length), ...participants.slice(0, i % participants.length)];
      const run = executeDeterministicLottery({
        config: {
          eventId,
          algorithmVersion: LOTTERY_ALGORITHM_VERSION,
          quota: 10,
          seedCommitment,
          beaconRound: beaconEvidence.round,
        },
        participants: rotated,
        revealedSecretSeed: secretSeed,
        beaconEvidence,
      });

      expect(run.participantMerkleRoot).toBe(baseline.participantMerkleRoot);
      expect(run.resultMerkleRoot).toBe(baseline.resultMerkleRoot);
      expect(run.winners).toEqual(baseline.winners);
      expect(run.waitlist).toEqual(baseline.waitlist);
    }
  });

  it('detects modified seed and enters CANCELLED_INVALID_REVEAL when seed mismatches commitment', () => {
    const participants = buildParticipants(25);
    const tampered = executeDeterministicLottery({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION,
        quota: 5,
        seedCommitment,
        beaconRound: beaconEvidence.round,
      },
      participants,
      revealedSecretSeed: secretSeed + '_tampered',
      beaconEvidence,
    });

    expect(tampered.status).toBe('CANCELLED_INVALID_REVEAL');
    expect(tampered.winners).toEqual([]);
    expect(tampered.cancelReason).toContain('Commitment mismatch');

    // Different valid commitment + seed changes output ordering
    const altSeed = 'organizer_secret_seed_v2_different_value_1234';
    const validA = executeDeterministicLottery({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION,
        quota: 5,
        seedCommitment,
      },
      participants,
      revealedSecretSeed: secretSeed,
    });
    const validB = executeDeterministicLottery({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION,
        quota: 5,
        seedCommitment: createSeedCommitment(altSeed),
      },
      participants,
      revealedSecretSeed: altSeed,
    });
    expect(validA.winners).not.toEqual(validB.winners);
  });

  it('changes Merkle Root when participant list is modified and rejects duplicate participants', () => {
    const listA = buildParticipants(15);
    const listB = buildParticipants(16);
    expect(computeParticipantMerkleRoot(listA)).not.toBe(computeParticipantMerkleRoot(listB));

    // Same DID normalized to same participantKey -> rejected as duplicate
    const dupList = [...listA, { ...listA[0] }];
    expect(() => computeParticipantMerkleRoot(dupList)).toThrow(/Duplicate participant detected/);
  });

  it('never exceeds quota, never selects duplicate winners, and handles quota > participant count', () => {
    const participants = buildParticipants(7);
    const res = executeDeterministicLottery({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION,
        quota: 20,
        seedCommitment,
      },
      participants,
      revealedSecretSeed: secretSeed,
    });

    expect(res.winners.length).toBe(7);
    expect(res.waitlist.length).toBe(0);
    expect(new Set(res.winners).size).toBe(7);
  });

  it('enters CANCELLED_MISSING_REVEAL on missing seed and rejects post-hoc algorithm version changes', () => {
    const participants = buildParticipants(10);
    const missing = executeDeterministicLottery({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION,
        quota: 3,
        seedCommitment,
      },
      participants,
      revealedSecretSeed: undefined,
    });
    expect(missing.status).toBe('CANCELLED_MISSING_REVEAL');
    expect(missing.winners).toEqual([]);

    expect(() =>
      executeDeterministicLottery({
        config: {
          eventId,
          algorithmVersion: 'fairdrop-lottery-v9.9.9-rigged',
          quota: 3,
          seedCommitment,
        },
        participants,
        revealedSecretSeed: secretSeed,
      })
    ).toThrow(/Unsupported algorithmVersion/);
  });

  it('allows independent third-party bundle verification and catches tampered winners', () => {
    const participants = buildParticipants(20);
    const bundle = executeDeterministicLottery({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION,
        quota: 5,
        seedCommitment,
        beaconRound: beaconEvidence.round,
      },
      participants,
      revealedSecretSeed: secretSeed,
      beaconEvidence,
    });

    const ok = verifyLotteryBundle(bundle);
    expect(ok.valid).toBe(true);

    // Swap a waitlist user into winners
    const forgedBundle = {
      ...bundle,
      winners: [bundle.waitlist[0], ...bundle.winners.slice(1)],
    };
    const failed = verifyLotteryBundle(forgedBundle);
    expect(failed.valid).toBe(false);
    expect(failed.errors.length).toBeGreaterThan(0);
  });
});
