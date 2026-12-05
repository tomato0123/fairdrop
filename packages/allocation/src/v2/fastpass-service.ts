import crypto from 'node:crypto';
import type { AllocationRepository, QueueRecordV2, QueueTokenV2 } from './repository.js';

export class FastPassError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class FastPassServiceV2 {
  constructor(
    private readonly repo: AllocationRepository,
    private readonly queueHmacSecret: string
  ) {
    if (!queueHmacSecret || queueHmacSecret.length < 16) {
      throw new Error('queueHmacSecret must be at least 16 chars');
    }
  }

  signQueueToken(payload: Omit<QueueTokenV2, 'signature'>): QueueTokenV2 {
    const signature = crypto
      .createHmac('sha256', this.queueHmacSecret)
      .update(
        `QUEUE_V2|${payload.eventId}|${payload.participantKey}|${payload.quantity}|${payload.sequence}|${payload.issuedAtMs}|${payload.expiresAtMs}|${payload.tokenVersion}`
      )
      .digest('hex');
    return { ...payload, signature };
  }

  verifyQueueToken(token: QueueTokenV2, nowMs = Date.now()): boolean {
    if (nowMs > token.expiresAtMs) return false;
    const expected = this.signQueueToken({
      eventId: token.eventId,
      participantKey: token.participantKey,
      quantity: token.quantity,
      sequence: token.sequence,
      issuedAtMs: token.issuedAtMs,
      expiresAtMs: token.expiresAtMs,
      tokenVersion: token.tokenVersion,
    }).signature;

    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(token.signature || '', 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  hashToken(signature: string): string {
    return crypto.createHash('sha256').update(signature).digest('hex');
  }

  async enterQueue(params: {
    eventId: string;
    participantKey: string;
    quantity?: number;
    idempotencyKey?: string;
    stageInWaitingRoom?: boolean;
    nowMs?: number;
  }): Promise<{ record: QueueRecordV2; token: QueueTokenV2; idempotentReplay: boolean }> {
    const {
      eventId,
      participantKey,
      quantity = 1,
      idempotencyKey,
      stageInWaitingRoom = false,
      nowMs = Date.now(),
    } = params;

    return this.repo.runInTransaction(async (tx) => {
      const pool = await tx.getPoolConfig(eventId);
      if (!pool) {
        throw new FastPassError(404, 'EVENT_NOT_FOUND', 'Event pool config not found');
      }

      if (nowMs < pool.salesOpensAtMs) {
        throw new FastPassError(403, 'SALES_NOT_OPEN', 'FastPass sales have not opened yet');
      }

      if (quantity <= 0 || quantity > pool.maxPerUser) {
        throw new FastPassError(
          400,
          'EXCEEDS_MAX_PER_USER',
          `Quantity ${quantity} exceeds maxPerUser (${pool.maxPerUser})`
        );
      }

      if (idempotencyKey) {
        const replay = await tx.findQueueByIdempotency(eventId, idempotencyKey);
        if (replay) {
          const token = this.signQueueToken({
            eventId: replay.eventId,
            participantKey: replay.participantKey,
            quantity: replay.quantity,
            sequence: replay.sequence,
            issuedAtMs: replay.issuedAtMs,
            expiresAtMs: replay.expiresAtMs,
            tokenVersion: 2,
          });
          return { record: replay, token, idempotentReplay: true };
        }
      }

      const existing = await tx.findQueueByParticipant(eventId, participantKey);
      if (
        existing &&
        existing.status !== 'CANCELLED' &&
        existing.status !== 'EXPIRED' &&
        existing.status !== 'ABANDONED'
      ) {
        throw new FastPassError(
          409,
          'DUPLICATE_PARTICIPANT',
          'Participant already holds an active queue entry for this event'
        );
      }

      const sequence = await tx.getNextSequence(eventId);
      const activeQty = await tx.getActiveFastPassQuantity(eventId);
      const hasCapacity = activeQty + quantity <= pool.fastPassQuota;
      const status = stageInWaitingRoom
        ? 'WAITING'
        : hasCapacity
          ? 'RESERVED'
          : 'WAITLISTED';
      const expiresAtMs = nowMs + pool.reservationTtlMs;

      const token = this.signQueueToken({
        eventId,
        participantKey,
        quantity,
        sequence,
        issuedAtMs: nowMs,
        expiresAtMs,
        tokenVersion: 2,
      });

      const record: QueueRecordV2 = {
        id: crypto.randomUUID(),
        eventId,
        participantKey,
        quantity,
        sequence,
        tokenHash: this.hashToken(token.signature),
        status,
        issuedAtMs: nowMs,
        expiresAtMs,
        lastHeartbeatAtMs: nowMs,
        idempotencyKey,
      };

      await tx.saveQueueRecord(record);
      await tx.appendAuditLog(eventId, 'QUEUE_ENTER', {
        sequence,
        quantity,
        status,
      });

      return { record, token, idempotentReplay: false };
    });
  }

  async processExpiredReservations(eventId: string, nowMs = Date.now()): Promise<{
    expiredCount: number;
    promotedSequences: number[];
  }> {
    return this.repo.runInTransaction(async (tx) => {
      const pool = await tx.getPoolConfig(eventId);
      if (!pool) return { expiredCount: 0, promotedSequences: [] };

      const expired = await tx.findExpiredReserved(eventId, nowMs);
      const promotedSequences: number[] = [];

      for (const item of expired) {
        await tx.updateQueueStatus(item.id, 'EXPIRED');
        if (pool.timeoutPolicy === 'LOTTERY_POOL') {
          await tx.reallocateTimedOutToLottery(eventId, item.quantity);
          await tx.appendAuditLog(eventId, 'POOL_REALLOCATED_TO_LOTTERY', {
            releasedQty: item.quantity,
            sequence: item.sequence,
          });
        } else {
          const waitlisted = await tx.findWaitlistedInOrder(eventId);
          const candidate = waitlisted.find((w) => w.quantity <= item.quantity);
          if (candidate) {
            await tx.updateQueueStatus(
              candidate.id,
              'RESERVED',
              nowMs + pool.reservationTtlMs
            );
            promotedSequences.push(candidate.sequence);
            await tx.appendAuditLog(eventId, 'WAITLIST_PROMOTED', {
              fromSequence: item.sequence,
              toSequence: candidate.sequence,
            });
          }
        }
      }

      return { expiredCount: expired.length, promotedSequences };
    });
  }

  /**
   * PRD v2.1 §7.5 & §13.5:
   * Record queue heartbeat during WAITING; allow seamless recovery within grace period,
   * and mark ABANDONED only after (heartbeatTimeoutMs + gracePeriodMs) has elapsed.
   */
  async recordHeartbeat(params: {
    eventId: string;
    participantKey: string;
    heartbeatTimeoutMs?: number;
    gracePeriodMs?: number;
    nowMs?: number;
  }): Promise<{
    record: QueueRecordV2;
    recoveredFromGrace: boolean;
    connectionHealth: 'CONNECTED' | 'ABANDONED';
  }> {
    const {
      eventId,
      participantKey,
      heartbeatTimeoutMs = 15_000,
      gracePeriodMs = 20_000,
      nowMs = Date.now(),
    } = params;

    return this.repo.runInTransaction(async (tx) => {
      const entry = await tx.findQueueByParticipant(eventId, participantKey);
      if (!entry) {
        throw new FastPassError(404, 'QUEUE_NOT_FOUND', 'No queue entry found for participant');
      }

      if (entry.status === 'ABANDONED' || entry.status === 'CANCELLED' || entry.status === 'EXPIRED') {
        throw new FastPassError(
          409,
          'QUEUE_TERMINATED',
          `Queue entry is already ${entry.status} and cannot be recovered`
        );
      }

      // PRD v2.1 §7.5: Once RESERVED / PURCHASE_AVAILABLE, temporary disconnect does NOT cancel reservation
      if (entry.status !== 'WAITING') {
        await tx.updateQueueStatus(entry.id, entry.status, entry.expiresAtMs, nowMs);
        return {
          record: { ...entry, lastHeartbeatAtMs: nowMs },
          recoveredFromGrace: false,
          connectionHealth: 'CONNECTED',
        };
      }

      const lastHb = entry.lastHeartbeatAtMs ?? entry.issuedAtMs;
      const elapsed = nowMs - lastHb;
      if (elapsed > heartbeatTimeoutMs + gracePeriodMs) {
        await tx.updateQueueStatus(entry.id, 'ABANDONED', entry.expiresAtMs, lastHb);
        await tx.appendAuditLog(eventId, 'QUEUE_ABANDONED_TIMEOUT', {
          sequence: entry.sequence,
          elapsedMs: elapsed,
        });
        return {
          record: { ...entry, status: 'ABANDONED' },
          recoveredFromGrace: false,
          connectionHealth: 'ABANDONED',
        };
      }

      const wasInGrace = elapsed > heartbeatTimeoutMs;
      await tx.updateQueueStatus(entry.id, entry.status, entry.expiresAtMs, nowMs);
      if (wasInGrace) {
        await tx.appendAuditLog(eventId, 'QUEUE_RECOVERED_IN_GRACE', {
          sequence: entry.sequence,
          elapsedMs: elapsed,
        });
      }

      return {
        record: { ...entry, lastHeartbeatAtMs: nowMs },
        recoveredFromGrace: wasInGrace,
        connectionHealth: 'CONNECTED',
      };
    });
  }

  /**
   * PRD v2.1 §7.5 & §13.5:
   * Sweep WAITING entries whose heartbeat + grace period has elapsed -> mark ABANDONED.
   * Does NOT touch RESERVED orders/entries (those stay protected until payment deadline).
   */
  async sweepAbandonedWaiting(params: {
    eventId: string;
    heartbeatTimeoutMs?: number;
    gracePeriodMs?: number;
    /** When true, remaining WAITING users are auto-admitted if quota allows. Default false (users advance explicitly). */
    admitRemaining?: boolean;
    nowMs?: number;
  }): Promise<{ abandonedParticipants: string[]; promotedParticipantKeys: string[] }> {
    const {
      eventId,
      heartbeatTimeoutMs = 15_000,
      gracePeriodMs = 20_000,
      admitRemaining = false,
      nowMs = Date.now(),
    } = params;

    return this.repo.runInTransaction(async (tx) => {
      const pool = await tx.getPoolConfig(eventId);
      if (!pool || !tx.findWaitingInOrder) {
        return { abandonedParticipants: [], promotedParticipantKeys: [] };
      }

      const waiting = await tx.findWaitingInOrder(eventId);
      const abandonedParticipants: string[] = [];
      for (const w of waiting) {
        const lastHb = w.lastHeartbeatAtMs ?? w.issuedAtMs;
        if (nowMs - lastHb > heartbeatTimeoutMs + gracePeriodMs) {
          await tx.updateQueueStatus(w.id, 'ABANDONED');
          abandonedParticipants.push(w.participantKey);
          await tx.appendAuditLog(eventId, 'QUEUE_ABANDONED_SWEEP', {
            sequence: w.sequence,
          });
        }
      }

      // Optionally admit remaining active WAITING entries if quota allows
      const promotedParticipantKeys: string[] = [];
      const stillWaiting = admitRemaining ? await tx.findWaitingInOrder(eventId) : [];
      let activeQty = await tx.getActiveFastPassQuantity(eventId);
      for (const candidate of stillWaiting) {
        if (activeQty + candidate.quantity <= pool.fastPassQuota) {
          await tx.updateQueueStatus(
            candidate.id,
            'PURCHASE_AVAILABLE',
            nowMs + pool.reservationTtlMs,
            nowMs
          );
          activeQty += candidate.quantity;
          promotedParticipantKeys.push(candidate.participantKey);
          await tx.appendAuditLog(eventId, 'QUEUE_ADMITTED_TO_PURCHASE', {
            sequence: candidate.sequence,
          });
        }
      }

      return { abandonedParticipants, promotedParticipantKeys };
    });
  }

  /**
   * PRD v2.1 §7.5: Advance a WAITING user into PURCHASE_AVAILABLE (or WAITLISTED if full).
   */
  async advanceWaitingParticipant(params: {
    eventId: string;
    participantKey: string;
    nowMs?: number;
  }): Promise<QueueRecordV2> {
    const { eventId, participantKey, nowMs = Date.now() } = params;
    return this.repo.runInTransaction(async (tx) => {
      const pool = await tx.getPoolConfig(eventId);
      if (!pool) throw new FastPassError(404, 'EVENT_NOT_FOUND', 'Event pool not found');
      const entry = await tx.findQueueByParticipant(eventId, participantKey);
      if (!entry) throw new FastPassError(404, 'QUEUE_NOT_FOUND', 'Queue entry not found');
      if (entry.status !== 'WAITING') return entry;

      const activeQty = await tx.getActiveFastPassQuantity(eventId);
      const nextStatus =
        activeQty + entry.quantity <= pool.fastPassQuota ? 'PURCHASE_AVAILABLE' : 'WAITLISTED';
      const nextExpiry = nowMs + pool.reservationTtlMs;
      await tx.updateQueueStatus(entry.id, nextStatus, nextExpiry, nowMs);
      await tx.appendAuditLog(eventId, 'QUEUE_GATE_ADMISSION', {
        sequence: entry.sequence,
        nextStatus,
      });
      return { ...entry, status: nextStatus, expiresAtMs: nextExpiry, lastHeartbeatAtMs: nowMs };
    });
  }

  /**
   * PRD v2.1 §6.1, §13.1, §13.5:
   * Voluntary leave queue OR release active slot upon voluntary order cancellation / expiry,
   * atomically promoting the next eligible WAITLISTED or WAITING participant.
   */
  async cancelOrReleaseParticipantSlot(params: {
    eventId: string;
    participantKey: string;
    newStatus: 'CANCELLED' | 'EXPIRED';
    reason: string;
    nowMs?: number;
  }): Promise<{
    releasedEntry: QueueRecordV2 | null;
    promotedEntry: QueueRecordV2 | null;
  }> {
    const { eventId, participantKey, newStatus, reason, nowMs = Date.now() } = params;
    return this.repo.runInTransaction(async (tx) => {
      const pool = await tx.getPoolConfig(eventId);
      const entry = await tx.findQueueByParticipant(eventId, participantKey);
      if (!entry) return { releasedEntry: null, promotedEntry: null };
      if (
        entry.status === 'CANCELLED' ||
        entry.status === 'EXPIRED' ||
        entry.status === 'ABANDONED'
      ) {
        return { releasedEntry: entry, promotedEntry: null };
      }

      const wasHoldingCapacity =
        entry.status === 'RESERVED' || entry.status === 'PURCHASE_AVAILABLE';
      await tx.updateQueueStatus(entry.id, newStatus, entry.expiresAtMs);
      await tx.appendAuditLog(eventId, 'QUEUE_SLOT_RELEASED', {
        sequence: entry.sequence,
        prevStatus: entry.status,
        newStatus,
        reason,
      });

      let promotedEntry: QueueRecordV2 | null = null;
      if (wasHoldingCapacity && pool) {
        if (pool.timeoutPolicy === 'LOTTERY_POOL' && newStatus === 'EXPIRED') {
          await tx.reallocateTimedOutToLottery(eventId, entry.quantity);
          await tx.appendAuditLog(eventId, 'POOL_REALLOCATED_TO_LOTTERY', {
            releasedQty: entry.quantity,
            sequence: entry.sequence,
          });
        } else {
          const waitlisted = await tx.findWaitlistedInOrder(eventId);
          const waiting = tx.findWaitingInOrder ? await tx.findWaitingInOrder(eventId) : [];
          const candidates = [...waitlisted, ...waiting].sort((a, b) => a.sequence - b.sequence);
          const activeQty = await tx.getActiveFastPassQuantity(eventId);
          const next = candidates.find((c) => activeQty + c.quantity <= pool.fastPassQuota);
          if (next) {
            const promotedExpires = nowMs + pool.reservationTtlMs;
            await tx.updateQueueStatus(next.id, 'PURCHASE_AVAILABLE', promotedExpires, nowMs);
            promotedEntry = {
              ...next,
              status: 'PURCHASE_AVAILABLE',
              expiresAtMs: promotedExpires,
              lastHeartbeatAtMs: nowMs,
            };
            await tx.appendAuditLog(eventId, 'WAITLIST_PROMOTED', {
              fromSequence: entry.sequence,
              toSequence: next.sequence,
              reason,
            });
          }
        }
      }

      return {
        releasedEntry: { ...entry, status: newStatus },
        promotedEntry,
      };
    });
  }
}
