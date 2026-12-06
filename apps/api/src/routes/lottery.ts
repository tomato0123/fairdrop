import crypto from 'node:crypto';
import {
  DRAND_QUICKNET_CHAIN_HASH,
  LOTTERY_ALGORITHM_VERSION_V1_1,
  buildMerkleTree,
  canonicalizeParticipants,
  createSeedCommitmentV1_1,
  drandRoundMessage,
  executeLotteryV1_1,
  serializeCanonicalLeaf,
  type DrandBeaconRecord,
  type FairDropLotteryBundleV1_1,
  type ParticipantEntry,
} from '@fairdrop/lottery';
import { bls12_381 } from '@noble/curves/bls12-381';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import type { DepositFlows } from '../services/deposit-flows.js';
import { DepositServiceError, type DepositService } from '../services/deposits.js';
import type { EventRecord, EventService } from '../services/events.js';
import {
  lotteryStanding,
  startQualifications,
  type LotteryRunQualificationView,
} from '../services/lottery-qualification.js';
import type { NotificationService } from '../services/notifications.js';
import type { ParticipantIdentityService } from '../services/participant-identity.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

export interface LotteryRunMemory extends LotteryRunQualificationView {
  eventId: string;
  seedCommitment: `0x${string}`;
  winnerQuota: number;
  waitlistQuota: number;
  expectedBeaconRound: number;
  participants: ParticipantEntry[];
  locked: boolean;
  participantMerkleRoot?: `0x${string}`;
  bundle?: FairDropLotteryBundleV1_1;
  /** participantKey -> userId of the registrant (for refunds, bond shares and notifications). */
  registrantUserIds?: Record<string, string>;
}

const initLotterySchema = z.object({
  secretSeed: z.string().min(16),
  winnerQuota: z.number().int().positive(),
  waitlistQuota: z.number().int().min(0),
  expectedBeaconRound: z.number().int().positive(),
});

const executeLotterySchema = z.object({
  revealedSeed: z.string().min(16).optional(),
  useSignedTestBeacon: z.boolean().optional(),
  beacon: z
    .object({
      name: z.string(),
      chainHash: z.string(),
      publicKeyHex: z.string(),
      round: z.number().int().positive(),
      randomness: z.string(),
      signature: z.string(),
    })
    .optional(),
});

/**
 * Participant Merkle root over the canonical (sorted) participant list. executeLotteryV1_1
 * canonicalizes before comparing, so a root built in registration order would not match it and
 * every draw with two or more participants would end as CANCELLED_INVALID_PARTICIPANT_ROOT.
 */
function participantRootOf(participants: ParticipantEntry[]): `0x${string}` {
  return buildMerkleTree(canonicalizeParticipants(participants).map(serializeCanonicalLeaf)).root;
}

export function registerLotteryRoutes(
  app: FastifyInstance,
  deps: {
    runs: Map<string, LotteryRunMemory>;
    eventService?: EventService;
    notifications?: NotificationService;
    authStore: AuthStore;
    config: ApiConfig;
    /** Demo-only: secret seeds of pre-seeded demo lotteries, retrievable by the event organizer in ME_ID_MODE=demo. */
    demoSeeds?: Map<string, string>;
    identity: ParticipantIdentityService;
    depositService?: DepositService;
    depositFlows?: DepositFlows;
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

  function findEvent(eventId: string): EventRecord | undefined {
    try {
      return deps.eventService?.getEvent(eventId);
    } catch {
      return undefined;
    }
  }

  /** Event-scoped clock (demo time travel moves it); falls back to real time. */
  function eventNowMs(eventId: string): number {
    return deps.depositFlows?.eventNowMs(eventId) ?? getNow().getTime();
  }

  /** Only the event's organizer may run lottery admin actions. Unknown events (no EventService record) are allowed for API-level tests. */
  function ensureOrganizer(session: { userId: string }, eventId: string, reply: any): boolean {
    if (!deps.eventService) return true;
    let organizerId: string | undefined;
    try {
      organizerId = deps.eventService.getEvent(eventId).organizerId;
    } catch {
      return true;
    }
    if (organizerId !== session.userId) {
      reply.code(403).send({ error: 'FORBIDDEN', message: '僅限此活動的主辦方操作抽籤' });
      return false;
    }
    return true;
  }

  async function requireSession(request: any, reply: any) {
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      reply.code(401).send({ error: 'UNAUTHORIZED', message: '請先連接錢包登入' });
      return null;
    }
    const session = await deps.authStore.findSessionByTokenHash(
      hashSessionToken(rawCookie, deps.config.SESSION_SECRET),
      getNow()
    );
    if (!session) {
      reply.code(401).send({ error: 'SESSION_EXPIRED', message: '登入已逾期，請重新登入' });
      return null;
    }
    return session;
  }


  app.post('/api/events/:id/lottery/init', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    if (!ensureOrganizer(session, eventId, reply)) return;
    if (deps.runs.has(eventId)) {
      return reply.code(409).send({
        error: 'LOTTERY_ALREADY_INITIALIZED',
        message: '此活動已公開 Seed Commitment，不可覆寫',
      });
    }
    const parsed = initLotterySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', details: parsed.error.flatten() });
    }

    const ev = findEvent(eventId);
    if (ev?.revealDeadline && eventNowMs(eventId) > new Date(ev.revealDeadline).getTime()) {
      return reply.code(409).send({
        error: 'REVEAL_DEADLINE_PASSED',
        message: '開獎期限已過，不能再公布 Seed Commitment',
      });
    }

    // SPEC §3: the organizer bond is locked together with the seed commitment.
    let bond = null;
    if (ev && deps.depositService && ev.revealDeadline) {
      try {
        bond = deps.depositService.lockBond({
          eventId,
          organizerId: ev.organizerId,
          amountMec: ev.organizerBondMec,
          revealDeadline: ev.revealDeadline,
        });
      } catch (err) {
        if (err instanceof DepositServiceError) {
          return reply.code(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    }

    const seedCommitment = createSeedCommitmentV1_1(eventId, parsed.data.secretSeed);
    const run: LotteryRunMemory = {
      eventId,
      seedCommitment,
      winnerQuota: parsed.data.winnerQuota,
      waitlistQuota: parsed.data.waitlistQuota,
      expectedBeaconRound: parsed.data.expectedBeaconRound,
      participants: [],
      locked: false,
      registrantUserIds: {},
    };
    deps.runs.set(eventId, run);

    await deps.authStore.writeAuditLog({
      actorId: session.userId,
      actorRole: session.role,
      action: 'LOTTERY_COMMIT_PUBLISHED',
      targetType: 'EVENT',
      targetId: eventId,
      summaryJson: JSON.stringify({ seedCommitment, expectedBeaconRound: run.expectedBeaconRound }),
    });

    return reply.code(201).send({
      eventId,
      seedCommitment,
      algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
      expectedBeaconRound: run.expectedBeaconRound,
      revealDeadline: ev?.revealDeadline,
      bond,
    });
  });

  app.post('/api/events/:id/lottery/register', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    const run = deps.runs.get(eventId);
    if (!run) {
      return reply.code(404).send({
        error: 'LOTTERY_NOT_INITIALIZED',
        message: '主辦方尚未初始化抽籤 Seed Commitment（請主辦方至活動管理頁先執行「初始化抽籤」）',
      });
    }
    if (run.locked || run.cancelledAtIso) {
      return reply.code(409).send({
        error: 'PARTICIPANTS_LOCKED',
        message: '此活動抽籤參與者名單已鎖定，無法再報名',
      });
    }

    const ev = findEvent(eventId);
    // One person = one entry: the key comes from the verified ME ID, not from the wallet.
    const keyRes = await deps.identity.participantKeyForSession(session, ev, eventId);
    if (!keyRes.ok) {
      return reply.code(keyRes.statusCode).send({ error: keyRes.error, message: keyRes.message });
    }
    const participantKey = keyRes.participantKey;

    if (run.participants.some((p) => p.participantKey === participantKey)) {
      return reply.code(409).send({
        error: 'DUPLICATE_REGISTRATION',
        message: '同一身分在此活動僅限報名抽籤一次，不可重複報名',
      });
    }

    // SPEC §2: registering locks the participant deposit (reused later by the order if they win).
    let deposit = null;
    if (ev && deps.depositService) {
      try {
        deposit = deps.depositService.lockDeposit({
          eventId,
          userId: session.userId,
          participantKey,
          amountMec: ev.depositAmountMec,
          source: 'LOTTERY_REGISTRATION',
        }).deposit;
      } catch (err) {
        if (err instanceof DepositServiceError) {
          return reply.code(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    }

    run.participants.push({
      participantKey,
      registeredAtIso: getNow().toISOString(),
      ticketTier: 'GA',
    });
    run.registrantUserIds = { ...(run.registrantUserIds ?? {}), [participantKey]: session.userId };

    deps.notifications?.push({
      userId: session.userId,
      type: 'LOTTERY_REGISTERED',
      title: '抽籤報名成功',
      body: `已登記參與抽籤（匿名識別碼 ${participantKey.slice(0, 14)}...）`,
    });

    return reply.code(201).send({ eventId, participantKey, count: run.participants.length, deposit });
  });

  app.post('/api/events/:id/lottery/lock', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    if (!ensureOrganizer(session, eventId, reply)) return;
    const run = deps.runs.get(eventId);
    if (!run) return reply.code(404).send({ error: 'LOTTERY_NOT_INITIALIZED' });

    run.locked = true;
    run.participantMerkleRoot = participantRootOf(run.participants);

    await deps.authStore.writeAuditLog({
      actorId: session.userId,
      actorRole: session.role,
      action: 'LOTTERY_PARTICIPANTS_LOCKED',
      targetType: 'EVENT',
      targetId: eventId,
      summaryJson: JSON.stringify({
        participantsCount: run.participants.length,
        participantMerkleRoot: run.participantMerkleRoot,
      }),
    });

    return reply.send({
      eventId,
      locked: true,
      participantsCount: run.participants.length,
      participantMerkleRoot: run.participantMerkleRoot,
    });
  });

  app.post('/api/events/:id/lottery/execute', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    if (!ensureOrganizer(session, eventId, reply)) return;
    const run = deps.runs.get(eventId);
    if (!run) return reply.code(404).send({ error: 'LOTTERY_NOT_INITIALIZED' });
    if (run.cancelledAtIso) {
      return reply.code(409).send({
        error: 'LOTTERY_CANCELLED',
        message: '此抽籤已因逾時未開獎而取消，不能再開獎',
      });
    }
    if (run.bundle) {
      return reply.code(409).send({
        error: 'LOTTERY_ALREADY_EXECUTED',
        message: '抽籤已完成並鎖定結果，不可重新抽籤或改寫',
      });
    }
    const ev = findEvent(eventId);
    if (ev?.revealDeadline && eventNowMs(eventId) > new Date(ev.revealDeadline).getTime()) {
      return reply.code(409).send({
        error: 'REVEAL_DEADLINE_PASSED',
        message: '已超過開獎期限，不能再開獎；任何人都可以取消此抽籤並分配保證金',
        revealDeadline: ev.revealDeadline,
      });
    }

    const parsed = executeLotterySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST' });
    }

    let beacon = parsed.data.beacon as DrandBeaconRecord | undefined;
    if (!beacon && parsed.data.useSignedTestBeacon) {
      const privKey = bls12_381.utils.randomPrivateKey();
      const pubKey = bls12_381.getPublicKey(privKey);
      const sig = bls12_381.sign(drandRoundMessage(run.expectedBeaconRound), privKey);
      beacon = {
        name: 'drand-quicknet-demo',
        chainHash: DRAND_QUICKNET_CHAIN_HASH,
        publicKeyHex: Buffer.from(pubKey).toString('hex'),
        round: run.expectedBeaconRound,
        randomness: crypto.createHash('sha256').update(sig).digest('hex'),
        signature: Buffer.from(sig).toString('hex'),
      };
    }

    run.locked = true;
    if (!run.participantMerkleRoot) {
      run.participantMerkleRoot = participantRootOf(run.participants);
    }

    const bundle = executeLotteryV1_1({
      config: {
        eventId,
        algorithmVersion: LOTTERY_ALGORITHM_VERSION_V1_1,
        winnerQuota: run.winnerQuota,
        waitlistQuota: run.waitlistQuota,
        seedCommitment: run.seedCommitment,
        expectedBeaconRound: run.expectedBeaconRound,
      },
      participants: run.participants,
      expectedParticipantRoot: run.participantMerkleRoot,
      revealedSeed: parsed.data.revealedSeed,
      beacon,
    });

    run.bundle = bundle;

    // SPEC §2/§3: a valid reveal before the deadline returns the bond; losers get their deposit back.
    // Waitlisted participants keep theirs locked until promoted or settled. An invalid reveal leaves
    // everything locked: after revealDeadline anyone can cancel-missing-reveal (bond slashed).
    let refundedCount = 0;
    let bond = deps.depositService?.getBond(eventId) ?? null;
    if (bundle.status === 'COMPLETED') {
      const keep = new Set([...bundle.winners, ...bundle.waitlist].map((k) => k.toLowerCase()));
      for (const p of run.participants) {
        if (keep.has(p.participantKey.toLowerCase())) continue;
        if (deps.depositService?.refund(eventId, p.participantKey, 'NOT_SELECTED')) refundedCount++;
      }
      bond = deps.depositService?.returnBond(eventId) ?? null;
      startQualifications(
        run,
        eventNowMs(eventId),
        ev ? new Date(ev.eventDate).getTime() : Number.MAX_SAFE_INTEGER
      );
    }

    await deps.authStore.writeAuditLog({
      actorId: session.userId,
      actorRole: session.role,
      action: 'LOTTERY_EXECUTED',
      targetType: 'EVENT',
      targetId: eventId,
      summaryJson: JSON.stringify({
        status: bundle.status,
        winnerCount: bundle.winnerCount,
        resultMerkleRoot: bundle.resultMerkleRoot,
      }),
    });

    return reply.send({ ...bundle, refundedCount, bond });
  });

  // SPEC §3: any signed-in user may cancel a lottery whose organizer missed revealDeadline.
  app.post('/api/events/:id/lottery/cancel-missing-reveal', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    if (!deps.depositFlows) return reply.code(503).send({ error: 'SERVICE_UNAVAILABLE' });
    const res = deps.depositFlows.cancelMissingReveal(eventId);
    if (res.statusCode === 200) {
      await deps.authStore.writeAuditLog({
        actorId: session.userId,
        actorRole: session.role,
        action: 'LOTTERY_CANCELLED_MISSING_REVEAL',
        targetType: 'EVENT',
        targetId: eventId,
        summaryJson: JSON.stringify(res.body),
      });
    }
    return reply.code(res.statusCode).send(res.body);
  });

  app.get('/api/events/:id/lottery/demo-seed', async (request, reply) => {
    if (deps.config.ME_ID_MODE !== 'demo') {
      return reply.code(404).send({ error: 'NOT_FOUND' });
    }
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    if (!ensureOrganizer(session, eventId, reply)) return;
    const secretSeed = deps.demoSeeds?.get(eventId);
    if (!secretSeed) return reply.code(404).send({ error: 'DEMO_SEED_NOT_FOUND' });
    return reply.send({ eventId, secretSeed, isDemo: true });
  });

  app.get('/api/events/:id/lottery', async (request, reply) => {
    const { id: eventId } = request.params as { id: string };
    const run = deps.runs.get(eventId);
    if (!run) return reply.code(404).send({ error: 'LOTTERY_NOT_FOUND' });

    let myParticipantKey: string | undefined;
    let myRegistered = false;
    let myStanding: ReturnType<typeof lotteryStanding> | undefined;
    const ev = findEvent(eventId);
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (rawCookie) {
      const session = await deps.authStore.findSessionByTokenHash(
        hashSessionToken(rawCookie, deps.config.SESSION_SECRET),
        getNow()
      );
      if (session) {
        const key = await deps.identity.peekParticipantKey(session.userId, ev, eventId);
        if (key && run.participants.some((p) => p.participantKey === key)) {
          myParticipantKey = key;
          myRegistered = true;
          myStanding = lotteryStanding(run, key);
        }
      }
    }

    return reply.send({
      eventId: run.eventId,
      seedCommitment: run.seedCommitment,
      winnerQuota: run.winnerQuota,
      waitlistQuota: run.waitlistQuota,
      expectedBeaconRound: run.expectedBeaconRound,
      participantsCount: run.participants.length,
      locked: run.locked,
      participantMerkleRoot: run.participantMerkleRoot,
      status: run.cancelledAtIso
        ? 'CANCELLED_MISSING_REVEAL'
        : (run.bundle?.status ?? (run.locked ? 'PARTICIPANTS_LOCKED' : 'REGISTRATION_OPEN')),
      myRegistered,
      myParticipantKey,
      revealDeadline: ev?.revealDeadline,
      revealOverdue: deps.depositFlows?.isRevealOverdue(eventId) ?? false,
      cancelledAtIso: run.cancelledAtIso,
      // WINNER / PROMOTED may buy until myQualificationDeadline; WAITLISTED waits for promotion.
      myQualification: myStanding?.standing,
      myQualificationDeadline:
        myStanding?.deadlineMs !== undefined ? new Date(myStanding.deadlineMs).toISOString() : undefined,
      myDeposit:
        myParticipantKey && deps.depositService
          ? (deps.depositService.getLatest(eventId, myParticipantKey) ?? null)
          : undefined,
    });
  });

  app.get('/api/events/:id/lottery/results', async (request, reply) => {
    const { id: eventId } = request.params as { id: string };
    const run = deps.runs.get(eventId);
    if (!run?.bundle) return reply.code(404).send({ error: 'RESULTS_NOT_READY' });
    return reply.send({
      eventId,
      status: run.bundle.status,
      winnerCount: run.bundle.winnerCount,
      waitlistCount: run.bundle.waitlistCount,
      winners: run.bundle.winners,
      waitlist: run.bundle.waitlist,
      resultMerkleRoot: run.bundle.resultMerkleRoot,
    });
  });

  app.get('/api/events/:id/lottery/verify-bundle', async (request, reply) => {
    const { id: eventId } = request.params as { id: string };
    const run = deps.runs.get(eventId);
    if (!run?.bundle) return reply.code(404).send({ error: 'BUNDLE_NOT_READY' });
    return reply.send(run.bundle);
  });

  app.get('/api/events/:id/lottery/proof/:participantId', async (request, reply) => {
    const { id: eventId, participantId } = request.params as {
      id: string;
      participantId: string;
    };
    const run = deps.runs.get(eventId);
    if (!run?.bundle) return reply.code(404).send({ error: 'BUNDLE_NOT_READY' });

    const idx = run.bundle.canonicalParticipants.findIndex(
      (p) => p.participantKey.toLowerCase() === participantId.toLowerCase()
    );
    if (idx === -1) return reply.code(404).send({ error: 'PARTICIPANT_NOT_FOUND' });

    const tree = buildMerkleTree(run.bundle.canonicalParticipants.map(serializeCanonicalLeaf));
    return reply.send({
      eventId,
      participantKey: run.bundle.canonicalParticipants[idx].participantKey,
      leaf: serializeCanonicalLeaf(run.bundle.canonicalParticipants[idx]),
      root: tree.root,
      proof: tree.getProof(idx),
    });
  });
}
