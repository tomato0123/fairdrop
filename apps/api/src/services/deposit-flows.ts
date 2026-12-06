import type { TicketingServiceV2 } from '@fairdrop/ticketing';
import type { DepositRecord, DepositSettings, EventDepositSummary } from '@fairdrop/shared';
import type { LotteryRunMemory } from '../routes/lottery.js';
import type { DepositService, NoShowClassification } from './deposits.js';
import type { EventClock } from './event-clock.js';
import { depositSettingsOf, type EventRecord, type EventService } from './events.js';
import {
  isPendingDraw,
  lotteryStanding,
  sweepLotteryQualifications,
} from './lottery-qualification.js';
import type { NotificationService } from './notifications.js';

/** Anyone may settle no-shows this long after the event date (SPEC §4); before that only the organizer. */
export const PUBLIC_SETTLEMENT_DELAY_MS = 24 * 3600_000;

export interface FlowResponse {
  statusCode: number;
  body: Record<string, unknown>;
}

/**
 * Glue between the deposit ledger and the ticketing / lottery state. Routes and the expiry sweeper call
 * these so every path (cancel, expiry, check-in, transfer, draw, settlement) applies the same rules.
 */
export class DepositFlows {
  constructor(
    private readonly deps: {
      depositService: DepositService;
      ticketingService: TicketingServiceV2;
      eventService: EventService;
      lotteryRuns: Map<string, LotteryRunMemory>;
      eventClock: EventClock;
      notifications?: NotificationService;
      now?: () => Date;
    }
  ) {}

  private realNowMs(): number {
    return (this.deps.now ?? (() => new Date()))().getTime();
  }

  findEvent(eventId: string): EventRecord | undefined {
    try {
      return this.deps.eventService.getEvent(eventId);
    } catch {
      return undefined;
    }
  }

  settingsOf(ev: EventRecord): DepositSettings {
    return depositSettingsOf(ev);
  }

  /** Event-scoped "now" (moves with demo time travel). */
  eventNowMs(eventId: string): number {
    return this.deps.eventClock.nowMs(eventId);
  }

  revealDeadlineMs(ev: EventRecord | undefined): number | undefined {
    return ev?.revealDeadline ? new Date(ev.revealDeadline).getTime() : undefined;
  }

  /** revealDeadline passed, the lottery was committed but neither executed successfully nor cancelled. */
  isRevealOverdue(eventId: string): boolean {
    const run = this.deps.lotteryRuns.get(eventId);
    const deadline = this.revealDeadlineMs(this.findEvent(eventId));
    if (!run || deadline === undefined || run.cancelledAtIso) return false;
    if (run.bundle?.status === 'COMPLETED') return false;
    return this.eventNowMs(eventId) > deadline;
  }

  /** The participant still has a live (pending in-window or paid) order or a VALID ticket. */
  holdsPurchase(eventId: string, participantKey: string): boolean {
    const t = this.deps.ticketingService;
    return t.hasLiveOrder(eventId, participantKey, this.realNowMs()) || t.hasValidTicket(eventId, participantKey);
  }

  /**
   * After an order was cancelled, expired or refunded: refund the deposit (ORDER_CANCELLED) unless it
   * still backs something — another live order, a held ticket, or a lottery entry awaiting the draw.
   */
  releaseAfterOrderEnded(eventId: string, participantKey: string): DepositRecord | null {
    if (this.holdsPurchase(eventId, participantKey)) return null;
    const run = this.deps.lotteryRuns.get(eventId);
    if (run && isPendingDraw(run, participantKey)) return null;
    return this.deps.depositService.refund(eventId, participantKey, 'ORDER_CANCELLED');
  }

  summary(eventId: string): EventDepositSummary | undefined {
    const ev = this.findEvent(eventId);
    if (!ev) return undefined;
    return this.deps.depositService.summary({
      eventId,
      settings: this.settingsOf(ev),
      revealOverdue: this.isRevealOverdue(eventId),
      simulatedNowIso: this.deps.eventClock.simulatedNowIso(eventId),
    });
  }

  /** SPEC §3: anyone may cancel a lottery whose organizer missed revealDeadline. */
  cancelMissingReveal(eventId: string): FlowResponse {
    const run = this.deps.lotteryRuns.get(eventId);
    if (!run) {
      return {
        statusCode: 404,
        body: { error: 'LOTTERY_NOT_INITIALIZED', message: '此活動尚未公布 Seed Commitment，沒有可取消的抽籤' },
      };
    }
    const stored = this.deps.depositService.getMissingRevealResult(eventId);
    if (stored) {
      return {
        statusCode: 409,
        body: { error: 'ALREADY_SETTLED', message: '此抽籤已因逾時未開獎取消並完成退款', ...stored, bond: this.deps.depositService.getBond(eventId) },
      };
    }
    if (run.bundle?.status === 'COMPLETED') {
      return {
        statusCode: 409,
        body: { error: 'LOTTERY_ALREADY_EXECUTED', message: '主辦方已完成開獎，不能取消' },
      };
    }
    const ev = this.findEvent(eventId);
    const deadline = this.revealDeadlineMs(ev);
    if (deadline === undefined || this.eventNowMs(eventId) <= deadline) {
      return {
        statusCode: 409,
        body: {
          error: 'REVEAL_NOT_OVERDUE',
          message: deadline === undefined ? '此活動未設定開獎期限' : '開獎期限尚未到，主辦方仍可開獎',
          revealDeadline: ev?.revealDeadline,
        },
      };
    }

    run.cancelledAtIso = new Date(this.eventNowMs(eventId)).toISOString();
    run.locked = true;
    const registrants = run.participants.map((p) => ({
      participantKey: p.participantKey,
      userId: run.registrantUserIds?.[p.participantKey] ?? `unknown:${p.participantKey}`,
    }));
    const { result } = this.deps.depositService.cancelMissingReveal({
      eventId,
      registrants,
      stillBacksPurchase: (k) => this.holdsPurchase(eventId, k),
    });
    for (const r of registrants) {
      if (r.userId.startsWith('unknown:')) continue;
      this.deps.notifications?.push({
        userId: r.userId,
        type: 'LOTTERY_CANCELLED_MISSING_REVEAL',
        title: '主辦方逾時未開獎，抽籤已取消',
        body: `押金已全額退回，並分得主辦方保證金 ${result.perParticipantBonusMec} MEC（Demo 模擬）。`,
      });
    }
    return { statusCode: 200, body: { ...result, bond: this.deps.depositService.getBond(eventId) } };
  }

  /** SPEC §4: forfeit no-show deposits after the event and distribute them per noShowPolicy. */
  settleNoShows(eventId: string, actorUserId: string): FlowResponse {
    const ev = this.findEvent(eventId);
    if (!ev) return { statusCode: 404, body: { error: 'EVENT_NOT_FOUND', message: '找不到此活動' } };
    const stored = this.deps.depositService.getNoShowResult(eventId);
    if (stored) {
      return {
        statusCode: 409,
        body: { error: 'ALREADY_SETTLED', message: '此活動的未出席押金已結算過', ...stored },
      };
    }
    const now = this.eventNowMs(eventId);
    const eventDateMs = new Date(ev.eventDate).getTime();
    if (now < eventDateMs) {
      return {
        statusCode: 409,
        body: { error: 'EVENT_NOT_ENDED', message: '活動尚未結束，不能結算未出席押金', eventDate: ev.eventDate },
      };
    }
    if (actorUserId !== ev.organizerId && now < eventDateMs + PUBLIC_SETTLEMENT_DELAY_MS) {
      return {
        statusCode: 403,
        body: {
          error: 'FORBIDDEN',
          message: '活動結束 24 小時內僅主辦方可結算；之後任何人都能結算',
          publicSettlementAt: new Date(eventDateMs + PUBLIC_SETTLEMENT_DELAY_MS).toISOString(),
        },
      };
    }

    // A lottery that was never revealed must be cancelled first (bond slashed, deposits refunded).
    if (this.isRevealOverdue(eventId)) this.cancelMissingReveal(eventId);

    const run = this.deps.lotteryRuns.get(eventId);
    const classify = (d: DepositRecord): NoShowClassification => {
      if (this.deps.ticketingService.hasValidTicket(eventId, d.participantKey)) return 'NO_SHOW';
      const { standing } = lotteryStanding(run, d.participantKey);
      if (standing === 'WAITLISTED' || standing === 'NOT_SELECTED') return 'NOT_SELECTED';
      if (standing === 'PENDING_DRAW' || standing === 'CANCELLED') return 'MISSING_REVEAL';
      return 'QUALIFICATION_EXPIRED';
    };
    const { result } = this.deps.depositService.settleNoShows({
      eventId,
      policy: ev.noShowPolicy,
      organizerId: ev.organizerId,
      classify,
    });
    return { statusCode: 200, body: { ...result } };
  }

  /** Expires lottery qualifications past their window and promotes the waitlist (expiry sweeper). */
  sweepLottery(eventId: string): { expired: string[]; promoted: string[] } {
    const run = this.deps.lotteryRuns.get(eventId);
    const ev = this.findEvent(eventId);
    if (!run || !ev) return { expired: [], promoted: [] };
    const res = sweepLotteryQualifications(
      run,
      this.eventNowMs(eventId),
      new Date(ev.eventDate).getTime(),
      (k) => this.holdsPurchase(eventId, k)
    );
    for (const k of res.expired) {
      this.deps.depositService.refund(eventId, k, 'QUALIFICATION_EXPIRED');
      const userId = run.registrantUserIds?.[k];
      if (userId) {
        this.deps.notifications?.push({
          userId,
          type: 'LOTTERY_QUALIFICATION_EXPIRED',
          title: '中籤購票期限已過',
          body: '未在期限內完成購票，購票資格已轉給候補者，押金已退回。',
        });
      }
    }
    for (const k of res.promoted) {
      const userId = run.registrantUserIds?.[k];
      if (userId) {
        this.deps.notifications?.push({
          userId,
          type: 'LOTTERY_WAITLIST_PROMOTED',
          title: '候補遞補成功',
          body: '您已由候補遞補取得購票資格，請在期限內完成購票。',
        });
      }
    }
    return res;
  }
}
