import crypto from 'node:crypto';
import {
  DRAND_QUICKNET_CHAIN_HASH,
  LOTTERY_ALGORITHM_VERSION_V1_1,
  buildMerkleTree,
  createSeedCommitmentV1_1,
  drandRoundMessage,
  executeLotteryV1_1,
  serializeCanonicalLeaf,
  type DrandBeaconRecord,
  type FairDropLotteryBundleV1_1,
  type ParticipantEntry,
} from '@fairdrop/lottery';
import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import { bls12_381 } from '@noble/curves/bls12-381';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import type { EventService } from '../services/events.js';
import type { NotificationService } from '../services/notifications.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

export interface LotteryRunMemory {
  eventId: string;
  seedCommitment: `0x${string}`;
  winnerQuota: number;
  waitlistQuota: number;
  expectedBeaconRound: number;
  participants: ParticipantEntry[];
  locked: boolean;
  participantMerkleRoot?: `0x${string}`;
  bundle?: FairDropLotteryBundleV1_1;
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
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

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

  function participantKeyFor(userId: string, eventId: string): string {
    return deriveParticipantKey(deps.config.PARTICIPANT_HMAC_SECRET, eventId, userId);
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

    const seedCommitment = createSeedCommitmentV1_1(eventId, parsed.data.secretSeed);
    const run: LotteryRunMemory = {
      eventId,
      seedCommitment,
      winnerQuota: parsed.data.winnerQuota,
      waitlistQuota: parsed.data.waitlistQuota,
      expectedBeaconRound: parsed.data.expectedBeaconRound,
      participants: [],
      locked: false,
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
    if (run.locked) {
      return reply.code(409).send({
        error: 'PARTICIPANTS_LOCKED',
        message: '此活動抽籤參與者名單已鎖定，無法再報名',
      });
    }

    const participantKey = participantKeyFor(session.userId, eventId);

    if (run.participants.some((p) => p.participantKey === participantKey)) {
      return reply.code(409).send({
        error: 'DUPLICATE_REGISTRATION',
        message: '同一身分在此活動僅限報名抽籤一次，不可重複報名',
      });
    }
    run.participants.push({
      participantKey,
      registeredAtIso: getNow().toISOString(),
      ticketTier: 'GA',
    });

    deps.notifications?.push({
      userId: session.userId,
      type: 'LOTTERY_REGISTERED',
      title: '抽籤報名成功',
      body: `已登記參與抽籤（匿名識別碼 ${participantKey.slice(0, 14)}...）`,
    });

    return reply.code(201).send({ eventId, participantKey, count: run.participants.length });
  });

  app.post('/api/events/:id/lottery/lock', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    if (!ensureOrganizer(session, eventId, reply)) return;
    const run = deps.runs.get(eventId);
    if (!run) return reply.code(404).send({ error: 'LOTTERY_NOT_INITIALIZED' });

    run.locked = true;
    const tree = buildMerkleTree(run.participants.map(serializeCanonicalLeaf));
    run.participantMerkleRoot = tree.root;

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
    if (run.bundle) {
      return reply.code(409).send({
        error: 'LOTTERY_ALREADY_EXECUTED',
        message: '抽籤已完成並鎖定結果，不可重新抽籤或改寫',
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
      run.participantMerkleRoot = buildMerkleTree(
        run.participants.map(serializeCanonicalLeaf)
      ).root;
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

    return reply.send(bundle);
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
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (rawCookie) {
      const session = await deps.authStore.findSessionByTokenHash(
        hashSessionToken(rawCookie, deps.config.SESSION_SECRET),
        getNow()
      );
      if (session) {
        const key = participantKeyFor(session.userId, eventId);
        if (run.participants.some((p) => p.participantKey === key)) {
          myParticipantKey = key;
          myRegistered = true;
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
      status: run.bundle?.status ?? (run.locked ? 'PARTICIPANTS_LOCKED' : 'REGISTRATION_OPEN'),
      myRegistered,
      myParticipantKey,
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
