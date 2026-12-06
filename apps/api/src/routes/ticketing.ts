import type { AllocationRepository, FastPassServiceV2 } from '@fairdrop/allocation';
import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import type { DepositRecord } from '@fairdrop/shared';
import { TicketingError, type QrTokenV2, type TicketingServiceV2 } from '@fairdrop/ticketing';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import type { DepositFlows } from '../services/deposit-flows.js';
import { DepositServiceError, type DepositService } from '../services/deposits.js';
import type { EventRecord, EventService } from '../services/events.js';
import type { ExpirySweeper } from '../services/expiry-sweeper.js';
import { isLotteryQualified } from '../services/lottery-qualification.js';
import type { NotificationService } from '../services/notifications.js';
import type { ParticipantIdentityService } from '../services/participant-identity.js';
import type { LotteryRunMemory } from './lottery.js';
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
  /** Ignored for security: the recipient's key is derived from their verified ME ID when they accept. */
  toParticipantKey: z.string().optional(),
  /** SPEC §5: asking price in cents (0 = gift); capped at face value when resalePriceCap is on. */
  askPriceCents: z.number().int().min(0).optional(),
});

const checkInSchema = z.object({
  qr: z.object({
    ticketId: z.string().min(1),
    nonce: z.string().min(1),
    tokenVersion: z.number().int().positive(),
    // SPEC §6 rotating QR; tokens without them fail signature verification
    issuedAtMs: z.number().int().optional(),
    expiresAtMs: z.number().int().optional(),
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
    eventService: EventService;
    authStore: AuthStore;
    notifications?: NotificationService;
    config: ApiConfig;
    identity: ParticipantIdentityService;
    allocationRepo?: AllocationRepository;
    lotteryRuns?: Map<string, LotteryRunMemory>;
    expirySweeper?: ExpirySweeper;
    depositService?: DepositService;
    depositFlows?: DepositFlows;
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

  function findEvent(eventId: string): EventRecord | undefined {
    try {
      return deps.eventService.getEvent(eventId);
    } catch {
      return undefined;
    }
  }

  const NOT_QUALIFIED_MESSAGE: Record<EventRecord['allocationMode'], string> = {
    FASTPASS: '尚未取得購票資格：請先排隊，輪到您（PURCHASE_AVAILABLE / RESERVED）才能下單',
    LUCKYDRAW: '尚未取得購票資格：只有中籤者或已遞補的候補者可以購票，請等待抽籤結果',
    HYBRID: '尚未取得購票資格：請先排隊取得名額，或等待抽籤結果（中籤／遞補）',
  };

  /**
   * SPEC §0 purchase qualification. Returns the buyer's participantKey, or sends the refusal and
   * returns null: ME_ID_REQUIRED (403), ME_ID_LOOKUP_FAILED (503) or NOT_QUALIFIED (403).
   */
  async function qualifyBuyer(
    session: { userId: string; address: string },
    ev: EventRecord,
    nowMs: number,
    reply: any
  ): Promise<string | null> {
    const keyRes = await deps.identity.participantKeyForSession(session, ev, ev.id);
    if (!keyRes.ok) {
      reply.code(keyRes.statusCode).send({ error: keyRes.error, message: keyRes.message });
      return null;
    }
    const participantKey = keyRes.participantKey;
    // Apply pending timeouts first so an expired queue slot or qualification cannot be used.
    await deps.expirySweeper?.sweepEvent(ev.id, nowMs);

    let queueStatus: string | undefined;
    let fastPassOk = false;
    if (ev.allocationMode !== 'LUCKYDRAW' && deps.allocationRepo) {
      const entry = await deps.allocationRepo.runInTransaction((tx) =>
        tx.findQueueByParticipant(ev.id, participantKey)
      );
      queueStatus = entry?.status;
      fastPassOk =
        !!entry &&
        (entry.status === 'PURCHASE_AVAILABLE' || entry.status === 'RESERVED') &&
        (entry.expiresAtMs >= nowMs || deps.ticketingService.hasLiveOrder(ev.id, participantKey, nowMs));
    }
    const lotteryOk =
      ev.allocationMode !== 'FASTPASS' &&
      isLotteryQualified(
        deps.lotteryRuns?.get(ev.id),
        participantKey,
        deps.depositFlows?.eventNowMs(ev.id) ?? nowMs
      );
    if (!fastPassOk && !lotteryOk) {
      reply.code(403).send({
        error: 'NOT_QUALIFIED',
        message: NOT_QUALIFIED_MESSAGE[ev.allocationMode],
        allocationMode: ev.allocationMode,
        queueStatus: queueStatus ?? null,
      });
      return null;
    }
    return participantKey;
  }

  /** Placeholder key for a transfer recipient before they accept (re-derived from their ME ID on accept). */
  function provisionalKey(userId: string, eventId: string): string {
    return deriveParticipantKey(deps.config.PARTICIPANT_HMAC_SECRET, eventId, userId);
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


  /** Attach human-readable event info so buyer pages never have to show raw IDs. */
  function withEventInfo<T extends { eventId: string }>(item: T) {
    const ev = findEvent(item.eventId);
    if (!ev) return item;
    return { ...item, eventTitle: ev.title, eventDate: ev.eventDate, venue: ev.venue };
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
    const idempotencyKey =
      (request.headers['idempotency-key'] as string | undefined) ||
      `${session.userId}:${parsed.data.eventId}:${nowMs}`;

    // Idempotent replay: the original request already passed every check and locked its deposit.
    const replay = deps.ticketingService.findOrderByIdempotencyKey(idempotencyKey);
    if (replay && replay.userId === session.userId) {
      const deposit = deps.depositService?.getLatest(replay.eventId, replay.participantKey) ?? null;
      return reply.code(201).send({ ...replay, deposit });
    }

    const ev = findEvent(parsed.data.eventId);
    if (!ev) {
      return reply.code(404).send({ error: 'EVENT_NOT_FOUND', message: '找不到此活動' });
    }

    // The zone of the chosen seats decides the ticket type (and therefore price and maxPerUser).
    let ticketTypeId = parsed.data.ticketTypeId;
    if (seatIds && deps.venueSeatService) {
      ticketTypeId = deps.venueSeatService.peekSeatTicketTypeId(ev, seatIds[0]) ?? ticketTypeId;
    }
    const tt = ev.ticketTypes.find((t) => t.id === ticketTypeId);
    if (!tt) {
      return reply.code(400).send({ error: 'TICKET_TYPE_NOT_FOUND', message: '找不到此票區' });
    }

    // SPEC §0: ME ID, queue slot / lottery win, maxPerUser, deposit.
    const participantKey = await qualifyBuyer(session, ev, nowMs, reply);
    if (!participantKey) return;

    const alreadyHeld = deps.ticketingService.countActiveQuantity(ev.id, participantKey, tt.id, nowMs);
    if (alreadyHeld + effectiveQty > tt.maxPerUser) {
      return reply.code(409).send({
        error: 'MAX_PER_USER_EXCEEDED',
        message: `每人在「${tt.name}」最多 ${tt.maxPerUser} 張（同一 ME ID 的所有錢包合併計算），您已持有或保留 ${alreadyHeld} 張`,
        maxPerUser: tt.maxPerUser,
        alreadyHeld,
      });
    }

    let lock: { deposit: DepositRecord | null; created: boolean } = { deposit: null, created: false };
    if (deps.depositService) {
      try {
        lock = deps.depositService.lockDeposit({
          eventId: ev.id,
          userId: session.userId,
          participantKey,
          amountMec: ev.depositAmountMec,
          source: 'ORDER',
        });
      } catch (err) {
        if (err instanceof DepositServiceError) {
          return reply.code(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    }
    const rollbackDeposit = () => {
      if (lock.created && lock.deposit) deps.depositService?.rollbackLock(lock.deposit.id);
    };

    const ttlMs = ev.paymentTtlSec * 1000;
    try {
      // With seatIds, atomically lock those seats first before confirming the order.
      if (seatIds && deps.venueSeatService) {
        const tempOrderRef = `pending-${crypto.randomUUID()}`;
        const lockedSeats = await deps.venueSeatService.reserveSeats({
          ev,
          userId: session.userId,
          orderId: tempOrderRef,
          seatIds,
          expiresAtMs: nowMs + ttlMs,
        });
        const zoneName = lockedSeats[0]?.zoneName;
        const unitPriceCents = Number(lockedSeats[0]?.price ?? tt.price) * 100;

        const order = await deps.ticketingService.createOrder({
          userId: session.userId,
          eventId: ev.id,
          ticketTypeId: lockedSeats[0]?.ticketTypeId ?? tt.id,
          zoneName,
          seatIds: lockedSeats.map((s) => s.seatId),
          participantKey,
          quantity: effectiveQty,
          unitPriceCents,
          idempotencyKey,
          ttlMs,
          nowMs,
        });

        // Rebind tempOrderRef -> actual order.id without touching release logs
        await deps.venueSeatService.rebindOrderId(ev.id, tempOrderRef, order.id, order.expiresAtMs);

        deps.notifications?.push({
          userId: session.userId,
          type: 'ORDER_CREATED',
          title: '座位已保留，請完成付款',
          body: `已保留 ${zoneName ?? ''} 座位 [${lockedSeats.map((s) => s.seatId).join(', ')}]，請於期限內完成付款。`,
        });

        return reply.code(201).send({ ...order, deposit: lock.deposit });
      }

      const order = await deps.ticketingService.createOrder({
        userId: session.userId,
        eventId: ev.id,
        ticketTypeId: tt.id,
        zoneName: tt.name,
        seatIds,
        participantKey,
        quantity: effectiveQty,
        // The server's price wins over the client's unitPriceCents.
        unitPriceCents: Number(tt.price) * 100,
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

      return reply.code(201).send({ ...order, deposit: lock.deposit });
    } catch (err) {
      rollbackDeposit();
      if (err instanceof VenueSeatError || err instanceof TicketingError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  // PRD v2.1 §6.1, §7.5, §13.1, §14.2: Voluntary order cancellation -> immediate seat release & waitlist promotion
  app.post('/api/orders/:id/cancel', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    const nowMs = getNow().getTime();
    try {
      const cancelled = await deps.ticketingService.cancelOrder(id, session.userId);
      const pKey = cancelled.participantKey;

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

      const depositRefund = deps.depositFlows?.releaseAfterOrderEnded(cancelled.eventId, pKey) ?? null;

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
        depositRefund,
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

    let owned: { eventId: string; participantKey: string } | undefined;
    try {
      owned = deps.ticketingService.getOrderById(id, session.userId);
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
        // Paying after the deadline marks the order EXPIRED: its deposit is released like any expiry.
        if (err.code === 'ORDER_EXPIRED' && owned) {
          deps.depositFlows?.releaseAfterOrderEnded(owned.eventId, owned.participantKey);
        }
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
      const depositRefund =
        deps.depositFlows?.releaseAfterOrderEnded(refunded.eventId, refunded.participantKey) ?? null;
      deps.notifications?.push({
        userId: session.userId,
        type: 'ORDER_REFUNDED',
        title: '退款完成',
        body: '訂單已退款（示範環境為模擬退款），這筆訂單的票券已失效。',
      });
      return { ...refunded, depositRefund };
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
      const ticket = deps.ticketingService.getTicketById(id, session.userId);
      const ev = findEvent(ticket.eventId);
      return deps.ticketingService.generateQrToken(id, session.userId, {
        nowMs: getNow().getTime(),
        rotationSec: ev?.qrRotationSec,
      });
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
      const ev = findEvent(ticket.eventId);
      const toKey =
        (await deps.identity.peekParticipantKey(resolvedToUserId, ev, ticket.eventId)) ??
        provisionalKey(resolvedToUserId, ticket.eventId);

      const transfer = await deps.ticketingService.requestTransfer({
        ticketId: id,
        fromUserId: session.userId,
        toUserId: resolvedToUserId,
        toParticipantKey: toKey,
        askPriceCents: parsed.data.askPriceCents ?? 0,
        enforcePriceCap: ev?.resalePriceCap ?? true,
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

    // SPEC §5: the recipient must pass the event's ME ID check and lock their own deposit;
    // the sender's deposit is refunded (TRANSFERRED) once they no longer hold a ticket.
    const pending = deps.ticketingService.getTransfer(id);
    let toKey: string | undefined;
    let senderKey: string | undefined;
    let lock: { deposit: DepositRecord | null; created: boolean } = { deposit: null, created: false };
    if (pending && pending.status === 'PENDING' && pending.toUserId === session.userId) {
      const ev = findEvent(pending.eventId);
      const keyRes = await deps.identity.participantKeyForSession(session, ev, pending.eventId);
      if (!keyRes.ok) {
        return reply.code(keyRes.statusCode).send({ error: keyRes.error, message: keyRes.message });
      }
      toKey = keyRes.participantKey;
      senderKey = deps.ticketingService.findTicket(pending.ticketId)?.ownerParticipantKey;
      if (ev && deps.depositService) {
        try {
          lock = deps.depositService.lockDeposit({
            eventId: ev.id,
            userId: session.userId,
            participantKey: toKey,
            amountMec: ev.depositAmountMec,
            source: 'TRANSFER',
          });
        } catch (err) {
          if (err instanceof DepositServiceError) {
            return reply.code(err.statusCode).send({ error: err.code, message: err.message });
          }
          throw err;
        }
      }
    }

    try {
      let res;
      try {
        res = await deps.ticketingService.acceptTransfer({
          transferId: id,
          acceptingUserId: session.userId,
          toParticipantKey: toKey,
          nowMs: getNow().getTime(),
        });
      } catch (err) {
        if (lock.created && lock.deposit) deps.depositService?.rollbackLock(lock.deposit.id);
        throw err;
      }

      let senderDepositRefund: DepositRecord | null = null;
      if (senderKey && senderKey !== res.ticket.ownerParticipantKey && deps.depositFlows) {
        if (!deps.depositFlows.holdsPurchase(res.ticket.eventId, senderKey)) {
          senderDepositRefund =
            deps.depositService?.refund(res.ticket.eventId, senderKey, 'TRANSFERRED') ?? null;
        }
      }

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

      return { ...res, deposit: lock.deposit, senderDepositRefund };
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
    const organizerId = findEvent(parsed.data.scannerEventId)?.organizerId;
    if (organizerId && organizerId !== session.userId) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: '僅限此活動的主辦方帳號進行驗票核銷' });
    }
    const idempotencyKey =
      (request.headers['idempotency-key'] as string | undefined) ||
      `${parsed.data.qr.ticketId}:${parsed.data.qr.nonce}`;

    const result = await deps.ticketingService.verifyAndCheckInQr({
      qr: parsed.data.qr as QrTokenV2,
      scannerEventId: parsed.data.scannerEventId,
      scannerId: parsed.data.scannerId,
      idempotencyKey,
      nowMs: getNow().getTime(),
    });
    // SPEC §2: a successful check-in refunds the holder's deposit (ATTENDED).
    const deposit =
      result.ok && result.ticket
        ? (deps.depositService?.refund(result.ticket.eventId, result.ticket.ownerParticipantKey, 'ATTENDED') ?? null)
        : null;
    return { ...result, deposit };
  });
}
