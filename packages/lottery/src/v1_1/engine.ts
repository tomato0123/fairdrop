import crypto from 'node:crypto';
import type { LotteryRunStatus } from '@fairdrop/shared';
import {
  canonicalizeParticipants,
  serializeCanonicalLeaf,
  type ParticipantEntry,
} from '../v1_0/engine.js';
import { verifyDrandBeacon, type DrandBeaconRecord } from './drand.js';
import { buildMerkleTree } from './merkle.js';

export const LOTTERY_ALGORITHM_VERSION_V1_1 = 'fairdrop-lottery-v1.1.0';

export interface LotteryConfigV1_1 {
  eventId: string;
  algorithmVersion: typeof LOTTERY_ALGORITHM_VERSION_V1_1;
  winnerQuota: number;
  waitlistQuota: number;
  seedCommitment: `0x${string}`;
  expectedBeaconRound: number;
}

export interface FairDropLotteryBundleV1_1 {
  eventId: string;
  algorithmVersion: typeof LOTTERY_ALGORITHM_VERSION_V1_1;
  participantsCount: number;
  winnerQuota: number;
  waitlistQuota: number;
  winnerCount: number;
  waitlistCount: number;
  participantMerkleRoot: `0x${string}`;
  seedCommitment: `0x${string}`;
  revealedSeed?: string;
  beacon?: DrandBeaconRecord;
  status: Extract<
    LotteryRunStatus,
    | 'COMPLETED'
    | 'CANCELLED_MISSING_REVEAL'
    | 'CANCELLED_INVALID_REVEAL'
    | 'CANCELLED_INVALID_BEACON'
    | 'CANCELLED_INVALID_PARTICIPANT_ROOT'
  >;
  cancelReason?: string;
  canonicalParticipants: ParticipantEntry[];
  winners: string[];
  waitlist: string[];
  resultMerkleRoot: `0x${string}`;
  contractAddress?: string;
  transactionHash?: string;
}

export function createSeedCommitmentV1_1(eventId: string, secretSeed: string): `0x${string}` {
  if (!secretSeed || secretSeed.length < 16) {
    throw new Error('Secret seed must be at least 16 characters');
  }
  return ('0x' +
    crypto
      .createHash('sha256')
      .update(`FAIRDROP_SEED_V1_1|${eventId}|${secretSeed}`, 'utf8')
      .digest('hex')) as `0x${string}`;
}

export function computeResultMerkleRootV1_1(
  eventId: string,
  status: string,
  winners: string[],
  waitlist: string[]
): `0x${string}` {
  const leaves = [
    `META_V1_1:${eventId}:${status}`,
    ...winners.map((w, idx) => `WINNER:${idx}:${w.toLowerCase()}`),
    ...waitlist.map((w, idx) => `WAITLIST:${idx}:${w.toLowerCase()}`),
  ];
  return buildMerkleTree(leaves).root;
}

export function executeLotteryV1_1(params: {
  config: LotteryConfigV1_1;
  participants: ParticipantEntry[];
  expectedParticipantRoot?: string;
  revealedSeed?: string;
  beacon?: DrandBeaconRecord;
}): FairDropLotteryBundleV1_1 {
  const { config, participants, expectedParticipantRoot, revealedSeed, beacon } = params;

  if (config.algorithmVersion !== LOTTERY_ALGORITHM_VERSION_V1_1) {
    throw new Error(`Unsupported algorithmVersion: ${config.algorithmVersion}`);
  }
  if (
    !Number.isInteger(config.winnerQuota) ||
    config.winnerQuota < 0 ||
    !Number.isInteger(config.waitlistQuota) ||
    config.waitlistQuota < 0
  ) {
    throw new Error('Invalid winnerQuota or waitlistQuota');
  }

  const canonicalParticipants = canonicalizeParticipants(participants);
  const participantTree = buildMerkleTree(canonicalParticipants.map(serializeCanonicalLeaf));
  const participantMerkleRoot = participantTree.root;

  const makeCancelled = (
    status:
      | 'CANCELLED_MISSING_REVEAL'
      | 'CANCELLED_INVALID_REVEAL'
      | 'CANCELLED_INVALID_BEACON'
      | 'CANCELLED_INVALID_PARTICIPANT_ROOT',
    cancelReason: string
  ): FairDropLotteryBundleV1_1 => ({
    eventId: config.eventId,
    algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
    participantsCount: canonicalParticipants.length,
    winnerQuota: config.winnerQuota,
    waitlistQuota: config.waitlistQuota,
    winnerCount: 0,
    waitlistCount: 0,
    participantMerkleRoot,
    seedCommitment: config.seedCommitment,
    revealedSeed,
    beacon,
    status,
    cancelReason,
    canonicalParticipants,
    winners: [],
    waitlist: [],
    resultMerkleRoot: computeResultMerkleRootV1_1(config.eventId, status, [], []),
  });

  if (
    expectedParticipantRoot &&
    expectedParticipantRoot.toLowerCase() !== participantMerkleRoot.toLowerCase()
  ) {
    return makeCancelled(
      'CANCELLED_INVALID_PARTICIPANT_ROOT',
      `Participant Merkle Root mismatch: expected ${expectedParticipantRoot}, computed ${participantMerkleRoot}`
    );
  }

  if (!revealedSeed) {
    return makeCancelled(
      'CANCELLED_MISSING_REVEAL',
      'Organizer failed to reveal secretSeed before deadline'
    );
  }

  const actualCommitment = createSeedCommitmentV1_1(config.eventId, revealedSeed);
  if (actualCommitment.toLowerCase() !== config.seedCommitment.toLowerCase()) {
    return makeCancelled(
      'CANCELLED_INVALID_REVEAL',
      `Seed commitment mismatch: expected ${config.seedCommitment}, got ${actualCommitment}`
    );
  }

  if (!beacon || beacon.round !== config.expectedBeaconRound) {
    return makeCancelled(
      'CANCELLED_INVALID_BEACON',
      `Missing or mismatched beacon round (expected ${config.expectedBeaconRound})`
    );
  }

  const beaconCheck = verifyDrandBeacon(beacon);
  if (!beaconCheck.valid) {
    return makeCancelled(
      'CANCELLED_INVALID_BEACON',
      `Beacon proof verification failed: ${beaconCheck.error}`
    );
  }

  const masterSeed = crypto
    .createHash('sha256')
    .update(
      [
        'FAIRDROP_DRAW_V1_1',
        LOTTERY_ALGORITHM_VERSION_V1_1,
        config.eventId,
        participantMerkleRoot,
        revealedSeed,
        beacon.chainHash.toLowerCase(),
        String(beacon.round),
        beacon.randomness.replace(/^0x/i, '').toLowerCase(),
      ].join('|'),
      'utf8'
    )
    .digest();

  const scored = canonicalParticipants.map((p) => ({
    participantKey: p.participantKey,
    scoreHex: crypto.createHmac('sha256', masterSeed).update(p.participantKey, 'utf8').digest('hex'),
  }));

  scored.sort((a, b) => {
    const cmp = a.scoreHex.localeCompare(b.scoreHex);
    return cmp !== 0 ? cmp : a.participantKey.localeCompare(b.participantKey);
  });

  const winnerCount = Math.min(config.winnerQuota, scored.length);
  const winners = scored.slice(0, winnerCount).map((s) => s.participantKey);
  const waitlist = scored
    .slice(winnerCount, winnerCount + config.waitlistQuota)
    .map((s) => s.participantKey);

  const status = 'COMPLETED';
  return {
    eventId: config.eventId,
    algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
    participantsCount: canonicalParticipants.length,
    winnerQuota: config.winnerQuota,
    waitlistQuota: config.waitlistQuota,
    winnerCount: winners.length,
    waitlistCount: waitlist.length,
    participantMerkleRoot,
    seedCommitment: config.seedCommitment,
    revealedSeed,
    beacon,
    status,
    canonicalParticipants,
    winners,
    waitlist,
    resultMerkleRoot: computeResultMerkleRootV1_1(config.eventId, status, winners, waitlist),
  };
}

export function verifyLotteryBundleV1_1(bundle: FairDropLotteryBundleV1_1): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  try {
    const recomputed = executeLotteryV1_1({
      config: {
        eventId: bundle.eventId,
        algorithmVersion: bundle.algorithmVersion,
        winnerQuota: bundle.winnerQuota,
        waitlistQuota: bundle.waitlistQuota,
        seedCommitment: bundle.seedCommitment,
        expectedBeaconRound: bundle.beacon?.round ?? 0,
      },
      participants: bundle.canonicalParticipants,
      expectedParticipantRoot: bundle.participantMerkleRoot,
      revealedSeed: bundle.revealedSeed,
      beacon: bundle.beacon,
    });

    if (recomputed.participantMerkleRoot !== bundle.participantMerkleRoot) {
      errors.push('Participant Merkle Root mismatch');
    }
    if (recomputed.status !== bundle.status) {
      errors.push(`Status mismatch: bundle=${bundle.status}, recomputed=${recomputed.status}`);
    }
    if (recomputed.resultMerkleRoot !== bundle.resultMerkleRoot) {
      errors.push('Result Merkle Root mismatch');
    }
    if (JSON.stringify(recomputed.winners) !== JSON.stringify(bundle.winners)) {
      errors.push('Winners list mismatch');
    }
    if (JSON.stringify(recomputed.waitlist) !== JSON.stringify(bundle.waitlist)) {
      errors.push('Waitlist order mismatch');
    }
    return { valid: errors.length === 0, errors };
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return { valid: false, errors };
  }
}
