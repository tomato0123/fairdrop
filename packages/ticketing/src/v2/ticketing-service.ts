import crypto from 'node:crypto';
import { MOCK_PAYMENT_NOTICE, type OrderStatus, type TicketStatus } from '@fairdrop/shared';

export interface OrderRecordV2 {
  id: string;
  userId: string;
  eventId: string;
  ticketTypeId: string;
  zoneName?: string;
  seatIds?: string[];
  participantKey: string;
  quantity: number;
  totalAmountCents: number;
  status: OrderStatus;
  idempotencyKey: string;
  expiresAtMs: number;
  demoNotice: typeof MOCK_PAYMENT_NOTICE;
}

export interface PaymentRecordV2 {
  id: string;
  orderId: string;
  amountCents: number;
  paymentMethod: 'MOCK';
  status: 'SUCCESS' | 'FAILED' | 'REFUNDED';
  paidAtMs?: number;
}

export interface TicketRecordV2 {
  id: string;
  eventId: string;
  ticketTypeId: string;
  zoneName?: string;
  seatId?: string;
  orderId: string;
  ownerUserId: string;
  ownerParticipantKey: string;
  tokenVersion: number;
  ticketStatus: TicketStatus;
  transferCount: number;
  maxTransfers: number;
  checkedInAtMs?: number;
  expiresAtMs: number;
}

export interface TransferRecordV2 {
  id: string;
  ticketId: string;
  fromUserId: string;
  toUserId: string;
  toParticipantKey: string;
  status: 'PENDING' | 'ACCEPTED' | 'CANCELLED';
  prevTokenVersion: number;
  newTokenVersion?: number;
  acceptedAtMs?: number;
}

export interface CheckInRecordV2 {
  id: string;
  ticketId: string;
  eventId: string;
  scannerId: string;
  result: string;
  idempotencyKey: string;
  checkedInAtMs: number;
}

export interface QrTokenV2 {
  ticketId: string;
  nonce: string;
  tokenVersion: number;
  signature: string;
}

class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();
  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    const prev = this.queue;
    this.queue = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export class TicketingError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class TicketingServiceV2 {
  private readonly mutex = new AsyncMutex();
  private orders = new Map<string, OrderRecordV2>();
  private ordersByIdempotency = new Map<string, string>();
  private payments: PaymentRecordV2[] = [];
  private tickets = new Map<string, TicketRecordV2>();
  private transfers = new Map<string, TransferRecordV2>();
  private usedQrNonces = new Set<string>();
  private checkIns: CheckInRecordV2[] = [];

  constructor(
    private readonly qrHmacSecret: string,
    private readonly settlementSecret: string
  ) {
    if (!qrHmacSecret || qrHmacSecret.length < 16) {
      throw new Error('qrHmacSecret must be at least 16 chars');
    }
    if (!settlementSecret || settlementSecret.length < 16) {
      throw new Error('settlementSecret must be at least 16 chars');
    }
  }

  async createOrder(params: {
    userId: string;
    eventId: string;
    ticketTypeId: string;
    zoneName?: string;
    seatIds?: string[];
    participantKey: string;
    quantity: number;
    unitPriceCents: number;
    idempotencyKey: string;
    ttlMs?: number;
    nowMs?: number;
  }): Promise<OrderRecordV2> {
    return this.mutex.runExclusive(async () => {
      const existingId = this.ordersByIdempotency.get(params.idempotencyKey);
      if (existingId) {
        return { ...this.orders.get(existingId)! };
      }

      const nowMs = params.nowMs ?? Date.now();
      const order: OrderRecordV2 = {
        id: crypto.randomUUID(),
        userId: params.userId,
        eventId: params.eventId,
        ticketTypeId: params.ticketTypeId,
        zoneName: params.zoneName,
        seatIds: params.seatIds ? [...params.seatIds] : undefined,
        participantKey: params.participantKey,
        quantity: params.quantity,
        totalAmountCents: params.unitPriceCents * params.quantity,
        status: 'PENDING',
        idempotencyKey: params.idempotencyKey,
        expiresAtMs: nowMs + (params.ttlMs ?? 900_000),
        demoNotice: MOCK_PAYMENT_NOTICE,
      };
      this.orders.set(order.id, order);
      this.ordersByIdempotency.set(params.idempotencyKey, order.id);
      return { ...order };
    });
  }

  async settleMockPayment(params: {
    orderId: string;
    outcome: 'SUCCESS' | 'FAILED';
    settlementAuthSecret: string;
    maxTransfers?: number;
    ticketExpiresAtMs?: number;
    nowMs?: number;
  }): Promise<{ order: OrderRecordV2; payment: PaymentRecordV2; tickets: TicketRecordV2[] }> {
    return this.mutex.runExclusive(async () => {
      if (params.settlementAuthSecret !== this.settlementSecret) {
        throw new TicketingError(403, 'UNAUTHORIZED_SETTLEMENT', 'Client cannot forge payment status');
      }

      const order = this.orders.get(params.orderId);
      if (!order) throw new TicketingError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (order.status !== 'PENDING') {
        throw new TicketingError(409, 'ORDER_FINALIZED', `Order already in status ${order.status}`);
      }

      const nowMs = params.nowMs ?? Date.now();
      if (nowMs > order.expiresAtMs) {
        order.status = 'EXPIRED';
        throw new TicketingError(409, 'ORDER_EXPIRED', 'Order payment window expired');
      }

      if (params.outcome === 'FAILED') {
        order.status = 'FAILED';
        const payment: PaymentRecordV2 = {
          id: crypto.randomUUID(),
          orderId: order.id,
          amountCents: order.totalAmountCents,
          paymentMethod: 'MOCK',
          status: 'FAILED',
        };
        this.payments.push(payment);
        return { order: { ...order }, payment, tickets: [] };
      }

      order.status = 'SUCCESS';
      const payment: PaymentRecordV2 = {
        id: crypto.randomUUID(),
        orderId: order.id,
        amountCents: order.totalAmountCents,
        paymentMethod: 'MOCK',
        status: 'SUCCESS',
        paidAtMs: nowMs,
      };
      this.payments.push(payment);

      const issued: TicketRecordV2[] = [];
      for (let i = 0; i < order.quantity; i++) {
        const ticket: TicketRecordV2 = {
          id: crypto.randomUUID(),
          eventId: order.eventId,
          ticketTypeId: order.ticketTypeId,
          zoneName: order.zoneName,
          seatId: order.seatIds?.[i],
          orderId: order.id,
          ownerUserId: order.userId,
          ownerParticipantKey: order.participantKey,
          tokenVersion: 1,
          ticketStatus: 'VALID',
          transferCount: 0,
          maxTransfers: params.maxTransfers ?? 1,
          expiresAtMs: params.ticketExpiresAtMs ?? nowMs + 30 * 86_400_000,
        };
        this.tickets.set(ticket.id, ticket);
        issued.push({ ...ticket });
      }

      return { order: { ...order }, payment, tickets: issued };
    });
  }

  async mockRefundOrder(orderId: string, settlementAuthSecret: string): Promise<OrderRecordV2> {
    return this.mutex.runExclusive(async () => {
      if (settlementAuthSecret !== this.settlementSecret) {
        throw new TicketingError(403, 'UNAUTHORIZED_SETTLEMENT', 'Forbidden');
      }
      const order = this.orders.get(orderId);
      if (!order) throw new TicketingError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (order.status !== 'SUCCESS') {
        throw new TicketingError(409, 'INVALID_REFUND_STATE', 'Only SUCCESS orders can be refunded');
      }
      order.status = 'REFUNDED';
      this.payments.push({
        id: crypto.randomUUID(),
        orderId: order.id,
        amountCents: order.totalAmountCents,
        paymentMethod: 'MOCK',
        status: 'REFUNDED',
      });
      for (const t of this.tickets.values()) {
        if (t.orderId === order.id) {
          t.ticketStatus = 'REVOKED';
        }
      }
      return { ...order };
    });
  }

  generateQrToken(ticketId: string, requestingUserId?: string): QrTokenV2 {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) throw new TicketingError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
    if (requestingUserId && ticket.ownerUserId !== requestingUserId) {
      throw new TicketingError(403, 'NOT_TICKET_OWNER', 'Only ticket owner can view QR token');
    }
    const nonce = crypto.randomBytes(16).toString('hex');
    const signature = crypto
      .createHmac('sha256', this.qrHmacSecret)
      .update(`QR_V2|${ticket.id}|${nonce}|${ticket.tokenVersion}`)
      .digest('hex');

    return {
      ticketId: ticket.id,
      nonce,
      tokenVersion: ticket.tokenVersion,
      signature,
    };
  }

  async verifyAndCheckInQr(params: {
    qr: QrTokenV2;
    scannerEventId: string;
    scannerId: string;
    idempotencyKey: string;
    nowMs?: number;
  }): Promise<{ ok: boolean; result: string; ticket?: TicketRecordV2 }> {
    return this.mutex.runExclusive(async () => {
      const nowMs = params.nowMs ?? Date.now();
      const ticket = this.tickets.get(params.qr.ticketId);
      if (!ticket) {
        return { ok: false, result: 'TICKET_NOT_FOUND' };
      }
      if (ticket.eventId !== params.scannerEventId) {
        return { ok: false, result: 'WRONG_EVENT_SCANNER' };
      }

      const expectedSig = crypto
        .createHmac('sha256', this.qrHmacSecret)
        .update(`QR_V2|${params.qr.ticketId}|${params.qr.nonce}|${params.qr.tokenVersion}`)
        .digest('hex');

      const a = Buffer.from(expectedSig, 'hex');
      const b = Buffer.from(params.qr.signature || '', 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, result: 'INVALID_SIGNATURE' };
      }

      if (params.qr.tokenVersion !== ticket.tokenVersion) {
        return { ok: false, result: 'STALE_TRANSFERRED_TOKEN' };
      }
      if (ticket.ticketStatus === 'USED') {
        return { ok: false, result: 'ALREADY_CHECKED_IN' };
      }
      if (ticket.ticketStatus === 'REVOKED') {
        return { ok: false, result: 'TICKET_REVOKED' };
      }
      if (ticket.ticketStatus === 'EXPIRED' || nowMs > ticket.expiresAtMs) {
        ticket.ticketStatus = 'EXPIRED';
        return { ok: false, result: 'TICKET_EXPIRED' };
      }
      if (this.usedQrNonces.has(params.qr.nonce)) {
        return { ok: false, result: 'QR_NONCE_REPLAYED' };
      }

      this.usedQrNonces.add(params.qr.nonce);
      ticket.ticketStatus = 'USED';
      ticket.checkedInAtMs = nowMs;

      this.checkIns.push({
        id: crypto.randomUUID(),
        ticketId: ticket.id,
        eventId: ticket.eventId,
        scannerId: params.scannerId,
        result: 'CHECKED_IN',
        idempotencyKey: params.idempotencyKey,
        checkedInAtMs: nowMs,
      });

      return { ok: true, result: 'CHECKED_IN', ticket: { ...ticket } };
    });
  }

  /**
   * Two-step Official Transfer (PRD §16.3):
   * Step 1: Request transfer
   * Step 2: Recipient accepts -> atomic owner update & tokenVersion++ (invalidates old QR)
   */
  async requestTransfer(params: {
    ticketId: string;
    fromUserId: string;
    toUserId: string;
    toParticipantKey: string;
    nowMs?: number;
  }): Promise<TransferRecordV2> {
    return this.mutex.runExclusive(async () => {
      const nowMs = params.nowMs ?? Date.now();
      const ticket = this.tickets.get(params.ticketId);
      if (!ticket) throw new TicketingError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      if (ticket.ownerUserId !== params.fromUserId) {
        throw new TicketingError(403, 'NOT_TICKET_OWNER', 'Only owner can request transfer');
      }
      if (ticket.ticketStatus !== 'VALID' || nowMs > ticket.expiresAtMs) {
        throw new TicketingError(
          409,
          'TICKET_NOT_TRANSFERABLE',
          `Cannot transfer ticket in status ${ticket.ticketStatus}`
        );
      }
      if (ticket.transferCount >= ticket.maxTransfers) {
        throw new TicketingError(409, 'MAX_TRANSFERS_REACHED', 'Ticket transfer limit reached');
      }

      const transfer: TransferRecordV2 = {
        id: crypto.randomUUID(),
        ticketId: ticket.id,
        fromUserId: params.fromUserId,
        toUserId: params.toUserId,
        toParticipantKey: params.toParticipantKey,
        status: 'PENDING',
        prevTokenVersion: ticket.tokenVersion,
      };
      this.transfers.set(transfer.id, transfer);
      return { ...transfer };
    });
  }

  async acceptTransfer(params: {
    transferId: string;
    acceptingUserId: string;
    nowMs?: number;
  }): Promise<{ transfer: TransferRecordV2; ticket: TicketRecordV2 }> {
    return this.mutex.runExclusive(async () => {
      const nowMs = params.nowMs ?? Date.now();
      const transfer = this.transfers.get(params.transferId);
      if (!transfer) throw new TicketingError(404, 'TRANSFER_NOT_FOUND', 'Transfer not found');
      if (transfer.status !== 'PENDING') {
        throw new TicketingError(409, 'TRANSFER_NOT_PENDING', 'Transfer already finalized');
      }
      if (transfer.toUserId !== params.acceptingUserId) {
        throw new TicketingError(403, 'FORBIDDEN', 'Only designated recipient can accept');
      }

      const ticket = this.tickets.get(transfer.ticketId);
      if (!ticket || ticket.ticketStatus !== 'VALID' || nowMs > ticket.expiresAtMs) {
        throw new TicketingError(409, 'TICKET_NOT_TRANSFERABLE', 'Ticket is no longer valid');
      }

      ticket.ownerUserId = transfer.toUserId;
      ticket.ownerParticipantKey = transfer.toParticipantKey;
      ticket.tokenVersion += 1;
      ticket.transferCount += 1;

      transfer.status = 'ACCEPTED';
      transfer.newTokenVersion = ticket.tokenVersion;
      transfer.acceptedAtMs = nowMs;

      return { transfer: { ...transfer }, ticket: { ...ticket } };
    });
  }

  getCheckIns(ticketId: string): CheckInRecordV2[] {
    return this.checkIns.filter((c) => c.ticketId === ticketId);
  }

  listOrdersByUser(userId: string): OrderRecordV2[] {
    return [...this.orders.values()]
      .filter((o) => o.userId === userId)
      .map((o) => ({ ...o }))
      .reverse();
  }

  getOrderById(orderId: string, userId: string): OrderRecordV2 {
    const order = this.orders.get(orderId);
    if (!order) throw new TicketingError(404, 'ORDER_NOT_FOUND', 'Order not found');
    if (order.userId !== userId) throw new TicketingError(403, 'FORBIDDEN', 'Not order owner');
    return { ...order };
  }

  async cancelOrder(orderId: string, userId: string): Promise<OrderRecordV2> {
    return this.mutex.runExclusive(async () => {
      const order = this.orders.get(orderId);
      if (!order) throw new TicketingError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (order.userId !== userId) throw new TicketingError(403, 'FORBIDDEN', 'Not order owner');
      if (order.status !== 'PENDING' && order.status !== 'FAILED') {
        throw new TicketingError(
          409,
          'INVALID_ORDER_STATE',
          `Cannot cancel order in status ${order.status}`
        );
      }
      order.status = 'CANCELLED';
      return { ...order };
    });
  }

  async sweepExpiredPendingOrders(eventId: string, nowMs = Date.now()): Promise<OrderRecordV2[]> {
    return this.mutex.runExclusive(async () => {
      const expired: OrderRecordV2[] = [];
      for (const ord of this.orders.values()) {
        if (ord.eventId === eventId && ord.status === 'PENDING' && nowMs > ord.expiresAtMs) {
          ord.status = 'EXPIRED';
          expired.push({ ...ord });
        }
      }
      return expired;
    });
  }

  /** True if participant still legitimately holds the slot: a paid order, or a pending order within its deadline. */
  hasLiveOrder(eventId: string, participantKey: string, nowMs = Date.now()): boolean {
    for (const o of this.orders.values()) {
      if (o.eventId !== eventId || o.participantKey !== participantKey) continue;
      if (o.status === 'SUCCESS') return true;
      if (o.status === 'PENDING' && nowMs <= o.expiresAtMs) return true;
    }
    return false;
  }

  async forceExpireOrderDeadlineForDemo(orderId: string, nowMs = Date.now()): Promise<OrderRecordV2> {
    return this.mutex.runExclusive(async () => {
      const order = this.orders.get(orderId);
      if (!order) throw new TicketingError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (order.status !== 'PENDING') {
        throw new TicketingError(409, 'INVALID_ORDER_STATE', `Order is already ${order.status}`);
      }
      order.expiresAtMs = nowMs - 1000;
      order.status = 'EXPIRED';
      return { ...order };
    });
  }

  listTicketsByUser(userId: string): TicketRecordV2[] {
    return [...this.tickets.values()]
      .filter((t) => t.ownerUserId === userId)
      .map((t) => ({ ...t }))
      .reverse();
  }

  getTicketById(ticketId: string, userId: string): TicketRecordV2 {
    const t = this.tickets.get(ticketId);
    if (!t) throw new TicketingError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
    if (t.ownerUserId !== userId) throw new TicketingError(403, 'NOT_TICKET_OWNER', 'Not ticket owner');
    return { ...t };
  }

  /** Display-only fields of a ticket (event, zone, seat) for listing a transfer the user is part of. */
  findTicketForDisplay(
    ticketId: string
  ): Pick<TicketRecordV2, 'eventId' | 'zoneName' | 'seatId'> | undefined {
    const t = this.tickets.get(ticketId);
    return t ? { eventId: t.eventId, zoneName: t.zoneName, seatId: t.seatId } : undefined;
  }

  listTransfersForUser(userId: string): TransferRecordV2[] {
    return [...this.transfers.values()]
      .filter((tr) => tr.fromUserId === userId || tr.toUserId === userId)
      .map((tr) => ({ ...tr }))
      .reverse();
  }

  getEventTicketingStats(eventId: string) {
    const evOrders = [...this.orders.values()].filter((o) => o.eventId === eventId);
    const evTickets = [...this.tickets.values()].filter((t) => t.eventId === eventId);
    return {
      ordersTotal: evOrders.length,
      paidOrders: evOrders.filter((o) => o.status === 'SUCCESS').length,
      pendingOrders: evOrders.filter((o) => o.status === 'PENDING').length,
      refundedOrders: evOrders.filter((o) => o.status === 'REFUNDED').length,
      ticketsIssued: evTickets.length,
      validTickets: evTickets.filter((t) => t.ticketStatus === 'VALID').length,
      usedTickets: evTickets.filter((t) => t.ticketStatus === 'USED').length,
      revokedTickets: evTickets.filter((t) => t.ticketStatus === 'REVOKED').length,
    };
  }
}
