import type { FairDropLotteryBundleV1_1, ParticipantEntry } from '@fairdrop/lottery';

/**
 * Purchase qualification of lottery participants after the draw (SPEC §0, §2).
 *
 * Winners may buy until their qualification deadline (draw time + LOTTERY_QUALIFICATION_WINDOW_MS,
 * capped at the event date). A winner who has neither a live order nor a ticket at the deadline loses
 * the qualification (deposit REFUNDED QUALIFICATION_EXPIRED) and the next waitlisted participant is
 * promoted with a fresh window. Waitlisted participants keep their deposit locked until promoted or
 * until the event's no-show settlement refunds it (NOT_SELECTED).
 */
export const LOTTERY_QUALIFICATION_WINDOW_MS = 24 * 3600_000;

export interface LotteryQualificationState {
  status: 'WINNER' | 'PROMOTED' | 'EXPIRED';
  deadlineMs: number;
}

/** Subset of the lottery run kept in memory by routes/lottery.ts that qualification logic needs. */
export interface LotteryRunQualificationView {
  participants: ParticipantEntry[];
  bundle?: FairDropLotteryBundleV1_1;
  cancelledAtIso?: string;
  executedAtIso?: string;
  /** participantKey (lower-case) -> qualification after the draw. */
  qualifications?: Record<string, LotteryQualificationState>;
}

export type LotteryStanding =
  | 'NOT_REGISTERED'
  | 'PENDING_DRAW'
  | 'CANCELLED'
  | 'WINNER'
  | 'PROMOTED'
  | 'WAITLISTED'
  | 'NOT_SELECTED'
  | 'EXPIRED';

const norm = (k: string) => k.toLowerCase();

export function isRegistered(run: LotteryRunQualificationView, participantKey: string): boolean {
  return run.participants.some((p) => norm(p.participantKey) === norm(participantKey));
}

/** Registered and the draw has neither happened nor been cancelled: the lottery deposit is still needed. */
export function isPendingDraw(run: LotteryRunQualificationView, participantKey: string): boolean {
  return !run.bundle && !run.cancelledAtIso && isRegistered(run, participantKey);
}

export function startQualifications(
  run: LotteryRunQualificationView,
  executedAtMs: number,
  eventDateMs: number
): void {
  if (!run.bundle || run.bundle.status !== 'COMPLETED') return;
  const deadlineMs = Math.min(executedAtMs + LOTTERY_QUALIFICATION_WINDOW_MS, eventDateMs);
  run.executedAtIso = new Date(executedAtMs).toISOString();
  run.qualifications = {};
  for (const w of run.bundle.winners) {
    run.qualifications[norm(w)] = { status: 'WINNER', deadlineMs };
  }
}

export function lotteryStanding(
  run: LotteryRunQualificationView | undefined,
  participantKey: string
): { standing: LotteryStanding; deadlineMs?: number } {
  if (!run || !isRegistered(run, participantKey)) return { standing: 'NOT_REGISTERED' };
  if (run.cancelledAtIso) return { standing: 'CANCELLED' };
  if (!run.bundle) return { standing: 'PENDING_DRAW' };
  if (run.bundle.status !== 'COMPLETED') return { standing: 'PENDING_DRAW' };
  const q = run.qualifications?.[norm(participantKey)];
  if (q) return { standing: q.status, deadlineMs: q.deadlineMs };
  if (run.bundle.waitlist.some((k) => norm(k) === norm(participantKey))) return { standing: 'WAITLISTED' };
  return { standing: 'NOT_SELECTED' };
}

/** A winner or promoted waitlist participant whose qualification window is still open. */
export function isLotteryQualified(
  run: LotteryRunQualificationView | undefined,
  participantKey: string,
  nowMs: number
): boolean {
  const { standing, deadlineMs } = lotteryStanding(run, participantKey);
  return (standing === 'WINNER' || standing === 'PROMOTED') && deadlineMs !== undefined && nowMs <= deadlineMs;
}

/**
 * Expires winners / promoted participants past their deadline without a purchase, and promotes the
 * next waitlisted participants (in waitlist order) into the freed places.
 */
export function sweepLotteryQualifications(
  run: LotteryRunQualificationView,
  nowMs: number,
  eventDateMs: number,
  holdsPurchase: (participantKey: string) => boolean
): { expired: string[]; promoted: string[] } {
  const expired: string[] = [];
  const promoted: string[] = [];
  if (!run.bundle || run.bundle.status !== 'COMPLETED' || !run.qualifications || run.cancelledAtIso) {
    return { expired, promoted };
  }
  for (const [k, q] of Object.entries(run.qualifications)) {
    if (q.status === 'EXPIRED' || nowMs <= q.deadlineMs || holdsPurchase(k)) continue;
    q.status = 'EXPIRED';
    expired.push(k);
  }
  if (nowMs >= eventDateMs) return { expired, promoted };
  for (let i = 0; i < expired.length; i++) {
    const next = run.bundle.waitlist.map(norm).find((k) => !run.qualifications![k]);
    if (!next) break;
    run.qualifications[next] = {
      status: 'PROMOTED',
      deadlineMs: Math.min(nowMs + LOTTERY_QUALIFICATION_WINDOW_MS, eventDateMs),
    };
    promoted.push(next);
  }
  return { expired, promoted };
}
