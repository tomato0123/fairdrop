import { FastPassError, type FastPassServiceV2, type InMemoryAllocationRepository } from '@fairdrop/allocation';
import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import type { EventService } from '../services/events.js';
import type { NotificationService } from '../services/notifications.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

const queueJoinSchema = z.object({
  quantity: z.number().int().positive().default(1),
});

export function registerFastPassRoutes(
  app: FastifyInstance,
  deps: {
    fastPassService: FastPassServiceV2;
    allocationRepo: InMemoryAllocationRepository;
    eventService: EventService;
    authStore: AuthStore;
    notifications?: NotificationService;
    config: ApiConfig;
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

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

  function participantKeyFor(userId: string, eventId: string): string {
    return deriveParticipantKey(deps.config.PARTICIPANT_HMAC_SECRET, eventId, userId);
  }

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
      if (!deps.allocationRepo.getPoolSnapshot(eventId)) {
        const tt = ev.ticketTypes[0];
        deps.allocationRepo.setPoolConfig({
          eventId: ev.id,
          totalCapacity: tt.totalQuantity,
          fastPassQuota: tt.fastPassQuota,
          lotteryQuota: tt.lotteryQuota,
          maxPerUser: tt.maxPerUser,
          salesOpensAtMs: ev.salesOpensAt ? new Date(ev.salesOpensAt).getTime() : 0,
          reservationTtlMs: ev.paymentTtlSec * 1000,
          timeoutPolicy: ev.timeoutPolicy,
        });
      }
    } catch {
      return reply.code(404).send({ error: 'EVENT_NOT_FOUND', message: '找不到此活動' });
    }

    const idempotencyKey = request.headers['idempotency-key'] as string | undefined;
    const participantKey = participantKeyFor(session.userId, eventId);

    try {
      const res = await deps.fastPassService.enterQueue({
        eventId,
        participantKey,
        quantity: parsed.data.quantity,
        idempotencyKey,
        nowMs: getNow().getTime(),
      });

      if (!res.idempotentReplay) {
        deps.notifications?.push({
          userId: session.userId,
          type: 'FASTPASS_QUEUE',
          title: '已取得 FastPass 排隊序號',
          body: `序號 #${res.record.sequence}（狀態：${res.record.status}，數量：${res.record.quantity} 張）`,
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
    const participantKey = participantKeyFor(session.userId, eventId);

    const pool = deps.allocationRepo.getPoolSnapshot(eventId);
    const entry = await deps.allocationRepo.runInTransaction((tx) =>
      tx.findQueueByParticipant(eventId, participantKey)
    );
    return reply.send({ eventId, pool, entry });
  });
}
