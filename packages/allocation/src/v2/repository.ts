import type { QueueStatus } from '@fairdrop/shared';

export interface QueueTokenV2 {
  eventId: string;
  participantKey: string;
  quantity: number;
  sequence: number;
  issuedAtMs: number;
  expiresAtMs: number;
  tokenVersion: number;
  signature: string;
}

export interface FastPassPoolConfig {
  eventId: string;
  totalCapacity: number;
  fastPassQuota: number;
  lotteryQuota: number;
  maxPerUser: number;
  salesOpensAtMs: number;
  reservationTtlMs: number;
  timeoutPolicy: 'FASTPASS_WAITLIST' | 'LOTTERY_POOL';
}

export interface QueueRecordV2 {
  id: string;
  eventId: string;
  participantKey: string;
  quantity: number;
  sequence: number;
  tokenHash: string;
  status: QueueStatus;
  issuedAtMs: number;
  expiresAtMs: number;
  lastHeartbeatAtMs?: number;
  idempotencyKey?: string;
}

export interface AllocationRepository {
  runInTransaction<T>(fn: (tx: AllocationTx) => Promise<T>): Promise<T>;
}

export interface AllocationTx {
  getPoolConfig(eventId: string): Promise<FastPassPoolConfig | null>;
  findQueueByIdempotency(eventId: string, idempotencyKey: string): Promise<QueueRecordV2 | null>;
  findQueueByParticipant(eventId: string, participantKey: string): Promise<QueueRecordV2 | null>;
  getNextSequence(eventId: string): Promise<number>;
  getActiveFastPassQuantity(eventId: string): Promise<number>;
  saveQueueRecord(rec: QueueRecordV2): Promise<void>;
  updateQueueStatus(
    id: string,
    status: QueueStatus,
    expiresAtMs?: number,
    lastHeartbeatAtMs?: number
  ): Promise<void>;
  findWaitingInOrder?(eventId: string): Promise<QueueRecordV2[]>;
  findWaitlistedInOrder(eventId: string): Promise<QueueRecordV2[]>;
  findExpiredReserved(eventId: string, nowMs: number): Promise<QueueRecordV2[]>;
  reallocateTimedOutToLottery(eventId: string, qty: number): Promise<void>;
  appendAuditLog(eventId: string, action: string, summary: Record<string, unknown>): Promise<void>;
}
