import type { FastPassServiceV2, InMemoryAllocationRepository } from '@fairdrop/allocation';
import type { TicketingServiceV2 } from '@fairdrop/ticketing';
import type { DepositFlows } from './deposit-flows.js';
import type { EventService } from './events.js';
import type { NotificationService } from './notifications.js';
import type { VenueSeatService } from './venue-seats.js';

/** PRD v2.1 §13.5: heartbeat timeout + grace period are announced, adjustable system settings. */
export const HEARTBEAT_TIMEOUT_MS = 15_000;
export const HEARTBEAT_GRACE_MS = 20_000;

export interface ExpirySweeper {
  sweepEvent(eventId: string, nowMs: number): Promise<void>;
  sweepAll(nowMs: number): Promise<void>;
}

/**
 * PRD v2.1 §13.5: all timeout jobs run on the backend.
 * 1. Pending orders past their payment deadline  -> EXPIRED, seats released, waitlist promoted
 * 2. Purchase qualifications past expiry with no live order -> EXPIRED, slot released
 * 3. WAITING queue entries past heartbeat timeout + grace period -> ABANDONED
 * 4. Safety net: stray seat holds past their deadline -> released
 * 5. Deposits of expired orders -> REFUNDED (ORDER_CANCELLED) unless still backing a purchase
 * 6. Lottery winners past their purchase window -> qualification EXPIRED (deposit refunded),
 *    next waitlisted participant promoted
 * RESERVED entries holding a live/paid order are never touched by a disconnect.
 */
export function createExpirySweeper(deps: {
  eventService: EventService;
  allocationRepo: InMemoryAllocationRepository;
  fastPassService: FastPassServiceV2;
  ticketingService: TicketingServiceV2;
  venueSeatService: VenueSeatService;
  notifications?: NotificationService;
  /** Set after construction (DepositFlows itself needs the sweeper's sibling services). */
  depositFlows?: () => DepositFlows | undefined;
}): ExpirySweeper {
  const { allocationRepo, fastPassService, ticketingService, venueSeatService } = deps;

  async function sweepEvent(eventId: string, nowMs: number): Promise<void> {
    const flows = deps.depositFlows?.();
    const hasPool = Boolean(allocationRepo.getPoolSnapshot(eventId));
    const nowIso = new Date(nowMs).toISOString();

    if (!hasPool) {
      // LuckyDraw-only events have no FastPass pool: still expire unpaid orders, free their seats,
      // release deposits and run the lottery qualification window.
      const expired = await ticketingService.sweepExpiredPendingOrders(eventId, nowMs);
      for (const o of expired) {
        if (o.seatIds?.length) {
          await venueSeatService.releaseOrderSeats({
            eventId,
            orderId: o.id,
            reason: 'PAYMENT_TIMEOUT',
            poolType: 'LOTTERY',
            releasedParticipantKey: o.participantKey,
            nowIso,
          });
        }
        flows?.releaseAfterOrderEnded(eventId, o.participantKey);
      }
      flows?.sweepLottery(eventId);
      return;
    }

    // 1. Expired pending orders
    const expiredOrders = await ticketingService.sweepExpiredPendingOrders(eventId, nowMs);
    for (const o of expiredOrders) {
      const { promotedEntry } = await fastPassService.cancelOrReleaseParticipantSlot({
        eventId,
        participantKey: o.participantKey,
        newStatus: 'EXPIRED',
        reason: 'PAYMENT_TIMEOUT',
        nowMs,
      });
      await venueSeatService.releaseOrderSeats({
        eventId,
        orderId: o.id,
        reason: 'PAYMENT_TIMEOUT',
        poolType: 'FASTPASS',
        releasedParticipantKey: o.participantKey,
        promotedParticipantKey: promotedEntry?.participantKey,
        nowIso,
      });
      flows?.releaseAfterOrderEnded(eventId, o.participantKey);
      deps.notifications?.push({
        userId: o.userId,
        type: 'ORDER_EXPIRED',
        title: '付款期限屆滿，保留座位已釋出',
        body: `訂單逾時未付款，座位 ${
          o.seatIds?.join(', ') || '名額'
        } 已釋出。`,
      });
    }

    // 2. Purchase qualifications expired without a live order
    const stale = await allocationRepo.runInTransaction((tx) => tx.findExpiredReserved(eventId, nowMs));
    for (const q of stale) {
      if (ticketingService.hasLiveOrder(eventId, q.participantKey, nowMs)) continue;
      const { promotedEntry } = await fastPassService.cancelOrReleaseParticipantSlot({
        eventId,
        participantKey: q.participantKey,
        newStatus: 'EXPIRED',
        reason: 'QUALIFICATION_EXPIRED',
        nowMs,
      });
      venueSeatService.recordQueueReleaseLog({
        eventId,
        reason: 'QUALIFICATION_EXPIRED',
        poolType: 'FASTPASS',
        releasedParticipantKey: q.participantKey,
        promotedParticipantKey: promotedEntry?.participantKey,
        nowIso,
      });
    }

    // 3. WAITING entries that lost heartbeat beyond the grace period
    const swept = await fastPassService.sweepAbandonedWaiting({
      eventId,
      heartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
      gracePeriodMs: HEARTBEAT_GRACE_MS,
      nowMs,
    });
    for (const key of swept.abandonedParticipants) {
      venueSeatService.recordQueueReleaseLog({
        eventId,
        reason: 'QUEUE_HEARTBEAT_ABANDONED',
        poolType: 'FASTPASS',
        releasedParticipantKey: key,
        nowIso,
      });
    }

    // 4. Safety net for stray seat holds
    await venueSeatService.releaseExpiredHolds(eventId, nowMs);

    // 6. Lottery qualification windows (Hybrid)
    flows?.sweepLottery(eventId);
  }

  async function sweepAll(nowMs: number): Promise<void> {
    for (const ev of deps.eventService.listEvents({ limit: 50 }).items) {
      await sweepEvent(ev.id, nowMs);
    }
  }

  return { sweepEvent, sweepAll };
}
