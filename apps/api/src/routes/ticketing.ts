import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import type { FastPassServiceV2 } from '@fairdrop/allocation';
import { TicketingError, type TicketingServiceV2 } from '@fairdrop/ticketing';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import type { EventService } from '../services/events.js';
import type { NotificationService } from '../services/notifications.js';
import { VenueSeatError, type VenueSeatService } from '../services/venue-seats.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

const createOrderSchema = z.object({
  eventId: z.string().min(1),
  ticketTypeId: z.string().min(1),
  seatIds: z.array(z.string().min(1)).optional(),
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
    fastPassService?: FastPassServiceV2;
    venueSeatService?: VenueSeatService;
    eventService?: EventService;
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

  /** Attach human-readable event info so buyer pages never have to show raw IDs. */
  function withEventInfo<T extends { eventId: string }>(item: T) {
    try {
      const ev = deps.eventService?.getEvent(item.eventId);
      if (!ev) return item;
      return { ...item, eventTitle: ev.title, eventDate: ev.eventDate, venue: ev.venue };
    } catch {
      return item;
    }
  }

  app.get('/api/orders', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    return { items: deps.ticketingService.listOrdersByUser(session.userId).map(withEventInfo) };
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

    const nowMs = getNow().getTime();
    const seatIds = parsed.data.seatIds?.length ? parsed.data.seatIds : undefined;
    const effectiveQty = seatIds ? seatIds.length : parsed.data.quantity;
    let zoneName: string | undefined;
    let ttlMs = 900_000;
    let effectiveTicketTypeId = parsed.data.ticketTypeId;
    let effectiveUnitPriceCents = parsed.data.unitPriceCents;

    if (deps.eventService) {
      try {
        const ev = deps.eventService.getEvent(parsed.data.eventId);
        ttlMs = ev.paymentTtlSec * 1000;
        const matchedTt = ev.ticketTypes.find((t) => t.id === parsed.data.ticketTypeId);
        if (matchedTt) {
          zoneName = matchedTt.name;
          effectiveUnitPriceCents = Number(matchedTt.price) * 100;
        }
      } catch {
        // Allow synthetic eventIds used by standalone unit tests
      }
    }

    const idempotencyKey =
      (request.headers['idempotency-key'] as string | undefined) ||
      `${session.userId}:${parsed.data.eventId}:${nowMs}`;

    // If seatIds specified, atomically lock those seats first before confirming order!
    if (seatIds && deps.venueSeatService && deps.eventService) {
      try {
        const ev = deps.eventService.getEvent(parsed.data.eventId);
        const tempOrderRef = `pending-${crypto.randomUUID()}`;
        const lockedSeats = await deps.venueSeatService.reserveSeats({
          ev,
          userId: session.userId,
          orderId: tempOrderRef,
          seatIds,
          expiresAtMs: nowMs + ttlMs,
        });
        zoneName = lockedSeats[0]?.zoneName;
        effectiveTicketTypeId = lockedSeats[0]?.ticketTypeId ?? effectiveTicketTypeId;
        effectiveUnitPriceCents = Number(lockedSeats[0]?.price ?? 0) * 100 || effectiveUnitPriceCents;

        const order = await deps.ticketingService.createOrder({
          userId: session.userId,
          eventId: parsed.data.eventId,
          ticketTypeId: effectiveTicketTypeId,
          zoneName,
          seatIds: lockedSeats.map((s) => s.seatId),
          participantKey: participantKeyFor(session.userId, parsed.data.eventId),
          quantity: effectiveQty,
          unitPriceCents: effectiveUnitPriceCents,
          idempotencyKey,
          ttlMs,
          nowMs,
        });

        // Rebind tempOrderRef -> actual order.id without touching release logs
        await deps.venueSeatService.rebindOrderId(
          parsed.data.eventId,
          tempOrderRef,
          order.id,
          order.expiresAtMs
        );

        deps.notifications?.push({
          userId: session.userId,
          type: 'ORDER_CREATED',
          title: '座位已保留，請完成付款',
          body: `已保留 ${zoneName ?? ''} 座位 [${lockedSeats.map((s) => s.seatId).join(', ')}]，請於期限內完成付款。`,
        });

        return reply.code(201).send(order);
      } catch (err) {
        if (err instanceof VenueSeatError) {
          return reply.code(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    }

    const order = await deps.ticketingService.createOrder({
      userId: session.userId,
      eventId: parsed.data.eventId,
      ticketTypeId: effectiveTicketTypeId,
      zoneName,
      seatIds,
      participantKey: participantKeyFor(session.userId, parsed.data.eventId),
      quantity: effectiveQty,
      unitPriceCents: effectiveUnitPriceCents,
      idempotencyKey,
      ttlMs,
      nowMs,
    });

    deps.notifications?.push({
      userId: session.userId,
      type: 'ORDER_CREATED',
      title: '訂單已建立，請完成付款',
      body: `訂單 ${order.id.slice(0, 8)}... 已保留，請於期限內完成付款。`,
    });

    return reply.code(201).send(order);
  });

  // PRD v2.1 §6.1, §7.5, §13.1, §14.2: Voluntary order cancellation -> immediate seat release & waitlist promotion
  app.post('/api/orders/:id/cancel', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    const nowMs = getNow().getTime();
    try {
      const cancelled = await deps.ticketingService.cancelOrder(id, session.userId);
      const pKey = participantKeyFor(session.userId, cancelled.eventId);

      const slotRelease = await deps.fastPassService?.cancelOrReleaseParticipantSlot({
        eventId: cancelled.eventId,
        participantKey: pKey,
        newStatus: 'CANCELLED',
        reason: 'USER_CANCELLED_ORDER',
        nowMs,
      });

      const releaseLog = await deps.venueSeatService?.releaseOrderSeats({
        eventId: cancelled.eventId,
        orderId: cancelled.id,
        reason: 'USER_CANCELLED_ORDER',
        poolType: 'FASTPASS',
        releasedParticipantKey: pKey,
        promotedParticipantKey: slotRelease?.promotedEntry?.participantKey,
        nowIso: new Date(nowMs).toISOString(),
      });

      deps.notifications?.push({
        userId: session.userId,
        type: 'ORDER_CANCELLED',
        title: '訂單已取消',
        body: `座位 ${
          cancelled.seatIds?.join(', ') || '名額'
        } 已立即釋出${slotRelease?.promotedEntry ? '並自動遞補下一位候補者' : ''}。`,
      });

      return {
        ...cancelled,
        promotedWaitlist: Boolean(slotRelease?.promotedEntry),
        releaseLog,
      };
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

      if (parsed.data.outcome === 'SUCCESS') {
        await deps.venueSeatService?.confirmOrderSeatsSold(res.order.eventId, res.order.id);
      }

      deps.notifications?.push({
        userId: session.userId,
        type: parsed.data.outcome === 'SUCCESS' ? 'PAYMENT_SUCCESS' : 'PAYMENT_FAILED',
        title: parsed.data.outcome === 'SUCCESS' ? '付款完成' : '付款未成功',
        body:
          parsed.data.outcome === 'SUCCESS'
            ? `已發行 ${res.tickets.length} 張電子票券，可至「我的票券」檢視 QR Code。`
            : '付款未成功，座位仍保留到付款期限，可再試一次或取消訂單。',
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
      await deps.venueSeatService?.releaseOrderSeats({
        eventId: refunded.eventId,
        orderId: refunded.id,
        reason: 'USER_CANCELLED_ORDER',
        poolType: 'FASTPASS',
        releasedParticipantKey: refunded.participantKey,
        nowIso: getNow().toISOString(),
      });
      deps.notifications?.push({
        userId: session.userId,
        type: 'ORDER_REFUNDED',
        title: '退款完成',
        body: '訂單已退款（示範環境為模擬退款），這筆訂單的票券已失效。',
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
    return { items: deps.ticketingService.listTicketsByUser(session.userId).map(withEventInfo) };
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
    const items = deps.ticketingService.listTransfersForUser(session.userId).map((tr) => {
      const ticket = deps.ticketingService.findTicketForDisplay(tr.ticketId);
      return ticket ? withEventInfo({ ...tr, eventId: ticket.eventId, zoneName: ticket.zoneName, seatId: ticket.seatId }) : tr;
    });
    return { items };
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
        title: '有人轉讓票券給您',
        body: '請到「我的票券」接受轉讓。',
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
        title: '已收到轉讓的票券',
        body: '票券已加入「我的票券」，入場請使用新的 QR Code。',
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
    const session = await requireSession(request, reply);
    if (!session) return;
    const parsed = checkInSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' });
    // Only the event organizer (gate staff account) may scan tickets for that event.
    let organizerId: string | undefined;
    try {
      organizerId = deps.eventService?.getEvent(parsed.data.scannerEventId).organizerId;
    } catch {
      organizerId = undefined;
    }
    if (organizerId && organizerId !== session.userId) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: '僅限此活動的主辦方帳號進行驗票核銷' });
    }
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
