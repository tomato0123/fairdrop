import type {
  BondStatus,
  DepositSettings,
  DepositSettleReason,
  DepositSource,
  DepositStatus,
  EventDepositSummary,
  MyDepositsResponse,
} from '@fairdrop/shared';
import { apiFetch } from './api';

/**
 * Deposit endpoints are new (docs/SPEC_DEPOSIT_BOND.md §7). Any failure — including a 404 from an
 * API build that does not have them yet — returns null so pages can simply hide the section.
 */
export async function fetchDepositSummary(eventId: string): Promise<EventDepositSummary | null> {
  try {
    return await apiFetch<EventDepositSummary>(`/api/events/${eventId}/deposits/summary`);
  } catch {
    return null;
  }
}

export async function fetchMyDeposits(): Promise<MyDepositsResponse | null> {
  try {
    return await apiFetch<MyDepositsResponse>('/api/me/deposits');
  } catch {
    return null;
  }
}

/** Settings may arrive on the event itself (GET /api/events/:id) or inside the public summary. */
export function resolveDepositSettings(
  ev: Partial<DepositSettings> | null | undefined,
  summary: EventDepositSummary | null
): DepositSettings | null {
  if (ev && typeof ev.depositAmountMec === 'string') {
    return {
      depositAmountMec: ev.depositAmountMec,
      organizerBondMec: ev.organizerBondMec ?? '0',
      revealDeadline: ev.revealDeadline,
      noShowPolicy: ev.noShowPolicy ?? 'TO_ATTENDEES',
      resalePriceCap: ev.resalePriceCap ?? true,
      qrRotationSec: ev.qrRotationSec ?? 30,
    };
  }
  return summary?.settings ?? null;
}

export function hasDeposit(s: DepositSettings | null): boolean {
  return Boolean(s && Number(s.depositAmountMec) > 0);
}

export function hasBond(s: DepositSettings | null): boolean {
  return Boolean(s && Number(s.organizerBondMec) > 0);
}

export function mec(amount?: string | number | null): string {
  const n = Number(amount ?? 0);
  if (!Number.isFinite(n)) return `${amount} MEC`;
  return `${n.toLocaleString('zh-TW', { maximumFractionDigits: 4 })} MEC`;
}

export const DEPOSIT_STATUS: Record<DepositStatus, { text: string; tone: 'ink' | 'green' | 'red' }> = {
  LOCKED: { text: '鎖定中', tone: 'ink' },
  REFUNDED: { text: '已退回', tone: 'green' },
  FORFEITED: { text: '已沒收', tone: 'red' },
};

export const SETTLE_REASON: Record<DepositSettleReason, string> = {
  NOT_SELECTED: '沒有中籤，開獎時自動退回',
  ATTENDED: '已入場核銷，押金退回',
  NO_SHOW: '活動結束時仍未入場，押金沒收',
  QUALIFICATION_EXPIRED: '有資格但沒有在期限內付款，押金退回',
  ORDER_CANCELLED: '訂單取消或逾時，押金退回',
  TRANSFERRED: '票已轉讓給別人，押金退回',
  MISSING_REVEAL: '主辦方沒有準時開獎，押金退回並分到保證金',
};

export const DEPOSIT_SOURCE: Record<DepositSource, string> = {
  LOTTERY_REGISTRATION: '報名抽籤',
  ORDER: '購票',
  TRANSFER: '接受轉讓',
};

export const BOND_STATUS: Record<BondStatus, { text: string; tone: 'ink' | 'green' | 'red' }> = {
  LOCKED: { text: '保證金鎖定中', tone: 'ink' },
  RETURNED: { text: '保證金已退回', tone: 'green' },
  SLASHED: { text: '保證金已沒收', tone: 'red' },
};

export const NO_SHOW_POLICY_TEXT = {
  TO_ATTENDEES: '平分給有到場的人',
  TO_ORGANIZER: '歸主辦方',
} as const;

/** "2 天 3 小時" / "12 分 05 秒" style remaining time. */
export function formatRemaining(ms: number): string {
  if (ms <= 0) return '已到期';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d} 天 ${h} 小時`;
  if (h > 0) return `${h} 小時 ${m} 分`;
  return `${m} 分 ${String(sec).padStart(2, '0')} 秒`;
}
