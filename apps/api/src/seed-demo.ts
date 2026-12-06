import crypto from 'node:crypto';
import {
  LOTTERY_ALGORITHM_VERSION_V1_1,
  createSeedCommitmentV1_1,
  drandRoundMessage,
  executeLotteryV1_1,
  DRAND_QUICKNET_CHAIN_HASH,
} from '@fairdrop/lottery';
import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import { bls12_381 } from '@noble/curves/bls12-381';
import type { LotteryRunMemory } from './routes/lottery.js';
import type { DepositService } from './services/deposits.js';
import type { EventService } from './services/events.js';
import { startQualifications } from './services/lottery-qualification.js';

export function seedDemoEvents(deps: {
  eventService: EventService;
  lotteryRuns: Map<string, LotteryRunMemory>;
  /** Owner of the seeded events; in demo mode this is the "organizer" demo persona's user id. */
  organizerId?: string;
  /** Receives the secret seeds of seeded lotteries so the organizer can reveal them later (demo only). */
  demoSeeds?: Map<string, string>;
  /** Demo ledger: seeded bonds / synthetic deposits so the deposit pages have data (SPEC §1). */
  depositService?: DepositService;
}): void {
  const { eventService, lotteryRuns, demoSeeds, depositService } = deps;
  if (eventService.listEvents().total > 0) return;

  const organizerId = deps.organizerId ?? '00000000-0000-0000-0000-000000000001';
  // Fresh random seeds per server start: nothing secret is hardcoded in source.
  const randomSeed = () => crypto.randomBytes(24).toString('hex');

  // 1. FAIRDROP LIVE 2026 (Hybrid Demo B)
  const liveEvent = eventService.createEvent({
    organizerId,
    title: 'FAIRDROP LIVE 2026 — 台北小巨蛋旗艦演唱會',
    description:
      '採用 Hybrid 混合分配（70% FastPass 先到先得＋30% LuckyDraw 公平抽籤），結合 ME ID 一人一次資格驗證與可重算抽籤證明。',
    venue: '台北小巨蛋 Taipei Arena (Demo)',
    category: 'CONCERT',
    eventDate: '2026-12-31T11:30:00Z',
    allocationMode: 'HYBRID',
    requireMeId: true,
    paymentTtlSec: 900,
    salesOpensAt: new Date(Date.now() - 3600_000).toISOString(),
    regOpensAt: new Date(Date.now() - 3600_000).toISOString(),
    regClosesAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    allowTransfer: true,
    maxTransfers: 1,
    timeoutPolicy: 'LOTTERY_POOL',
    // SPEC §1 demo: deposit 50 MEC, bond 500 MEC (revealDeadline = regClosesAt + 24 h)
    depositAmountMec: '50',
    organizerBondMec: '500',
    noShowPolicy: 'TO_ATTENDEES',
    ticketTypes: [
      {
        name: 'VIP 搖滾 A 區',
        price: '4800',
        totalQuantity: 20,
        maxPerUser: 2,
        fastPassQuota: 14,
        lotteryQuota: 6,
      },
      {
        name: 'VIP 搖滾 B 區',
        price: '3800',
        totalQuantity: 30,
        maxPerUser: 2,
        fastPassQuota: 21,
        lotteryQuota: 9,
      },
      {
        name: '2F 全景看台 C 區',
        price: '2400',
        totalQuantity: 50,
        maxPerUser: 2,
        fastPassQuota: 35,
        lotteryQuota: 15,
      },
    ],
  });
  eventService.publishEvent(liveEvent.id, organizerId);
  eventService.transitionStatus(liveEvent.id, 'SALES_OPEN');

  // Pre-initialize the Hybrid event's Lottery pool so users can also register for the Lottery portion
  const liveSecretSeed = randomSeed();
  demoSeeds?.set(liveEvent.id, liveSecretSeed);
  const liveSeedCommitment = createSeedCommitmentV1_1(liveEvent.id, liveSecretSeed);
  lotteryRuns.set(liveEvent.id, {
    eventId: liveEvent.id,
    seedCommitment: liveSeedCommitment,
    winnerQuota: 30,
    waitlistQuota: 20,
    expectedBeaconRound: 900200,
    participants: [],
    locked: false,
    registrantUserIds: {},
  });
  // The organizer committed the seed above, so the bond is locked now (returned when executed in time).
  const liveSeeded = eventService.getEvent(liveEvent.id);
  if (depositService && liveSeeded.revealDeadline) {
    depositService.lockBond({
      eventId: liveEvent.id,
      organizerId,
      amountMec: liveSeeded.organizerBondMec,
      revealDeadline: liveSeeded.revealDeadline,
    });
  }

  // 2. Demo A: FastPass 10-ticket concurrency showcase
  const fpEvent = eventService.createEvent({
    organizerId,
    title: 'Meta Earth Builders Night 2026 (FastPass)',
    description: '純 FastPass 先到先得模式展示：後端原子序號、HMAC 排隊 Token、付款逾時自動遞補。',
    venue: '台北松菸文創園區 (Demo)',
    category: 'MEETUP',
    eventDate: '2026-12-20T10:00:00Z',
    allocationMode: 'FASTPASS',
    requireMeId: true,
    salesOpensAt: new Date(Date.now() - 3600_000).toISOString(),
    // SPEC §1 demo: deposits can be switched off
    depositAmountMec: '0',
    ticketTypes: [
      {
        name: '一般入場券',
        price: '1200',
        totalQuantity: 10,
        maxPerUser: 1,
        fastPassQuota: 10,
        lotteryQuota: 0,
      },
    ],
  });
  eventService.publishEvent(fpEvent.id, organizerId);
  eventService.transitionStatus(fpEvent.id, 'SALES_OPEN');

  // 3. Demo C: LuckyDraw completed verifiable lottery
  const ldEvent = eventService.createEvent({
    organizerId,
    title: '2026 全球音樂祭限定抽選場 (LuckyDraw)',
    description: '純公平抽籤模式：Commit-Reveal + drand BLS 信標 + Canonical Merkle Root 公開驗證。',
    venue: '高雄流行音樂中心 (Demo)',
    category: 'FESTIVAL',
    eventDate: '2026-12-28T11:00:00Z',
    allocationMode: 'LUCKYDRAW',
    requireMeId: true,
    // Registration already closed (the draw below is complete); revealDeadline = regClosesAt + 24 h
    regOpensAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    regClosesAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    depositAmountMec: '50',
    organizerBondMec: '500',
    noShowPolicy: 'TO_ATTENDEES',
    ticketTypes: [
      {
        name: '抽選標準票',
        price: '2800',
        totalQuantity: 100,
        maxPerUser: 1,
        fastPassQuota: 0,
        lotteryQuota: 100,
      },
    ],
  });
  eventService.publishEvent(ldEvent.id, organizerId);
  eventService.transitionStatus(ldEvent.id, 'REGISTRATION_OPEN');
  eventService.transitionStatus(ldEvent.id, 'REGISTRATION_CLOSED');
  eventService.transitionStatus(ldEvent.id, 'DRAWING');
  eventService.transitionStatus(ldEvent.id, 'RESULT_PUBLISHED');

  // Pre-compute verifiable v1.1.0 lottery bundle for Demo C
  const secretSeed = randomSeed();
  demoSeeds?.set(ldEvent.id, secretSeed);
  const round = 900100;
  const privKey = bls12_381.utils.randomPrivateKey();
  const pubKey = bls12_381.getPublicKey(privKey);
  const sig = bls12_381.sign(drandRoundMessage(round), privKey);
  const beacon = {
    name: 'drand-quicknet-demo',
    chainHash: DRAND_QUICKNET_CHAIN_HASH,
    publicKeyHex: Buffer.from(pubKey).toString('hex'),
    round,
    randomness: crypto.createHash('sha256').update(sig).digest('hex'),
    signature: Buffer.from(sig).toString('hex'),
  };
  const participants = Array.from({ length: 40 }, (_, i) => ({
    participantKey: deriveParticipantKey('demo-seed-secret-32-chars', ldEvent.id, `did:me:demo_${i + 1}`),
    registeredAtIso: new Date(Date.UTC(2026, 11, 5, 0, i, 0)).toISOString(),
    ticketTier: '抽選標準票',
  }));
  const seedCommitment = createSeedCommitmentV1_1(ldEvent.id, secretSeed);
  const bundle = executeLotteryV1_1({
    config: {
      eventId: ldEvent.id,
      algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
      winnerQuota: 10,
      waitlistQuota: 10,
      seedCommitment,
      expectedBeaconRound: round,
    },
    participants,
    revealedSeed: secretSeed,
    beacon,
  });

  const ldRun: LotteryRunMemory = {
    eventId: ldEvent.id,
    seedCommitment,
    winnerQuota: 10,
    waitlistQuota: 10,
    expectedBeaconRound: round,
    participants,
    locked: true,
    participantMerkleRoot: bundle.participantMerkleRoot,
    bundle,
    registrantUserIds: Object.fromEntries(
      participants.map((p, i) => [p.participantKey, `demo-participant-${i + 1}`])
    ),
  };
  lotteryRuns.set(ldEvent.id, ldRun);

  // Replay the deposit lifecycle of the completed draw on the demo ledger: 40 synthetic registrants
  // locked 50 MEC, losers were refunded (NOT_SELECTED), winners/waitlist stay locked, and the bond was
  // returned because the draw happened before revealDeadline.
  const ldSeeded = eventService.getEvent(ldEvent.id);
  startQualifications(ldRun, Date.now(), new Date(ldSeeded.eventDate).getTime());
  if (depositService) {
    if (ldSeeded.revealDeadline) {
      depositService.lockBond({
        eventId: ldEvent.id,
        organizerId,
        amountMec: ldSeeded.organizerBondMec,
        revealDeadline: ldSeeded.revealDeadline,
      });
    }
    for (const p of participants) {
      depositService.lockDeposit({
        eventId: ldEvent.id,
        userId: ldRun.registrantUserIds![p.participantKey],
        participantKey: p.participantKey,
        amountMec: ldSeeded.depositAmountMec,
        source: 'LOTTERY_REGISTRATION',
      });
    }
    const keep = new Set([...bundle.winners, ...bundle.waitlist].map((k) => k.toLowerCase()));
    for (const p of participants) {
      if (!keep.has(p.participantKey.toLowerCase())) {
        depositService.refund(ldEvent.id, p.participantKey, 'NOT_SELECTED');
      }
    }
    depositService.returnBond(ldEvent.id);
  }
}
