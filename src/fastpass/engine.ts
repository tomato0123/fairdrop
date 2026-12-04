import crypto from 'node:crypto';

export interface SignedQueueToken {
  eventId: string;
  participantKey: string;
  sequence: number;
  expiryMs: number;
  signature: string;
}

export type ReservationStatus = 'RESERVED' | 'WAITLISTED' | 'PAID' | 'EXPIRED' | 'CANCELLED';

export interface FastPassReservation {
  reservationId: string;
  eventId: string;
  participantKey: string;
  sequence: number;
  status: ReservationStatus;
  expiresAtMs: number;
  orderId?: string;
}

export type OrderStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'CANCELLED';

export interface MockOrder {
  orderId: string;
  reservationId: string;
  eventId: string;
  participantKey: string;
  ticketTier: string;
  amountCents: number;
  status: OrderStatus;
  demoNotice: string;
}

export type TicketStatus = 'ACTIVE' | 'CHECKED_IN' | 'REVOKED' | 'EXPIRED';

export interface IssuedTicket {
  ticketId: string;
  orderId: string;
  eventId: string;
  ownerParticipantKey: string;
  status: TicketStatus;
  tokenVersion: number;
  expiresAtMs: number;
}

export interface SignedQrPayload {
  ticketId: string;
  nonce: string;
  tokenVersion: number;
  signature: string;
}

/**
 * Simple in-process async mutex simulating DB SERIALIZABLE / Redis Lua atomic lock
 * for single-node PoC concurrency testing.
 */
class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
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

export class FairDropTicketingEngine {
  private readonly mutex = new AsyncMutex();
  private readonly serverSecret: string;

  // Event configs
  private events = new Map<
    string,
    {
      totalQuota: number;
      fastPassQuota: number;
      lotteryQuota: number;
      maxPerUser: number;
      ticketPriceCents: number;
      ticketTier: string;
      timeoutReturnTarget: 'FASTPASS_WAITLIST' | 'LOTTERY_POOL';
      nextSequence: number;
      auditLogs: string[];
    }
  >();

  // eventId -> participantKey -> reservation
  private fastPassByParticipant = new Map<string, Map<string, FastPassReservation>>();
  // reservationId -> reservation
  private reservations = new Map<string, FastPassReservation>();
  // eventId -> lottery granted participantKeys
  private lotteryAllocated = new Map<string, Set<string>>();
  // orderId -> order
  private orders = new Map<string, MockOrder>();
  // ticketId -> ticket
  private tickets = new Map<string, IssuedTicket>();

  constructor(serverSecret: string) {
    if (!serverSecret || serverSecret.length < 16) {
      throw new Error('Server secret must be at least 16 chars');
    }
    this.serverSecret = serverSecret;
  }

  createEvent(params: {
    eventId: string;
    totalQuota: number;
    fastPassQuota: number;
    lotteryQuota: number;
    maxPerUser?: number;
    ticketPriceCents: number;
    ticketTier: string;
    timeoutReturnTarget?: 'FASTPASS_WAITLIST' | 'LOTTERY_POOL';
  }): void {
    const {
      eventId,
      totalQuota,
      fastPassQuota,
      lotteryQuota,
      maxPerUser = 1,
      ticketPriceCents,
      ticketTier,
      timeoutReturnTarget = 'FASTPASS_WAITLIST',
    } = params;

    if (fastPassQuota + lotteryQuota !== totalQuota) {
      throw new Error(
        `Pool invariant violated: fastPass(${fastPassQuota}) + lottery(${lotteryQuota}) != total(${totalQuota})`
      );
    }
    if (maxPerUser !== 1) {
      throw new Error('FairDrop MVP enforces maxPerUser = 1 per verified DID');
    }

    this.events.set(eventId, {
      totalQuota,
      fastPassQuota,
      lotteryQuota,
      maxPerUser,
      ticketPriceCents,
      ticketTier,
      timeoutReturnTarget,
      nextSequence: 1,
      auditLogs: [
        `EVENT_CREATED total=${totalQuota} fastPass=${fastPassQuota} lottery=${lotteryQuota} returnTarget=${timeoutReturnTarget}`,
      ],
    });
    this.fastPassByParticipant.set(eventId, new Map());
    this.lotteryAllocated.set(eventId, new Set());
  }

  private signQueuePayload(
    eventId: string,
    participantKey: string,
    sequence: number,
    expiryMs: number
  ): string {
    return crypto
      .createHmac('sha256', this.serverSecret)
      .update(`QUEUE|${eventId}|${participantKey}|${sequence}|${expiryMs}`)
      .digest('hex');
  }

  verifyQueueToken(token: SignedQueueToken, nowMs = Date.now()): boolean {
    if (nowMs > token.expiryMs) return false;
    const expected = this.signQueuePayload(
      token.eventId,
      token.participantKey,
      token.sequence,
      token.expiryMs
    );
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(token.signature || '', 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private countActiveFastPass(eventId: string): number {
    const map = this.fastPassByParticipant.get(eventId);
    if (!map) return 0;
    let count = 0;
    for (const r of map.values()) {
      if (r.status === 'RESERVED' || r.status === 'PAID') count++;
    }
    return count;
  }

  private hasActiveEntitlementAcrossPools(eventId: string, participantKey: string): boolean {
    const fp = this.fastPassByParticipant.get(eventId)?.get(participantKey);
    if (fp && (fp.status === 'RESERVED' || fp.status === 'PAID' || fp.status === 'WAITLISTED')) {
      return true;
    }
    if (this.lotteryAllocated.get(eventId)?.has(participantKey)) {
      return true;
    }
    return false;
  }

  async enterFastPassQueue(params: {
    eventId: string;
    participantKey: string;
    nowMs?: number;
    reservationTtlMs?: number;
  }): Promise<{ reservation: FastPassReservation; token: SignedQueueToken }> {
    return this.mutex.runExclusive(() => {
      const { eventId, participantKey, nowMs = Date.now(), reservationTtlMs = 15 * 60_000 } = params;
      const ev = this.events.get(eventId);
      if (!ev) throw new Error(`Event not found: ${eventId}`);

      if (this.hasActiveEntitlementAcrossPools(eventId, participantKey)) {
        throw new Error(`Duplicate participant entitlement rejected: ${participantKey}`);
      }

      const sequence = ev.nextSequence++;
      const activeCount = this.countActiveFastPass(eventId);
      const status: ReservationStatus =
        activeCount < ev.fastPassQuota ? 'RESERVED' : 'WAITLISTED';
      const expiresAtMs = nowMs + reservationTtlMs;

      const reservation: FastPassReservation = {
        reservationId: `res_${eventId}_${sequence}`,
        eventId,
        participantKey,
        sequence,
        status,
        expiresAtMs,
      };

      this.fastPassByParticipant.get(eventId)!.set(participantKey, reservation);
      this.reservations.set(reservation.reservationId, reservation);

      const token: SignedQueueToken = {
        eventId,
        participantKey,
        sequence,
        expiryMs: expiresAtMs,
        signature: this.signQueuePayload(eventId, participantKey, sequence, expiresAtMs),
      };

      ev.auditLogs.push(`QUEUE_ENTER seq=${sequence} participant=${participantKey.slice(0, 10)} status=${status}`);
      return { reservation, token };
    });
  }

  async createOrderFromQueueToken(params: {
    token: SignedQueueToken;
    expectedTier: string;
    expectedAmountCents: number;
    nowMs?: number;
  }): Promise<MockOrder> {
    return this.mutex.runExclusive(() => {
      const { token, expectedTier, expectedAmountCents, nowMs = Date.now() } = params;
      if (!this.verifyQueueToken(token, nowMs)) {
        throw new Error('Invalid or tampered queue token signature/expiry');
      }
      const ev = this.events.get(token.eventId);
      if (!ev) throw new Error('Event not found');

      if (ev.ticketTier !== expectedTier || ev.ticketPriceCents !== expectedAmountCents) {
        throw new Error('Order amount or ticket tier mismatch');
      }

      const res = this.fastPassByParticipant.get(token.eventId)?.get(token.participantKey);
      if (!res || res.sequence !== token.sequence || res.status !== 'RESERVED') {
        throw new Error('No active RESERVED FastPass slot for token');
      }
      if (res.orderId) {
        throw new Error('Order already created for this reservation');
      }

      const order: MockOrder = {
        orderId: `ord_${crypto.randomUUID()}`,
        reservationId: res.reservationId,
        eventId: token.eventId,
        participantKey: token.participantKey,
        ticketTier: ev.ticketTier,
        amountCents: ev.ticketPriceCents,
        status: 'PENDING',
        demoNotice: 'Demo 模擬付款，不會產生真實金流',
      };
      res.orderId = order.orderId;
      this.orders.set(order.orderId, order);
      ev.auditLogs.push(`ORDER_CREATED orderId=${order.orderId} seq=${res.sequence}`);
      return order;
    });
  }

  /**
   * Server-side payment settlement callback (cannot be invoked directly with client-forged status;
   * requires server secret / internal settlement flow).
   */
  async settleMockPayment(params: {
    orderId: string;
    outcome: 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'CANCELLED';
    serverAuthSecret: string;
    nowMs?: number;
    ticketExpiryMs?: number;
  }): Promise<{ order: MockOrder; ticket?: IssuedTicket }> {
    return this.mutex.runExclusive(() => {
      const {
        orderId,
        outcome,
        serverAuthSecret,
        nowMs = Date.now(),
        ticketExpiryMs = nowMs + 86_400_000,
      } = params;

      if (serverAuthSecret !== this.serverSecret) {
        throw new Error('Unauthorized client attempt to mutate order status');
      }

      const order = this.orders.get(orderId);
      if (!order) throw new Error('Order not found');
      if (order.status !== 'PENDING') {
        throw new Error(`Order ${orderId} already finalized with status ${order.status}`);
      }

      const res = this.reservations.get(order.reservationId);
      if (!res) throw new Error('Reservation missing');
      const ev = this.events.get(order.eventId)!;

      if (outcome === 'SUCCESS') {
        if (nowMs > res.expiresAtMs) {
          throw new Error('Reservation expired before payment completion');
        }
        order.status = 'SUCCESS';
        res.status = 'PAID';

        const ticket: IssuedTicket = {
          ticketId: `tkt_${crypto.randomUUID()}`,
          orderId: order.orderId,
          eventId: order.eventId,
          ownerParticipantKey: order.participantKey,
          status: 'ACTIVE',
          tokenVersion: 1,
          expiresAtMs: ticketExpiryMs,
        };
        this.tickets.set(ticket.ticketId, ticket);
        ev.auditLogs.push(`PAYMENT_SUCCESS orderId=${orderId} ticketId=${ticket.ticketId}`);
        return { order, ticket };
      }

      // FAILED / TIMEOUT / CANCELLED -> release reservation according to event policy
      order.status = outcome;
      res.status = outcome === 'TIMEOUT' ? 'EXPIRED' : 'CANCELLED';
      this.releaseSlotInternal(order.eventId, `ORDER_${outcome}:${orderId}`, nowMs);
      return { order };
    });
  }

  async expireTimedOutReservations(eventId: string, nowMs = Date.now()): Promise<number> {
    return this.mutex.runExclusive(() => {
      const map = this.fastPassByParticipant.get(eventId);
      if (!map) return 0;
      let expiredCount = 0;
      for (const res of map.values()) {
        if (res.status === 'RESERVED' && nowMs > res.expiresAtMs) {
          res.status = 'EXPIRED';
          if (res.orderId) {
            const ord = this.orders.get(res.orderId);
            if (ord && ord.status === 'PENDING') ord.status = 'TIMEOUT';
          }
          expiredCount++;
          this.releaseSlotInternal(eventId, `RESERVATION_TIMEOUT:${res.reservationId}`, nowMs);
        }
      }
      return expiredCount;
    });
  }

  private releaseSlotInternal(eventId: string, reason: string, nowMs: number): void {
    const ev = this.events.get(eventId)!;
    if (ev.timeoutReturnTarget === 'LOTTERY_POOL') {
      ev.fastPassQuota -= 1;
      ev.lotteryQuota += 1;
      ev.auditLogs.push(
        `POOL_REALLOCATED reason=${reason} fastPass=${ev.fastPassQuota} lottery=${ev.lotteryQuota}`
      );
      return;
    }

    // Promote earliest WAITLISTED candidate in sequence order
    const map = this.fastPassByParticipant.get(eventId)!;
    const candidates = [...map.values()]
      .filter((r) => r.status === 'WAITLISTED')
      .sort((a, b) => a.sequence - b.sequence);

    if (candidates.length > 0 && this.countActiveFastPass(eventId) < ev.fastPassQuota) {
      const next = candidates[0];
      next.status = 'RESERVED';
      next.expiresAtMs = nowMs + 15 * 60_000;
      ev.auditLogs.push(`WAITLIST_PROMOTED seq=${next.sequence} reason=${reason}`);
    } else {
      ev.auditLogs.push(`SLOT_RELEASED_IDLE reason=${reason}`);
    }
  }

  /**
   * Hybrid mode: filter eligible lottery candidates (excluding anyone who got FastPass ticket/slot)
   * and allocate up to lotteryQuota winners, strictly enforcing total <= totalQuota and maxPerUser.
   */
  async allocateHybridLotteryWinners(params: {
    eventId: string;
    orderedLotteryCandidates: string[];
    nowMs?: number;
  }): Promise<{ allocatedWinners: string[]; excludedFastPassHolders: string[] }> {
    return this.mutex.runExclusive(() => {
      const { eventId, orderedLotteryCandidates, nowMs = Date.now() } = params;
      const ev = this.events.get(eventId);
      if (!ev) throw new Error('Event not found');

      const fpMap = this.fastPassByParticipant.get(eventId)!;
      const lotSet = this.lotteryAllocated.get(eventId)!;

      const excludedFastPassHolders: string[] = [];
      const allocatedWinners: string[] = [];

      for (const candidate of orderedLotteryCandidates) {
        const fp = fpMap.get(candidate);
        if (fp && (fp.status === 'PAID' || fp.status === 'RESERVED')) {
          excludedFastPassHolders.push(candidate);
          continue;
        }
        if (lotSet.has(candidate)) continue;
        if (lotSet.size >= ev.lotteryQuota) break;

        // Enforce global cap invariant
        const totalIssuedOrReserved = this.countActiveFastPass(eventId) + lotSet.size;
        if (totalIssuedOrReserved >= ev.totalQuota) {
          throw new Error('Global totalQuota cap reached');
        }

        lotSet.add(candidate);
        allocatedWinners.push(candidate);

        // Issue ticket record for lottery winner upon settlement
        const ticket: IssuedTicket = {
          ticketId: `tkt_lot_${crypto.randomUUID()}`,
          orderId: `ord_lot_${candidate.slice(0, 10)}`,
          eventId,
          ownerParticipantKey: candidate,
          status: 'ACTIVE',
          tokenVersion: 1,
          expiresAtMs: nowMs + 86_400_000,
        };
        this.tickets.set(ticket.ticketId, ticket);
      }

      ev.auditLogs.push(
        `HYBRID_LOTTERY_ALLOCATED winners=${allocatedWinners.length} excludedFastPass=${excludedFastPassHolders.length}`
      );
      return { allocatedWinners, excludedFastPassHolders };
    });
  }

  generateQrToken(ticketId: string): SignedQrPayload {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) throw new Error('Ticket not found');
    const nonce = crypto.randomBytes(16).toString('hex');
    const signature = crypto
      .createHmac('sha256', this.serverSecret)
      .update(`QR|${ticket.ticketId}|${nonce}|${ticket.tokenVersion}`)
      .digest('hex');

    return {
      ticketId: ticket.ticketId,
      nonce,
      tokenVersion: ticket.tokenVersion,
      signature,
    };
  }

  async verifyAndCheckInQr(
    qr: SignedQrPayload,
    nowMs = Date.now()
  ): Promise<{ ok: boolean; reason?: string; ticket?: IssuedTicket }> {
    return this.mutex.runExclusive(() => {
      const ticket = this.tickets.get(qr.ticketId);
      if (!ticket) return { ok: false, reason: 'TICKET_NOT_FOUND' };

      const expectedSig = crypto
        .createHmac('sha256', this.serverSecret)
        .update(`QR|${qr.ticketId}|${qr.nonce}|${qr.tokenVersion}`)
        .digest('hex');

      const a = Buffer.from(expectedSig, 'hex');
      const b = Buffer.from(qr.signature || '', 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, reason: 'INVALID_SIGNATURE' };
      }

      if (qr.tokenVersion !== ticket.tokenVersion) {
        return { ok: false, reason: 'STALE_TRANSFERRED_TOKEN' };
      }
      if (ticket.status === 'CHECKED_IN') {
        return { ok: false, reason: 'ALREADY_CHECKED_IN' };
      }
      if (ticket.status === 'REVOKED') {
        return { ok: false, reason: 'TICKET_REVOKED' };
      }
      if (ticket.status === 'EXPIRED' || nowMs > ticket.expiresAtMs) {
        ticket.status = 'EXPIRED';
        return { ok: false, reason: 'TICKET_EXPIRED' };
      }

      ticket.status = 'CHECKED_IN';
      return { ok: true, ticket };
    });
  }

  async officialTransferTicket(params: {
    ticketId: string;
    fromParticipantKey: string;
    toParticipantKey: string;
    nowMs?: number;
  }): Promise<IssuedTicket> {
    return this.mutex.runExclusive(() => {
      const { ticketId, fromParticipantKey, toParticipantKey, nowMs = Date.now() } = params;
      const ticket = this.tickets.get(ticketId);
      if (!ticket) throw new Error('Ticket not found');
      if (ticket.ownerParticipantKey !== fromParticipantKey) {
        throw new Error('Not ticket owner');
      }
      if (ticket.status !== 'ACTIVE' || nowMs > ticket.expiresAtMs) {
        throw new Error(`Ticket cannot be transferred in status ${ticket.status}`);
      }
      if (this.hasActiveEntitlementAcrossPools(ticket.eventId, toParticipantKey)) {
        throw new Error('Recipient already holds an entitlement for this event');
      }

      ticket.ownerParticipantKey = toParticipantKey;
      ticket.tokenVersion += 1; // Invalidates all previously generated QR tokens!
      this.events
        .get(ticket.eventId)
        ?.auditLogs.push(`OFFICIAL_TRANSFER ticketId=${ticketId} v=${ticket.tokenVersion}`);
      return ticket;
    });
  }

  async revokeTicket(ticketId: string): Promise<void> {
    return this.mutex.runExclusive(() => {
      const ticket = this.tickets.get(ticketId);
      if (!ticket) throw new Error('Ticket not found');
      ticket.status = 'REVOKED';
    });
  }

  getEventSummary(eventId: string) {
    const ev = this.events.get(eventId);
    if (!ev) throw new Error('Event not found');
    const activeFastPass = this.countActiveFastPass(eventId);
    const activeLottery = this.lotteryAllocated.get(eventId)!.size;
    const issuedTickets = [...this.tickets.values()].filter(
      (t) => t.eventId === eventId && t.status !== 'REVOKED'
    ).length;

    return {
      totalQuota: ev.totalQuota,
      fastPassQuota: ev.fastPassQuota,
      lotteryQuota: ev.lotteryQuota,
      activeFastPass,
      activeLottery,
      totalAllocated: activeFastPass + activeLottery,
      issuedTickets,
      auditLogs: [...ev.auditLogs],
    };
  }
}
