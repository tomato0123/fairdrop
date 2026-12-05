import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import { TicketingError, type TicketingServiceV2 } from '@fairdrop/ticketing';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import type { NotificationService } from '../services/notifications.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

const createOrderSchema = z.object({
  eventId: z.string().min(1),
  ticketTypeId: z.string().min(1),
  quantity: z.number().int().positive().default(1),
  unitPriceCents: z.number().int().min(0),
});

const mockPaymentSchema = z.object({
  outcome: z.enum(['SUCCESS', 'FAILED']),
});

const transferRequestSchema = z.object({
  toUserId: z.string().optional(),
  toAddress: z.string().optional(),
  toParticipantKey: z.string().optional(),
});

const checkInSchema = z.object({
  qr: z.object({
    ticketId: z.string().min(1),
    nonce: z.string().min(1),
    tokenVersion: z.number().int().positive(),
    signature: z.string().min(1),
  }),
  scannerEventId: z.string().min(1),
  scannerId: z.string().min(1),
});

export function registerTicketingRoutes(
  app: FastifyInstance,
  deps: {
    ticketingService: TicketingServiceV2;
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

  app.get('/api/orders', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    return { items: deps.ticketingService.listOrdersByUser(session.userId) };
  });

  app.get('/api/orders/:id', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    try {
      return deps.ticketingService.getOrderById(id, session.userId);
    } catch (err) {
      if (err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/orders', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const parsed = createOrderSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST' });
    }

    const idempotencyKey =
      (request.headers['idempotency-key'] as string | undefined) ||
      `${session.userId}:${parsed.data.eventId}:${Date.now()}`;

    const order = await deps.ticketingService.createOrder({
      userId: session.userId,
      eventId: parsed.data.eventId,
      ticketTypeId: parsed.data.ticketTypeId,
      participantKey: participantKeyFor(session.userId, parsed.data.eventId),
      quantity: parsed.data.quantity,
      unitPriceCents: parsed.data.unitPriceCents,
      idempotencyKey,
      nowMs: getNow().getTime(),
    });

    deps.notifications?.push({
      userId: session.userId,
      type: 'ORDER_CREATED',
      title: '訂單已建立（待模擬付款）',
      body: `訂單 ${order.id.slice(0, 8)}... 已保留，請於期限內完成 Demo 模擬付款。`,
    });

    return reply.code(201).send(order);
  });

  app.post('/api/orders/:id/cancel', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    try {
      return await deps.ticketingService.cancelOrder(id, session.userId);
    } catch (err) {
      if (err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/orders/:id/mock-payment', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;

    const { id } = request.params as { id: string };
    const parsed = mockPaymentSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' });

    try {
      deps.ticketingService.getOrderById(id, session.userId);
      const res = await deps.ticketingService.settleMockPayment({
        orderId: id,
        outcome: parsed.data.outcome,
        settlementAuthSecret: deps.config.SESSION_SECRET,
        nowMs: getNow().getTime(),
      });

      deps.notifications?.push({
        userId: session.userId,
        type: parsed.data.outcome === 'SUCCESS' ? 'PAYMENT_SUCCESS' : 'PAYMENT_FAILED',
        title: parsed.data.outcome === 'SUCCESS' ? 'Demo 模擬付款成功' : 'Demo 模擬付款失敗',
        body:
          parsed.data.outcome === 'SUCCESS'
            ? `已發行 ${res.tickets.length} 張電子票券，可至「我的票券」檢視 QR Code。`
            : '模擬付款失敗，票券未發行。',
      });

      return reply.send(res);
    } catch (err) {
      if (err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/orders/:id/mock-refund', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    try {
      deps.ticketingService.getOrderById(id, session.userId);
      const refunded = await deps.ticketingService.mockRefundOrder(id, deps.config.SESSION_SECRET);
      deps.notifications?.push({
        userId: session.userId,
        type: 'ORDER_REFUNDED',
        title: 'Demo 模擬退款完成',
        body: `訂單 ${id.slice(0, 8)}... 已標記為 REFUNDED，對應票券已同步撤銷（REVOKED）。`,
      });
      return refunded;
    } catch (err) {
      if (err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/tickets', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    return { items: deps.ticketingService.listTicketsByUser(session.userId) };
  });

  app.get('/api/tickets/:id', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    try {
      return deps.ticketingService.getTicketById(id, session.userId);
    } catch (err) {
      if (err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/tickets/:id/qr', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    try {
      return deps.ticketingService.generateQrToken(id, session.userId);
    } catch (err) {
      if (err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/transfers', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    return { items: deps.ticketingService.listTransfersForUser(session.userId) };
  });

  app.post('/api/tickets/:id/transfer', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    const parsed = transferRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' });

    let resolvedToUserId = parsed.data.toUserId;
    if (!resolvedToUserId && parsed.data.toAddress) {
      let found = await deps.authStore.findUserIdByAddress?.(parsed.data.toAddress);
      if (!found && deps.config.ME_ID_MODE === 'demo') {
        const lower = parsed.data.toAddress.toLowerCase();
        const demoDirectory: Record<string, string> = {
          '0x1111111111111111111111111111111111111111': 'me1demoalice000000000000000000000000001',
          '0x2222222222222222222222222222222222222222': 'me1demobob00000000000000000000000000002',
          '0x3333333333333333333333333333333333333333': 'me1demoorganizer00000000000000000000003',
        };
        if (demoDirectory[lower]) {
          const demoUser = await deps.authStore.upsertWalletUser({
            evmAddress: lower,
            meAddress: demoDirectory[lower],
            addressType: 'eth',
            now: getNow(),
          });
          found = demoUser.id;
        }
      }
      if (!found) {
        return reply.code(404).send({
          error: 'RECIPIENT_NOT_FOUND',
          message: '找不到此受讓人錢包地址（受讓人需曾登入過 FairDrop）',
        });
      }
      resolvedToUserId = found;
    }
    if (!resolvedToUserId) {
      return reply.code(400).send({
        error: 'INVALID_REQUEST',
        message: '請提供受讓人的錢包地址 (toAddress) 或使用者 ID (toUserId)',
      });
    }

    try {
      const ticket = deps.ticketingService.getTicketById(id, session.userId);
      const toKey =
        parsed.data.toParticipantKey || participantKeyFor(resolvedToUserId, ticket.eventId);

      const transfer = await deps.ticketingService.requestTransfer({
        ticketId: id,
        fromUserId: session.userId,
        toUserId: resolvedToUserId,
        toParticipantKey: toKey,
        nowMs: getNow().getTime(),
      });

      deps.notifications?.push({
        userId: resolvedToUserId,
        type: 'TRANSFER_INCOMING',
        title: '收到官方票券轉讓邀請',
        body: `有一張票券（${id.slice(0, 8)}...）等待您接受轉讓。`,
      });

      return transfer;
    } catch (err) {
      if (err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/transfers/:id/accept', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    try {
      const res = await deps.ticketingService.acceptTransfer({
        transferId: id,
        acceptingUserId: session.userId,
        nowMs: getNow().getTime(),
      });

      deps.notifications?.push({
        userId: session.userId,
        type: 'TRANSFER_ACCEPTED',
        title: '已接收官方轉讓票券',
        body: `票券已轉入您的帳戶（新版 Token Version v${res.ticket.tokenVersion}，原 QR 已失效）。`,
      });
      deps.notifications?.push({
        userId: res.transfer.fromUserId,
        type: 'TRANSFER_COMPLETED',
        title: '票券轉讓已完成',
        body: `受讓人已接受轉讓，您的舊版 QR Code 已立即失效。`,
      });

      return res;
    } catch (err) {
      if (err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/check-in/verify', async (request, reply) => {
    const parsed = checkInSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' });
    const idempotencyKey =
      (request.headers['idempotency-key'] as string | undefined) ||
      `${parsed.data.qr.ticketId}:${parsed.data.qr.nonce}`;

    return deps.ticketingService.verifyAndCheckInQr({
      qr: parsed.data.qr,
      scannerEventId: parsed.data.scannerEventId,
      scannerId: parsed.data.scannerId,
      idempotencyKey,
      nowMs: getNow().getTime(),
    });
  });
}
