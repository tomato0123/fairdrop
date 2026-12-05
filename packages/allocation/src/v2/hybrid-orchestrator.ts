import {
  LOTTERY_ALGORITHM_VERSION_V1_1,
  createSeedCommitmentV1_1,
  executeLotteryV1_1,
  type DrandBeaconRecord,
  type FairDropLotteryBundleV1_1,
  type ParticipantEntry,
} from '@fairdrop/lottery';

export interface HybridPoolState {
  eventId: string;
  totalCapacity: number;
  fastPassPaidCount: number;
  fastPassTimedOutCount: number;
  lotteryQuota: number;
  participantsLocked: boolean;
  lockedParticipants: ParticipantEntry[];
}

/**
 * M8 Hybrid Orchestrator (PRD §8, §13.3, Demo B):
 * - Excludes FastPass paid/reserved holders from Lottery pool
 * - Before participant lock: timed-out FastPass slots increase lotteryQuota before locking
 * - After participant lock: timed-out FastPass slots cannot silently alter locked list;
 *   they promote from the deterministic waitlist produced by LuckyDraw v1.1.0.
 * - Lottery winners do NOT receive tickets immediately; they receive payment eligibility!
 */
export function runHybridLotteryPhase(params: {
  state: HybridPoolState;
  fastPassPaidKeys: Set<string>;
  allLotteryApplicants: ParticipantEntry[];
  secretSeed: string;
  beacon: DrandBeaconRecord;
  waitlistQuota: number;
}): {
  updatedState: HybridPoolState;
  lotteryBundle: FairDropLotteryBundleV1_1;
  excludedFastPassHolders: string[];
  paymentEligibleWinners: string[];
} {
  const { state, fastPassPaidKeys, allLotteryApplicants, secretSeed, beacon, waitlistQuota } =
    params;

  if (state.fastPassPaidCount + state.lotteryQuota > state.totalCapacity) {
    throw new Error(
      `Hybrid invariant violated: paid(${state.fastPassPaidCount}) + lottery(${state.lotteryQuota}) > total(${state.totalCapacity})`
    );
  }

  const excludedFastPassHolders: string[] = [];
  const eligibleApplicants: ParticipantEntry[] = [];

  for (const applicant of allLotteryApplicants) {
    if (fastPassPaidKeys.has(applicant.participantKey.toLowerCase())) {
      excludedFastPassHolders.push(applicant.participantKey);
    } else {
      eligibleApplicants.push(applicant);
    }
  }

  const seedCommitment = createSeedCommitmentV1_1(state.eventId, secretSeed);
  const lotteryBundle = executeLotteryV1_1({
    config: {
      eventId: state.eventId,
      algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
      winnerQuota: state.lotteryQuota,
      waitlistQuota,
      seedCommitment,
      expectedBeaconRound: beacon.round,
    },
    participants: eligibleApplicants,
    revealedSeed: secretSeed,
    beacon,
  });

  return {
    updatedState: {
      ...state,
      participantsLocked: true,
      lockedParticipants: lotteryBundle.canonicalParticipants,
    },
    lotteryBundle,
    excludedFastPassHolders,
    // Winners must complete Mock Payment before tickets are issued (PRD §6.3)
    paymentEligibleWinners: lotteryBundle.winners,
  };
}
