import crypto from 'node:crypto';
import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import { bls12_381 } from '@noble/curves/bls12-381';
import { describe, expect, it } from 'vitest';
import {
  DRAND_QUICKNET_CHAIN_HASH,
  LOTTERY_ALGORITHM_VERSION_V1_1,
  buildMerkleTree,
  createSeedCommitmentV1_1,
  drandRoundMessage,
  executeLotteryV1_1,
  serializeCanonicalLeaf,
  verifyLotteryBundleV1_1,
  verifyMerkleProof,
  type DrandBeaconRecord,
  type ParticipantEntry,
} from '../src/index.js';

function createSignedTestDrandBeacon(round: number): DrandBeaconRecord {
  const privKey = bls12_381.utils.randomPrivateKey();
  const pubKey = bls12_381.getPublicKey(privKey);
  const msg = drandRoundMessage(round);
  const sig = bls12_381.sign(msg, privKey);
  const randomness = crypto.createHash('sha256').update(sig).digest('hex');

  return {
    name: 'drand-quicknet-test',
    chainHash: DRAND_QUICKNET_CHAIN_HASH,
    publicKeyHex: Buffer.from(pubKey).toString('hex'),
    round,
    randomness,
    signature: Buffer.from(sig).toString('hex'),
  };
}

describe('M7 LuckyDraw v1.1.0, Merkle Proofs & drand BLS Verification (PRD §9, §11, §32.4)', () => {
  const hmacSecret = 'lottery-v1-1-hmac-secret-32-chars-min';
  const eventId = 'evt_concert_demo_c_500';
  const secretSeed = 'organizer_seed_v1_1_domain_separated_998877';
  const seedCommitment = createSeedCommitmentV1_1(eventId, secretSeed);
  const round = 1234567;

  const buildParticipants = (count: number): ParticipantEntry[] =>
    Array.from({ length: count }, (_, i) => ({
      participantKey: deriveParticipantKey(hmacSecret, eventId, `did:me:demo_c_${i + 1}`),
      registeredAtIso: new Date(Date.UTC(2026, 11, 5, 2, Math.floor(i / 60), i % 60)).toISOString(),
      ticketTier: 'VIP',
    }));

  it('runs Demo C (500 participants -> 100 winners + 50 capped waitlist), verifies drand BLS & individual Merkle Proofs', () => {
    const participants = buildParticipants(500);
    const beacon = createSignedTestDrandBeacon(round);

    const bundle = executeLotteryV1_1({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
        winnerQuota: 100,
        waitlistQuota: 50,
        seedCommitment,
        expectedBeaconRound: round,
      },
      participants,
      revealedSeed: secretSeed,
      beacon,
    });

    expect(bundle.status).toBe('COMPLETED');
    expect(bundle.winnerCount).toBe(100);
    expect(bundle.waitlistCount).toBe(50);
    expect(new Set([...bundle.winners, ...bundle.waitlist]).size).toBe(150);

    // Independent verification passes
    expect(verifyLotteryBundleV1_1(bundle)).toEqual({ valid: true, errors: [] });

    // Individual participant Merkle Proof check
    const tree = buildMerkleTree(bundle.canonicalParticipants.map(serializeCanonicalLeaf));
    expect(tree.root).toBe(bundle.participantMerkleRoot);
    const targetIdx = 42;
    const proof = tree.getProof(targetIdx);
    const leafRaw = serializeCanonicalLeaf(bundle.canonicalParticipants[targetIdx]);
    expect(verifyMerkleProof(leafRaw, proof, bundle.participantMerkleRoot)).toBe(true);
    expect(verifyMerkleProof(leafRaw + '_tampered', proof, bundle.participantMerkleRoot)).toBe(
      false
    );
  });

  it('rejects tampered drand BLS signature by 1 byte and covers all 4 cancellation states', () => {
    const participants = buildParticipants(20);
    const beacon = createSignedTestDrandBeacon(round);

    // 1. Tamper 1st hex char of BLS signature -> CANCELLED_INVALID_BEACON
    const tamperedSig =
      (beacon.signature[0] === '0' ? '1' : '0') + beacon.signature.slice(1);
    const badBeaconRes = executeLotteryV1_1({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
        winnerQuota: 5,
        waitlistQuota: 5,
        seedCommitment,
        expectedBeaconRound: round,
      },
      participants,
      revealedSeed: secretSeed,
      beacon: { ...beacon, signature: tamperedSig },
    });
    expect(badBeaconRes.status).toBe('CANCELLED_INVALID_BEACON');
    expect(badBeaconRes.winners).toEqual([]);

    // 2. Missing reveal -> CANCELLED_MISSING_REVEAL
    const missingReveal = executeLotteryV1_1({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
        winnerQuota: 5,
        waitlistQuota: 5,
        seedCommitment,
        expectedBeaconRound: round,
      },
      participants,
      revealedSeed: undefined,
      beacon,
    });
    expect(missingReveal.status).toBe('CANCELLED_MISSING_REVEAL');

    // 3. Invalid reveal -> CANCELLED_INVALID_REVEAL
    const invalidReveal = executeLotteryV1_1({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
        winnerQuota: 5,
        waitlistQuota: 5,
        seedCommitment,
        expectedBeaconRound: round,
      },
      participants,
      revealedSeed: secretSeed + '_wrong',
      beacon,
    });
    expect(invalidReveal.status).toBe('CANCELLED_INVALID_REVEAL');

    // 4. Participant root mismatch -> CANCELLED_INVALID_PARTICIPANT_ROOT
    const badRoot = executeLotteryV1_1({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
        winnerQuota: 5,
        waitlistQuota: 5,
        seedCommitment,
        expectedBeaconRound: round,
      },
      participants,
      expectedParticipantRoot: '0x' + '0'.repeat(64),
      revealedSeed: secretSeed,
      beacon,
    });
    expect(badRoot.status).toBe('CANCELLED_INVALID_PARTICIPANT_ROOT');
  });
});
