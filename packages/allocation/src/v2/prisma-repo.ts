import crypto from 'node:crypto';
import type { QueueStatus } from '@fairdrop/shared';
import type { PrismaClient } from '@prisma/client';
import type {
  AllocationRepository,
  AllocationTx,
  FastPassPoolConfig,
  QueueRecordV2,
} from './repository.js';

export class PrismaAllocationRepository implements AllocationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async runInTransaction<T>(fn: (tx: AllocationTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (ptx) => {
        const tx: AllocationTx = {
          getPoolConfig: async (eventId: string): Promise<FastPassPoolConfig | null> => {
            // Lock event row to serialize concurrent quota checks
            const rows = await ptx.$queryRaw<
              Array<{
                id: string;
                payment_ttl_sec: number;
                sales_opens_at: Date | null;
                timeout_policy: string;
              }>
            >`SELECT id, payment_ttl_sec, sales_opens_at, timeout_policy FROM events WHERE id = ${eventId}::uuid FOR UPDATE`;

            if (rows.length === 0) return null;
            const ev = rows[0];
            const ticketTypes = await ptx.ticketType.findMany({
              where: { eventId },
              include: { allocationPools: true },
            });
            if (ticketTypes.length === 0) return null;

            const tt = ticketTypes[0];
            const fpPool = tt.allocationPools.find((p) => p.poolType === 'FASTPASS');
            const lotPool = tt.allocationPools.find((p) => p.poolType === 'LOTTERY');

            return {
              eventId,
              totalCapacity: tt.totalQuantity,
              fastPassQuota: fpPool?.currentQuantity ?? 0,
              lotteryQuota: lotPool?.currentQuantity ?? 0,
              maxPerUser: tt.maxPerUser,
              salesOpensAtMs: ev.sales_opens_at ? ev.sales_opens_at.getTime() : 0,
              reservationTtlMs: ev.payment_ttl_sec * 1000,
              timeoutPolicy:
                ev.timeout_policy === 'LOTTERY_POOL' ? 'LOTTERY_POOL' : 'FASTPASS_WAITLIST',
            };
          },

          findQueueByIdempotency: async (eventId, idempotencyKey) => {
            const row = await ptx.queueEntry.findFirst({
              where: { eventId, queueTokenHash: idempotencyKey },
            });
            if (!row) return null;
            return {
              id: row.id,
              eventId: row.eventId,
              participantKey: row.participantKey,
              quantity: 1,
              sequence: Number(row.queueNumber),
              tokenHash: row.queueTokenHash,
              status: row.status as QueueStatus,
              issuedAtMs: row.createdAt.getTime(),
              expiresAtMs: row.expiresAt?.getTime() ?? row.createdAt.getTime() + 900_000,
            };
          },

          findQueueByParticipant: async (eventId, participantKey) => {
            const row = await ptx.queueEntry.findUnique({
              where: { eventId_participantKey: { eventId, participantKey } },
            });
            if (!row) return null;
            return {
              id: row.id,
              eventId: row.eventId,
              participantKey: row.participantKey,
              quantity: 1,
              sequence: Number(row.queueNumber),
              tokenHash: row.queueTokenHash,
              status: row.status as QueueStatus,
              issuedAtMs: row.createdAt.getTime(),
              expiresAtMs: row.expiresAt?.getTime() ?? row.createdAt.getTime() + 900_000,
            };
          },

          getNextSequence: async (eventId) => {
            const agg = await ptx.queueEntry.aggregate({
              where: { eventId },
              _max: { queueNumber: true },
            });
            return Number(agg._max.queueNumber ?? 0n) + 1;
          },

          getActiveFastPassQuantity: async (eventId) => {
            return ptx.queueEntry.count({
              where: {
                eventId,
                status: { in: ['RESERVED', 'PURCHASE_AVAILABLE'] },
              },
            });
          },

          saveQueueRecord: async (rec: QueueRecordV2) => {
            await ptx.queueEntry.create({
              data: {
                id: rec.id,
                eventId: rec.eventId,
                participantKey: rec.participantKey,
                queueNumber: BigInt(rec.sequence),
                queueTokenHash: rec.tokenHash,
                status: rec.status,
                expiresAt: new Date(rec.expiresAtMs),
              },
            });
          },

          updateQueueStatus: async (id, status, expiresAtMs) => {
            await ptx.queueEntry.update({
              where: { id },
              data: {
                status,
                ...(expiresAtMs !== undefined ? { expiresAt: new Date(expiresAtMs) } : {}),
              },
            });
          },

          findWaitlistedInOrder: async (eventId) => {
            const rows = await ptx.queueEntry.findMany({
              where: { eventId, status: 'WAITLISTED' },
              orderBy: { queueNumber: 'asc' },
            });
            return rows.map((row) => ({
              id: row.id,
              eventId: row.eventId,
              participantKey: row.participantKey,
              quantity: 1,
              sequence: Number(row.queueNumber),
              tokenHash: row.queueTokenHash,
              status: row.status as QueueStatus,
              issuedAtMs: row.createdAt.getTime(),
              expiresAtMs: row.expiresAt?.getTime() ?? row.createdAt.getTime() + 900_000,
            }));
          },

          findExpiredReserved: async (eventId, nowMs) => {
            const rows = await ptx.queueEntry.findMany({
              where: {
                eventId,
                status: { in: ['RESERVED', 'PURCHASE_AVAILABLE'] },
                expiresAt: { lt: new Date(nowMs) },
              },
            });
            return rows.map((row) => ({
              id: row.id,
              eventId: row.eventId,
              participantKey: row.participantKey,
              quantity: 1,
              sequence: Number(row.queueNumber),
              tokenHash: row.queueTokenHash,
              status: row.status as QueueStatus,
              issuedAtMs: row.createdAt.getTime(),
              expiresAtMs: row.expiresAt?.getTime() ?? nowMs,
            }));
          },

          reallocateTimedOutToLottery: async (eventId, qty) => {
            await ptx.allocationPool.updateMany({
              where: { eventId, poolType: 'FASTPASS' },
              data: { currentQuantity: { decrement: qty } },
            });
            await ptx.allocationPool.updateMany({
              where: { eventId, poolType: 'LOTTERY' },
              data: { currentQuantity: { increment: qty } },
            });
          },

          appendAuditLog: async (eventId, action, summary) => {
            await ptx.auditLog.create({
              data: {
                id: crypto.randomUUID(),
                actorId: 'SYSTEM',
                actorRole: 'SYSTEM',
                action,
                targetType: 'EVENT',
                targetId: eventId,
                summaryJson: JSON.stringify(summary),
                source: 'FASTPASS_ENGINE',
              },
            });
          },
        };
        return fn(tx);
      },
      { maxWait: 10_000, timeout: 30_000 }
    );
  }
}
