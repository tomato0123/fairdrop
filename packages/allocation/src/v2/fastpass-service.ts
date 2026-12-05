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
    nowMs?: number;
  }): Promise<{ record: QueueRecordV2; token: QueueTokenV2; idempotentReplay: boolean }> {
    const { eventId, participantKey, quantity = 1, idempotencyKey, nowMs = Date.now() } = params;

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
        existing.status !== 'EXPIRED'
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
      const status = hasCapacity ? 'RESERVED' : 'WAITLISTED';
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
}
