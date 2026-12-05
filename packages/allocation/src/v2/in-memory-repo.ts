import type { QueueStatus } from '@fairdrop/shared';
import type {
  AllocationRepository,
  AllocationTx,
  FastPassPoolConfig,
  QueueRecordV2,
} from './repository.js';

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

export class InMemoryAllocationRepository implements AllocationRepository {
  private readonly mutex = new AsyncMutex();
  private pools = new Map<string, FastPassPoolConfig>();
  private sequences = new Map<string, number>();
  private queues = new Map<string, QueueRecordV2>();
  public auditLogs: Array<{ eventId: string; action: string; summary: Record<string, unknown> }> = [];

  setPoolConfig(cfg: FastPassPoolConfig): void {
    this.pools.set(cfg.eventId, { ...cfg });
    if (!this.sequences.has(cfg.eventId)) {
      this.sequences.set(cfg.eventId, 1);
    }
  }

  getPoolSnapshot(eventId: string): FastPassPoolConfig | undefined {
    const p = this.pools.get(eventId);
    return p ? { ...p } : undefined;
  }

  getAllQueuesForEvent(eventId: string): QueueRecordV2[] {
    return [...this.queues.values()]
      .filter((q) => q.eventId === eventId)
      .sort((a, b) => a.sequence - b.sequence)
      .map((q) => ({ ...q }));
  }

  async runInTransaction<T>(fn: (tx: AllocationTx) => Promise<T>): Promise<T> {
    return this.mutex.runExclusive(async () => {
      const tx: AllocationTx = {
        getPoolConfig: async (eventId) => {
          const p = this.pools.get(eventId);
          return p ? { ...p } : null;
        },
        findQueueByIdempotency: async (eventId, idempotencyKey) => {
          for (const q of this.queues.values()) {
            if (q.eventId === eventId && q.idempotencyKey === idempotencyKey) return { ...q };
          }
          return null;
        },
        findQueueByParticipant: async (eventId, participantKey) => {
          let latest: QueueRecordV2 | null = null;
          for (const q of this.queues.values()) {
            if (q.eventId === eventId && q.participantKey === participantKey) {
              if (!latest || q.sequence > latest.sequence) {
                latest = { ...q };
              }
            }
          }
          return latest;
        },
        getNextSequence: async (eventId) => {
          const cur = this.sequences.get(eventId) ?? 1;
          this.sequences.set(eventId, cur + 1);
          return cur;
        },
        getActiveFastPassQuantity: async (eventId) => {
          let total = 0;
          for (const q of this.queues.values()) {
            if (
              q.eventId === eventId &&
              (q.status === 'RESERVED' || q.status === 'PURCHASE_AVAILABLE')
            ) {
              total += q.quantity;
            }
          }
          return total;
        },
        saveQueueRecord: async (rec) => {
          this.queues.set(rec.id, { ...rec });
        },
        updateQueueStatus: async (
          id,
          status: QueueStatus,
          expiresAtMs?: number,
          lastHeartbeatAtMs?: number
        ) => {
          const cur = this.queues.get(id);
          if (cur) {
            cur.status = status;
            if (expiresAtMs !== undefined) cur.expiresAtMs = expiresAtMs;
            if (lastHeartbeatAtMs !== undefined) cur.lastHeartbeatAtMs = lastHeartbeatAtMs;
          }
        },
        findWaitingInOrder: async (eventId) =>
          [...this.queues.values()]
            .filter((q) => q.eventId === eventId && q.status === 'WAITING')
            .sort((a, b) => a.sequence - b.sequence)
            .map((q) => ({ ...q })),
        findWaitlistedInOrder: async (eventId) =>
          [...this.queues.values()]
            .filter((q) => q.eventId === eventId && q.status === 'WAITLISTED')
            .sort((a, b) => a.sequence - b.sequence)
            .map((q) => ({ ...q })),
        findExpiredReserved: async (eventId, nowMs) =>
          [...this.queues.values()]
            .filter(
              (q) =>
                q.eventId === eventId &&
                (q.status === 'RESERVED' || q.status === 'PURCHASE_AVAILABLE') &&
                nowMs > q.expiresAtMs
            )
            .map((q) => ({ ...q })),
        reallocateTimedOutToLottery: async (eventId, qty) => {
          const p = this.pools.get(eventId);
          if (p) {
            p.fastPassQuota -= qty;
            p.lotteryQuota += qty;
          }
        },
        appendAuditLog: async (eventId, action, summary) => {
          this.auditLogs.push({ eventId, action, summary });
        },
      };
      return fn(tx);
    });
  }
}
