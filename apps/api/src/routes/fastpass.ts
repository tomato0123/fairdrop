import crypto from 'node:crypto';
import { FastPassError, type FastPassServiceV2, type InMemoryAllocationRepository } from '@fairdrop/allocation';
import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import type { TicketingServiceV2 } from '@fairdrop/ticketing';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import type { EventRecord, EventService } from '../services/events.js';
import type { DepositFlows } from '../services/deposit-flows.js';
import type { NotificationService } from '../services/notifications.js';
import type { ParticipantIdentityService } from '../services/participant-identity.js';
import {
  HEARTBEAT_GRACE_MS,
  HEARTBEAT_TIMEOUT_MS,
  type ExpirySweeper,
} from '../services/expiry-sweeper.js';
import type { VenueSeatService } from '../services/venue-seats.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

export { HEARTBEAT_GRACE_MS, HEARTBEAT_TIMEOUT_MS };

const queueJoinSchema = z.object({
  quantity: z.number().int().positive().default(1),
  stageInWaitingRoom: z.boolean().optional(),
});

const demoExceptionSchema = z.object({
  scenario: z.enum([
    'SEED_CROWD',
    'ENTER_DISCONNECT_GRACE',
    'EXCEED_DISCONNECT_GRACE',
    'EXPIRE_MY_PENDING_ORDER',
  ]),
});

export function registerFastPassRoutes(
  app: FastifyInstance,
  deps: {
    fastPassService: FastPassServiceV2;
    allocationRepo: InMemoryAllocationRepository;
    eventService: EventService;
    ticketingService?: TicketingServiceV2;
    venueSeatService?: VenueSeatService;
    expirySweeper?: ExpirySweeper;
    authStore: AuthStore;
    notifications?: NotificationService;
    config: ApiConfig;
    identity: ParticipantIdentityService;
    depositFlows?: DepositFlows;
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

  async function optionalSession(request: any) {
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie) return null;
    return deps.authStore.findSessionByTokenHash(
      hashSessionToken(rawCookie, deps.config.SESSION_SECRET),
      getNow()
    );
  }

  async function requireSession(request: any, reply: any) {
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      reply.code(401).send({ error: 'UNAUTHORIZED', message: '請先連接錢包登入後再加入排隊' });
      return null;
    }
    const session = await deps.authStore.findSessionByTokenHash(
      hashSessionToken(rawCookie, deps.config.SESSION_SECRET),
      getNow()
    );
    if (!session) {
      reply.code(401).send({ error: 'SESSION_EXPIRED', message: '登入已逾期，請重新簽章登入' });
      return null;
    }
    return session;
  }

  function findEvent(eventId: string): EventRecord | undefined {
    try {
      return deps.eventService.getEvent(eventId);
    } catch {
      return undefined;
    }
  }

  /**
   * participantKey from the verified ME ID (one person = one queue slot across wallets). Sends
   * ME_ID_REQUIRED / ME_ID_LOOKUP_FAILED and returns null when the event requires an ME ID that
   * cannot be confirmed.
   */
  async function participantKeyOrReply(
    session: { userId: string; address: string },
    eventId: string,
    reply: any
  ): Promise<string | null> {
    const res = await deps.identity.participantKeyForSession(session, findEvent(eventId), eventId);
    if (!res.ok) {
      reply.code(res.statusCode).send({ error: res.error, message: res.message });
      return null;
    }
    return res.participantKey;
  }

  function ensurePoolInitialized(ev: EventRecord): void {
    if (!deps.allocationRepo.getPoolSnapshot(ev.id)) {
      const totalCapacity = ev.ticketTypes.reduce((s, t) => s + t.totalQuantity, 0);
      const fastPassQuota = ev.ticketTypes.reduce((s, t) => s + t.fastPassQuota, 0);
      const lotteryQuota = ev.ticketTypes.reduce((s, t) => s + t.lotteryQuota, 0);
      const maxPerUser = Math.max(...ev.ticketTypes.map((t) => t.maxPerUser));
      deps.allocationRepo.setPoolConfig({
        eventId: ev.id,
        totalCapacity,
        fastPassQuota,
        lotteryQuota,
        maxPerUser,
        salesOpensAtMs: ev.salesOpensAt ? new Date(ev.salesOpensAt).getTime() : 0,
        reservationTtlMs: ev.paymentTtlSec * 1000,
        timeoutPolicy: ev.timeoutPolicy,
      });
    }
  }

  // PRD v2.1 §1.5 & §18.2: Venue zones, seats status, and §13.4 release audit feed
  app.get('/api/events/:id/venue', async (request, reply) => {
    const { id: eventId } = request.params as { id: string };
    try {
      const ev = deps.eventService.getEvent(eventId);
      if (!deps.venueSeatService) {
        return reply.code(503).send({ error: 'VENUE_SERVICE_UNAVAILABLE' });
      }
      const session = await optionalSession(request);
      await deps.expirySweeper?.sweepEvent(eventId, getNow().getTime());
      return deps.venueSeatService.getVenueSnapshot(ev, session?.userId);
    } catch {
      return reply.code(404).send({ error: 'EVENT_NOT_FOUND', message: '找不到此活動' });
    }
  });

  app.post('/api/events/:id/queue', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const { id: eventId } = request.params as { id: string };
    const parsed = queueJoinSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', message: '購票數量格式不正確' });
    }

    try {
      const ev = deps.eventService.getEvent(eventId);
      if (ev.allocationMode === 'LUCKYDRAW') {
        return reply.code(409).send({
          error: 'FASTPASS_NOT_SUPPORTED',
          message: '此活動為純抽籤（LUCKYDRAW）模式，不提供 FastPass 排隊',
        });
      }
      if (ev.status !== 'SALES_OPEN' && ev.status !== 'PUBLISHED') {
        return reply.code(409).send({
          error: 'SALES_NOT_OPEN',
          message: `目前活動狀態為「${ev.status}」，尚未開放 FastPass 排隊購票`,
        });
      }
      ensurePoolInitialized(ev);
    } catch {
      return reply.code(404).send({ error: 'EVENT_NOT_FOUND', message: '找不到此活動' });
    }

    const idempotencyKey = request.headers['idempotency-key'] as string | undefined;
    const participantKey = await participantKeyOrReply(session, eventId, reply);
    if (!participantKey) return;

    try {
      const res = await deps.fastPassService.enterQueue({
        eventId,
        participantKey,
        quantity: parsed.data.quantity,
        idempotencyKey,
        stageInWaitingRoom: parsed.data.stageInWaitingRoom ?? false,
        nowMs: getNow().getTime(),
      });

      if (!res.idempotentReplay) {
        // PRD v2.1 §7.5 & §22.1: Do not expose raw queue sequence number in buyer-facing notifications
        deps.notifications?.push({
          userId: session.userId,
          type: 'FASTPASS_QUEUE',
          title: res.record.status === 'WAITLISTED' ? '已列入候補' : '已取得購票資格',
          body:
            res.record.status === 'WAITLISTED'
              ? '目前名額已滿，有名額釋出時會依序自動遞補並通知您。'
              : res.record.status === 'WAITING'
                ? '您已進入排隊，輪到您時會自動進入選位。'
                : '輪到您了！請回到購票頁選擇座位。',
        });
      }

      return reply.send(res);
    } catch (err) {
      if (err instanceof FastPassError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/events/:id/queue/status', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    const participantKey = await deps.identity.peekParticipantKey(session.userId, findEvent(eventId), eventId);
    const nowMs = getNow().getTime();

    await deps.expirySweeper?.sweepEvent(eventId, nowMs);
    const pool = deps.allocationRepo.getPoolSnapshot(eventId);
    const entry = participantKey
      ? await deps.allocationRepo.runInTransaction((tx) => tx.findQueueByParticipant(eventId, participantKey))
      : null;

    let connectionHealth: 'IDLE' | 'CONNECTED' | 'GRACE_PERIOD_RECOVERABLE' | 'ABANDONED' = 'IDLE';
    let remainingGraceSec = 0;

    if (entry) {
      if (entry.status === 'ABANDONED') {
        connectionHealth = 'ABANDONED';
      } else if (entry.status === 'WAITING') {
        const lastHb = entry.lastHeartbeatAtMs ?? entry.issuedAtMs;
        const elapsed = nowMs - lastHb;
        if (elapsed > HEARTBEAT_TIMEOUT_MS + HEARTBEAT_GRACE_MS) {
          connectionHealth = 'ABANDONED';
        } else if (elapsed > HEARTBEAT_TIMEOUT_MS) {
          connectionHealth = 'GRACE_PERIOD_RECOVERABLE';
          remainingGraceSec = Math.max(
            0,
            Math.ceil((HEARTBEAT_TIMEOUT_MS + HEARTBEAT_GRACE_MS - elapsed) / 1000)
          );
        } else {
          connectionHealth = 'CONNECTED';
        }
      } else {
        connectionHealth = 'CONNECTED';
      }
    }

    // PRD v2.1 §7.5: publicView hides raw sequence while entry remains backwards-compatible
    const publicView = entry
      ? {
          status: entry.status,
          quantity: entry.quantity,
          expiresAtMs: entry.expiresAtMs,
          connectionHealth,
          remainingGraceSec,
          heartbeatTimeoutSec: HEARTBEAT_TIMEOUT_MS / 1000,
          gracePeriodSec: HEARTBEAT_GRACE_MS / 1000,
        }
      : null;

    return reply.send({ eventId, pool, entry, publicView });
  });

  // PRD v2.1 §7.5 & §13.5: Queue heartbeat & within-grace-period recovery
  app.post('/api/events/:id/queue/heartbeat', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    const participantKey = await participantKeyOrReply(session, eventId, reply);
    if (!participantKey) return;
    const nowMs = getNow().getTime();

    try {
      const res = await deps.fastPassService.recordHeartbeat({
        eventId,
        participantKey,
        heartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
        gracePeriodMs: HEARTBEAT_GRACE_MS,
        nowMs,
      });

      if (res.connectionHealth === 'ABANDONED') {
        deps.venueSeatService?.recordQueueReleaseLog({
          eventId,
          reason: 'QUEUE_HEARTBEAT_ABANDONED',
          poolType: 'FASTPASS',
          releasedParticipantKey: participantKey,
          nowIso: new Date(nowMs).toISOString(),
        });
      } else if (res.recoveredFromGrace) {
        deps.notifications?.push({
          userId: session.userId,
          type: 'QUEUE_RECOVERED',
          title: '排隊資格已恢復',
          body: '您已在失聯寬限期內重新連線，原排隊資格繼續有效。',
        });
      }

      return reply.send({
        status: res.record.status,
        recoveredFromGrace: res.recoveredFromGrace,
        connectionHealth: res.connectionHealth,
      });
    } catch (err) {
      if (err instanceof FastPassError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  // PRD v2.1 §7.5: Advance from WAITING room into PURCHASE_AVAILABLE (seat selection)
  app.post('/api/events/:id/queue/advance', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    const participantKey = await participantKeyOrReply(session, eventId, reply);
    if (!participantKey) return;

    try {
      const updated = await deps.fastPassService.advanceWaitingParticipant({
        eventId,
        participantKey,
        nowMs: getNow().getTime(),
      });
      if (updated.status === 'PURCHASE_AVAILABLE') {
        deps.notifications?.push({
          userId: session.userId,
          type: 'PURCHASE_AVAILABLE',
          title: '已取得選位購票資格',
          body: '輪到您進場選位！請於有效期限內選擇場館座位並建立訂單。',
        });
      }
      return reply.send({ status: updated.status, expiresAtMs: updated.expiresAtMs });
    } catch (err) {
      if (err instanceof FastPassError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  // PRD v2.1 §6.1, §7.5, §13.5: Voluntary leave queue
  app.post('/api/events/:id/queue/leave', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    const participantKey = await participantKeyOrReply(session, eventId, reply);
    if (!participantKey) return;
    const nowMs = getNow().getTime();

    const { releasedEntry, promotedEntry } =
      await deps.fastPassService.cancelOrReleaseParticipantSlot({
        eventId,
        participantKey,
        newStatus: 'CANCELLED',
        reason: 'USER_LEFT_QUEUE',
        nowMs,
      });

    if (!releasedEntry) {
      return reply.code(404).send({ error: 'QUEUE_NOT_FOUND', message: '目前沒有進行中的排隊紀錄' });
    }

    const log = deps.venueSeatService?.recordQueueReleaseLog({
      eventId,
      reason: 'USER_LEFT_QUEUE',
      poolType: 'FASTPASS',
      releasedParticipantKey: participantKey,
      promotedParticipantKey: promotedEntry?.participantKey,
      nowIso: new Date(nowMs).toISOString(),
    });

    deps.notifications?.push({
      userId: session.userId,
      type: 'QUEUE_CANCELLED',
      title: '已主動離開排隊',
      body: '您的排隊資格已取消，名額已依規則釋出。',
    });

    return reply.send({
      ok: true,
      status: 'CANCELLED',
      promotedWaitlist: Boolean(promotedEntry),
      releaseLog: log,
    });
  });

  // Demo Exception Simulator for live presentation of PRD v2.1 edge cases
  app.post('/api/events/:id/demo/simulate-exception', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id: eventId } = request.params as { id: string };
    const parsed = demoExceptionSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST' });
    }

    let ev: EventRecord;
    try {
      ev = deps.eventService.getEvent(eventId);
      ensurePoolInitialized(ev);
    } catch {
      return reply.code(404).send({ error: 'EVENT_NOT_FOUND' });
    }

    const nowMs = getNow().getTime();
    const myParticipantKey = await participantKeyOrReply(session, eventId, reply);
    if (!myParticipantKey) return;
    const scenario = parsed.data.scenario;

    if (scenario === 'SEED_CROWD') {
      if (!deps.venueSeatService || !deps.ticketingService) {
        return reply.code(503).send({ error: 'SERVICE_UNAVAILABLE' });
      }
      const snap = deps.venueSeatService.getVenueSnapshot(ev);
      const available = snap.seats.filter((s) => s.status === 'AVAILABLE');
      let seededSold = 0;
      let seededReserved = 0;

      // Reserve & settle 3 sold seats + 2 pending reserved seats from crowd bots
      if (available.length >= 5) {
        const soldGroup = available.slice(0, 2);
        const soldOrdId = `demo-sold-${crypto.randomUUID()}`;
        await deps.venueSeatService.reserveSeats({
          ev,
          userId: 'demo-crowd-buyer-1',
          orderId: soldOrdId,
          seatIds: soldGroup.map((s) => s.seatId),
          expiresAtMs: nowMs + 900_000,
        });
        await deps.venueSeatService.confirmOrderSeatsSold(eventId, soldOrdId);
        seededSold += soldGroup.length;

        const holdGroup = available.slice(2, 4);
        const holdOrdId = `demo-hold-${crypto.randomUUID()}`;
        await deps.venueSeatService.reserveSeats({
          ev,
          userId: 'demo-crowd-buyer-2',
          orderId: holdOrdId,
          seatIds: holdGroup.map((s) => s.seatId),
          expiresAtMs: nowMs + 600_000,
        });
        seededReserved += holdGroup.length;
      }

      // Add 2 WAITLISTED participants so cancelling/expiring an order visibly promotes Waitlist #1
      for (let i = 1; i <= 2; i++) {
        const waitKey = deriveParticipantKey(
          deps.config.PARTICIPANT_HMAC_SECRET,
          eventId,
          `demo-waitlist-user-${Date.now()}-${i}`
        );
        await deps.allocationRepo.runInTransaction(async (tx) => {
          const seq = await tx.getNextSequence(eventId);
          await tx.saveQueueRecord({
            id: crypto.randomUUID(),
            eventId,
            participantKey: waitKey,
            quantity: 1,
            sequence: seq,
            tokenHash: `demo-waitlist-${seq}`,
            status: 'WAITLISTED',
            issuedAtMs: nowMs,
            expiresAtMs: nowMs + 900_000,
            lastHeartbeatAtMs: nowMs,
          });
        });
      }

      return reply.send({
        ok: true,
        message: `已模擬場館搶票人潮：新增 ${seededSold} 席已售出（紅）、${seededReserved} 席他人保留中（黃），以及 2 位排隊候補者等待遞補！`,
      });
    }

    if (scenario === 'ENTER_DISCONNECT_GRACE') {
      const entry = await deps.allocationRepo.runInTransaction((tx) =>
        tx.findQueueByParticipant(eventId, myParticipantKey)
      );
      if (!entry || entry.status !== 'WAITING') {
        return reply.code(409).send({
          error: 'NOT_IN_WAITING_STATE',
          message: '請先以「排隊等候室 (WAITING)」模式加入排隊，才能測試排隊斷線寬限期',
        });
      }
      // Move lastHeartbeatAtMs back 22s (> 15s timeout, within 15s+20s=35s grace window)
      await deps.allocationRepo.runInTransaction((tx) =>
        tx.updateQueueStatus(entry.id, 'WAITING', entry.expiresAtMs, nowMs - 22_000)
      );
      return reply.send({
        ok: true,
        message: '已模擬網路斷線 22 秒（進入失聯寬限期）！現在點選「重新連線恢復排隊」即可驗證原資格無縫恢復。',
      });
    }

    if (scenario === 'EXCEED_DISCONNECT_GRACE') {
      const entry = await deps.allocationRepo.runInTransaction((tx) =>
        tx.findQueueByParticipant(eventId, myParticipantKey)
      );
      if (!entry || entry.status !== 'WAITING') {
        return reply.code(409).send({
          error: 'NOT_IN_WAITING_STATE',
          message: '請先處於「排隊中 (WAITING)」狀態，才能測試超過寬限期失聯釋出（RESERVED 訂單受斷線保護不會被取消！）',
        });
      }
      await deps.allocationRepo.runInTransaction((tx) =>
        tx.updateQueueStatus(entry.id, 'WAITING', entry.expiresAtMs, nowMs - 45_000)
      );
      const swept = await deps.fastPassService.sweepAbandonedWaiting({
        eventId,
        heartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
        gracePeriodMs: HEARTBEAT_GRACE_MS,
        nowMs,
      });
      deps.venueSeatService?.recordQueueReleaseLog({
        eventId,
        reason: 'QUEUE_HEARTBEAT_ABANDONED',
        poolType: 'FASTPASS',
        releasedParticipantKey: myParticipantKey,
        promotedParticipantKey: swept.promotedParticipantKeys[0],
        nowIso: new Date(nowMs).toISOString(),
      });
      return reply.send({
        ok: true,
        message: '已模擬斷線超過 35 秒寬限期：排隊資格已判定為 ABANDONED（失聯離開），並自動釋出佇列位置！',
      });
    }

    if (scenario === 'EXPIRE_MY_PENDING_ORDER') {
      if (!deps.ticketingService) {
        return reply.code(503).send({ error: 'SERVICE_UNAVAILABLE' });
      }
      const myOrders = deps.ticketingService.listOrdersByUser(session.userId);
      const pending = myOrders.find((o) => o.eventId === eventId && o.status === 'PENDING');
      if (!pending) {
        return reply.code(409).send({
          error: 'NO_PENDING_ORDER',
          message: '目前沒有待付款（PENDING）的保留座位訂單可模擬逾時',
        });
      }

      await deps.ticketingService.forceExpireOrderDeadlineForDemo(pending.id, nowMs);
      const { promotedEntry } = await deps.fastPassService.cancelOrReleaseParticipantSlot({
        eventId,
        participantKey: myParticipantKey,
        newStatus: 'EXPIRED',
        reason: 'PAYMENT_TIMEOUT',
        nowMs,
      });
      const releaseLog = await deps.venueSeatService?.releaseOrderSeats({
        eventId,
        orderId: pending.id,
        reason: 'PAYMENT_TIMEOUT',
        poolType: 'FASTPASS',
        releasedParticipantKey: myParticipantKey,
        promotedParticipantKey: promotedEntry?.participantKey,
        nowIso: new Date(nowMs).toISOString(),
      });
      const depositRefund = deps.depositFlows?.releaseAfterOrderEnded(eventId, pending.participantKey) ?? null;

      deps.notifications?.push({
        userId: session.userId,
        type: 'ORDER_EXPIRED',
        title: '付款期限屆滿，保留座位已釋出',
        body: `訂單逾時未付款，座位 ${
          pending.seatIds?.join(', ') || '名額'
        } 已釋出${promotedEntry ? '並自動遞補下一位候補者' : ''}。`,
      });

      return reply.send({
        ok: true,
        expiredOrderId: pending.id,
        promotedWaitlist: Boolean(promotedEntry),
        depositRefund,
        releaseLog,
        message: `已模擬付款逾時（EXPIRED）：保留座位 ${
          pending.seatIds?.join(', ') || ''
        } 已立即變回綠色可售，${promotedEntry ? '且候補第 1 順位已自動遞補取得購票權！' : '名額已釋回池中！'}`,
      });
    }
  });
}
