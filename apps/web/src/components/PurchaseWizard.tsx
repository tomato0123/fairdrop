'use client';

import type { DepositRecord, DepositSettings, MyDepositsResponse } from '@fairdrop/shared';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Ball, ErrorNotice, Notice, Stamp } from '@/components/ui';
import { apiFetch, notifyAuthChanged } from '@/lib/api';
import { hasDeposit, mec } from '@/lib/deposits';
import { formatEventDate } from '@/lib/ticket-summary';

interface VenueZone {
  ticketTypeId: string;
  zoneCode: string;
  zoneName: string;
  price: string;
  maxPerUser: number;
  totalSeats: number;
  availableCount: number;
  reservedCount: number;
  soldCount: number;
}

interface VenueSeatItem {
  seatId: string;
  ticketTypeId: string;
  zoneCode: string;
  zoneName: string;
  price: string;
  rowLabel: string;
  colNumber: number;
  status: 'AVAILABLE' | 'RESERVED' | 'SOLD';
  isMine: boolean;
  reservedUntilMs?: number;
}

interface ReleaseLogItem {
  id: string;
  seatIds: string[];
  zoneName?: string;
  poolType: string;
  reason: string;
  releasedAtIso: string;
  promotedParticipantRef?: string;
}

interface VenueSnapshot {
  eventId: string;
  venueName: string;
  disclaimer: string;
  zones: VenueZone[];
  seats: VenueSeatItem[];
  releaseLogs: ReleaseLogItem[];
}

export interface QueuePublicView {
  status: string;
  quantity: number;
  expiresAtMs: number;
  connectionHealth: 'IDLE' | 'CONNECTED' | 'GRACE_PERIOD_RECOVERABLE' | 'ABANDONED';
  remainingGraceSec: number;
  heartbeatTimeoutSec: number;
  gracePeriodSec: number;
}

export interface PendingOrderItem {
  id: string;
  eventId: string;
  ticketTypeId: string;
  zoneName?: string;
  seatIds?: string[];
  quantity: number;
  totalAmountCents: number;
  status: string;
  expiresAtMs: number;
}

export interface IssuedTicketSummary {
  id: string;
  zoneName?: string;
  seatId?: string;
}

const REASON_LABELS: Record<string, string> = {
  USER_LEFT_QUEUE: '買家主動離開排隊',
  QUEUE_HEARTBEAT_ABANDONED: '排隊失聯超過寬限期',
  USER_CANCELLED_ORDER: '買家主動取消訂單',
  PAYMENT_TIMEOUT: '付款期限屆滿未付',
  QUALIFICATION_EXPIRED: '購票資格逾期未使用',
};

const STEPS = ['購票須知', '選票區', '選座位', '確認付款', '完成'] as const;
const STEP_IDS = ['notice', 'zone', 'seats', 'confirm', 'done'] as const;

type Feedback = { type: 'ok'; text: string } | { type: 'err'; error: unknown } | null;

/**
 * Step-by-step purchase flow, one screen per step like common ticketing sites.
 * No CAPTCHA step: one-person-one-chance is enforced by ME ID identity + backend queue, not by puzzles.
 */
export function PurchaseWizard(props: {
  eventId: string;
  eventTitle: string;
  salesOpen: boolean;
  paymentTtlMin: number;
  queueView: QueuePublicView | null;
  activeOrder: PendingOrderItem | null;
  issuedTickets: IssuedTicketSummary[];
  demoTools?: boolean;
  depositSettings?: DepositSettings | null;
  wallet?: MyDepositsResponse | null;
  /** Set when the user won (or was promoted in) the lottery: qualifies without a queue slot. */
  lotteryWin?: { deadlineIso?: string } | null;
  onStateChanged: () => Promise<void>;
}) {
  const {
    eventId,
    eventTitle,
    salesOpen,
    paymentTtlMin,
    queueView,
    activeOrder,
    issuedTickets,
    demoTools = false,
    depositSettings = null,
    wallet = null,
    lotteryWin = null,
    onStateChanged,
  } = props;

  const [venue, setVenue] = useState<VenueSnapshot | null>(null);
  const [zoneId, setZoneId] = useState<string>('');
  const [selectedSeats, setSelectedSeats] = useState<string[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [heartbeatPaused, setHeartbeatPaused] = useState(false);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [busy, setBusy] = useState<string>('');
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [seatHint, setSeatHint] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);

  async function loadVenue() {
    try {
      setVenue(await apiFetch<VenueSnapshot>(`/api/events/${eventId}/venue`));
    } catch {
      // keep previous snapshot
    }
  }

  useEffect(() => {
    loadVenue();
  }, [eventId, queueView?.status, activeOrder?.status, activeOrder?.id, issuedTickets.length]);

  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Keep-alive only while waiting in the queue; held seats are never released by a disconnect.
  useEffect(() => {
    if (queueView?.status !== 'WAITING' || heartbeatPaused) return;
    const hb = setInterval(() => {
      apiFetch(`/api/events/${eventId}/queue/heartbeat`, { method: 'POST', body: JSON.stringify({}) })
        .then(() => onStateChanged())
        .catch(() => {});
    }, 6000);
    return () => clearInterval(hb);
  }, [eventId, queueView?.status, heartbeatPaused]);

  const hasPendingOrder =
    Boolean(activeOrder) && (activeOrder?.status === 'PENDING' || activeOrder?.status === 'FAILED');
  const hasTicket = issuedTickets.length > 0;
  const queueQualified = queueView?.status === 'PURCHASE_AVAILABLE' || queueView?.status === 'RESERVED';
  // A lottery winner buys with the lottery qualification (the API checks it on POST /api/orders).
  const qualified = queueQualified || Boolean(lotteryWin);
  const hasActiveQueue =
    Boolean(queueView) && !['CANCELLED', 'EXPIRED', 'ABANDONED'].includes(queueView!.status);

  const zone = venue?.zones.find((z) => z.ticketTypeId === zoneId);
  const zoneSeats = venue?.seats.filter((s) => s.ticketTypeId === zoneId) ?? [];

  // Which screen to show is derived from server state, so a refresh lands on the right step.
  let step: number;
  if (hasTicket) step = 4;
  else if (hasPendingOrder) step = 3;
  else if (qualified) step = zone ? 2 : 1;
  else step = 0;

  const depositOn = hasDeposit(depositSettings);
  const myLockedDeposit: DepositRecord | undefined = wallet?.deposits.find(
    (d) => d.eventId === eventId && d.status === 'LOCKED'
  );

  async function run(label: string, action: () => Promise<Feedback>) {
    setBusy(label);
    setFeedback(null);
    try {
      const fb = await action();
      if (fb) setFeedback(fb);
    } catch (e) {
      await loadVenue();
      setFeedback({ type: 'err', error: e });
    } finally {
      setBusy('');
    }
  }

  async function refreshAfterChange() {
    notifyAuthChanged();
    await onStateChanged();
    await loadVenue();
  }

  const joinQueue = (stageInWaitingRoom: boolean) =>
    run('join', async () => {
      const res = await apiFetch<{ record?: { status?: string } }>(`/api/events/${eventId}/queue`, {
        method: 'POST',
        headers: { 'idempotency-key': `q-${eventId}-${Date.now()}` },
        body: JSON.stringify({ quantity: 1, stageInWaitingRoom }),
      });
      setHeartbeatPaused(false);
      await refreshAfterChange();
      if (res.record?.status === 'WAITLISTED') {
        return { type: 'ok', text: '目前名額已滿，你已列入候補。' };
      }
      return null;
    });

  const advanceFromWaiting = () =>
    run('advance', async () => {
      await apiFetch(`/api/events/${eventId}/queue/advance`, { method: 'POST', body: JSON.stringify({}) });
      await refreshAfterChange();
      return null;
    });

  const reconnect = () =>
    run('reconnect', async () => {
      const res = await apiFetch<{ recoveredFromGrace: boolean; connectionHealth: string }>(
        `/api/events/${eventId}/queue/heartbeat`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setHeartbeatPaused(false);
      await refreshAfterChange();
      if (res.connectionHealth === 'ABANDONED') {
        return { type: 'err', error: new Error('連線中斷太久，原排隊資格已釋出，請重新購票。') };
      }
      return { type: 'ok', text: '已重新連線，排隊資格保留不變。' };
    });

  const leaveQueue = () =>
    run('leave', async () => {
      await apiFetch(`/api/events/${eventId}/queue/leave`, { method: 'POST', body: JSON.stringify({}) });
      setSelectedSeats([]);
      setZoneId('');
      await refreshAfterChange();
      return { type: 'ok', text: '已放棄這次購票，名額讓給下一位。' };
    });

  const reserveSeats = () =>
    run('reserve', async () => {
      if (!zone || selectedSeats.length === 0) return null;
      await apiFetch<PendingOrderItem>('/api/orders', {
        method: 'POST',
        headers: { 'idempotency-key': `seat-ord-${eventId}-${selectedSeats.join('-')}-${Date.now()}` },
        body: JSON.stringify({
          eventId,
          ticketTypeId: zone.ticketTypeId,
          seatIds: selectedSeats,
          quantity: selectedSeats.length,
          unitPriceCents: Number(zone.price) * 100,
        }),
      });
      setSelectedSeats([]);
      await refreshAfterChange();
      return null;
    });

  const pay = (outcome: 'SUCCESS' | 'FAILED') =>
    run(outcome === 'SUCCESS' ? 'pay' : 'payfail', async () => {
      if (!activeOrder) return null;
      await apiFetch(`/api/orders/${activeOrder.id}/mock-payment`, {
        method: 'POST',
        body: JSON.stringify({ outcome }),
      });
      await refreshAfterChange();
      return outcome === 'FAILED'
        ? { type: 'err', error: new Error('付款沒有成功，請再試一次或取消訂單。') }
        : null;
    });

  const cancelOrder = () =>
    run('cancel', async () => {
      if (!activeOrder) return null;
      await apiFetch(`/api/orders/${activeOrder.id}/cancel`, { method: 'POST', body: JSON.stringify({}) });
      setZoneId('');
      await refreshAfterChange();
      return {
        type: 'ok',
        text: depositOn ? '訂單已取消，座位已釋出，押金退回你的模擬餘額。' : '訂單已取消，座位已釋出。',
      };
    });

  const runDemoScenario = (
    scenario: 'SEED_CROWD' | 'ENTER_DISCONNECT_GRACE' | 'EXCEED_DISCONNECT_GRACE' | 'EXPIRE_MY_PENDING_ORDER'
  ) =>
    run('demo', async () => {
      if (scenario === 'ENTER_DISCONNECT_GRACE') setHeartbeatPaused(true);
      const res = await apiFetch<{ message: string }>(`/api/events/${eventId}/demo/simulate-exception`, {
        method: 'POST',
        body: JSON.stringify({ scenario }),
      });
      await refreshAfterChange();
      return { type: 'ok', text: res.message };
    });

  function toggleSeat(seat: VenueSeatItem) {
    if (seat.status !== 'AVAILABLE' || !zone) return;
    setSeatHint('');
    if (selectedSeats.includes(seat.seatId)) {
      setSelectedSeats(selectedSeats.filter((s) => s !== seat.seatId));
    } else if (selectedSeats.length >= zone.maxPerUser) {
      setSeatHint(`每人限購 ${zone.maxPerUser} 張，請先取消一個已選座位`);
    } else {
      setSelectedSeats([...selectedSeats, seat.seatId].sort());
    }
  }

  const remainingSec =
    activeOrder?.status === 'PENDING' ? Math.max(0, Math.ceil((activeOrder.expiresAtMs - nowTick) / 1000)) : 0;
  const mmss = `${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, '0')}`;
  const inWaitingRoom = queueView?.status === 'WAITING';
  const connectionLost =
    inWaitingRoom && (queueView?.connectionHealth === 'GRACE_PERIOD_RECOVERABLE' || heartbeatPaused);

  // Group seats by row so the map reads like a venue, not a grid of chips.
  const rows = new Map<string, VenueSeatItem[]>();
  for (const s of zoneSeats) {
    const key = s.rowLabel || '';
    rows.set(key, [...(rows.get(key) ?? []), s]);
  }

  const depositLine =
    depositOn && depositSettings ? (
      <div className="rounded-lg border border-ball/50 bg-ball-soft p-3 text-[0.925rem]" data-testid="order-deposit-notice">
        {myLockedDeposit ? (
          <>
            押金 <strong>{mec(myLockedDeposit.amountMec)}</strong> 已鎖定（Demo 模擬），入場核銷後退回。
          </>
        ) : (
          <>
            下單時會鎖定 <strong>{mec(depositSettings.depositAmountMec)}</strong> 押金（Demo 模擬），入場核銷後退回；沒到場會沒收。
          </>
        )}
        {wallet && (
          <span className="mt-0.5 block text-ink-soft">
            目前模擬餘額{' '}
            <span className="num text-[1.05rem] font-semibold text-ink" data-testid="demo-balance">
              {mec(wallet.demoBalanceMec)}
            </span>
          </span>
        )}
      </div>
    ) : null;

  return (
    <div className="space-y-6">
      {/* Stepper: numbered draw balls */}
      <ol className="grid grid-cols-5 gap-1" aria-label="購票步驟">
        {STEPS.map((label, i) => {
          const done = i < step || step === STEPS.length - 1;
          const current = i === step;
          return (
            <li
              key={label}
              className="relative flex flex-col items-center gap-1.5 text-center"
              aria-current={current ? 'step' : undefined}
              data-testid={`buy-progress-${STEP_IDS[i]}`}
            >
              {i < STEPS.length - 1 && (
                <span
                  className={`absolute left-[calc(50%+1.2rem)] right-[calc(-50%+1.2rem)] top-[0.85rem] border-t-2 ${
                    i < step ? 'border-ink' : 'border-dashed border-rule'
                  }`}
                  aria-hidden
                />
              )}
              <Ball n={done && !current ? '✓' : i + 1} c={current ? 'yellow' : done ? 'ink' : 'mute'} size="sm" className="relative" />
              <span className={`text-[0.8rem] leading-tight sm:text-[0.875rem] ${current ? 'font-bold text-ink' : 'text-ink-soft'}`}>
                {label}
              </span>
            </li>
          );
        })}
      </ol>

      {lotteryWin && !queueQualified && step < 3 && (
        <Notice tone="ok" title="你中籤了" testId="buy-lottery-win">
          直接選座位並付款即可，不用排隊。
          {lotteryWin.deadlineIso && <> 請在 {formatEventDate(lotteryWin.deadlineIso)} 前完成，逾時資格會讓給候補。</>}
        </Notice>
      )}

      {feedback?.type === 'ok' && <Notice tone="ok">{feedback.text}</Notice>}
      {feedback?.type === 'err' && (
        <ErrorNotice
          error={feedback.error}
          fallbackNext={{ label: '回活動頁', href: `/events/${eventId}` }}
        />
      )}

      {/* Step 1: notice / queue */}
      {step === 0 && (
        <section className="sheet space-y-5 p-5 sm:p-7" data-testid="buy-step-notice">
          {inWaitingRoom ? (
            <div className="space-y-4 py-6 text-center" data-testid="buy-waiting-room">
              <div className="flex justify-center gap-2" aria-hidden>
                <Ball n="" c="blue" size="sm" className="animate-bounce [animation-delay:-0.3s]" />
                <Ball n="" size="sm" className="animate-bounce [animation-delay:-0.15s]" />
                <Ball n="" c="red" size="sm" className="animate-bounce" />
              </div>
              <h2 className="t-title text-2xl">排隊中</h2>
              <p className="text-ink-soft">
                {connectionLost
                  ? '連線不穩定，正在幫你保留排隊資格，請不要關閉頁面。'
                  : '輪到你時會自動進入選位。請保持這個頁面開啟，不用重新整理。'}
              </p>
              {connectionLost && (
                <button disabled={Boolean(busy)} onClick={reconnect} className="btn btn-primary">
                  重新連線
                </button>
              )}
              <div>
                <button onClick={leaveQueue} disabled={Boolean(busy)} className="link-quiet">
                  放棄排隊
                </button>
              </div>
            </div>
          ) : queueView?.status === 'WAITLISTED' ? (
            <div className="space-y-3 py-6 text-center">
              <h2 className="t-title text-2xl">名額已滿，你在候補名單上</h2>
              <p className="text-ink-soft">有人取消或逾時沒付款時，系統會依序遞補，並傳站內通知給你。</p>
              <button onClick={leaveQueue} disabled={Boolean(busy)} className="link-quiet">
                取消候補
              </button>
            </div>
          ) : (
            <>
              <div>
                <h2 className="t-title text-2xl">購票須知</h2>
                <p className="mt-1 text-ink-soft">{eventTitle}</p>
              </div>
              {queueView?.status === 'ABANDONED' && (
                <Notice tone="warn">上次排隊連線中斷太久，資格已釋出。可以重新開始購票。</Notice>
              )}
              <ul className="prose-w space-y-2 text-ink">
                {[
                  '每個人（ME ID）在每場活動只有一次購票機會，多開帳號不會增加機會。',
                  '依送出順序公平分配。頁面不顯示排隊序號，也不會有假的進度條。',
                  `選好座位後保留 ${paymentTtlMin} 分鐘給你付款，期間關閉頁面也不會失去座位；逾時沒付款會自動釋出。`,
                  '每個票區都有每人限購張數，選位時會提醒。',
                  ...(depositOn && depositSettings
                    ? [`下單時會鎖定 ${mec(depositSettings.depositAmountMec)} 押金（Demo 模擬），入場後退回，沒到場會沒收。`]
                    : []),
                  '示範環境的付款是模擬的，不會扣款。',
                ].map((t) => (
                  <li key={t} className="flex gap-3">
                    <span className="mt-[0.6rem] h-1.5 w-1.5 flex-none rounded-full bg-ink" aria-hidden />
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-rule p-3 font-semibold">
                <input
                  type="checkbox"
                  className="check"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  data-testid="buy-agree"
                />
                我已閱讀並同意購票須知
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  disabled={!agreed || !salesOpen || Boolean(busy)}
                  onClick={() => joinQueue(false)}
                  className="btn btn-primary btn-lg"
                  data-testid="buy-start"
                >
                  {busy === 'join' ? '正在安排購票資格…' : '開始購票'}
                </button>
                {!salesOpen && <span className="tag" data-tone="warn">尚未開賣</span>}
              </div>
            </>
          )}
        </section>
      )}

      {/* Step 2: choose zone */}
      {step === 1 && venue && (
        <section className="sheet space-y-4 p-5 sm:p-7" data-testid="buy-step-zone">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="t-title text-2xl">選票區</h2>
            <span className="text-[0.875rem] text-ink-soft">{venue.venueName}</span>
          </div>
          <div className="space-y-3">
            {venue.zones.map((z) => {
              const soldOut = z.availableCount === 0;
              return (
                <button
                  key={z.ticketTypeId}
                  disabled={soldOut}
                  data-testid="zone-option"
                  data-zone-code={z.zoneCode}
                  onClick={() => {
                    setZoneId(z.ticketTypeId);
                    setSelectedSeats([]);
                    setFeedback(null);
                  }}
                  className="grid w-full grid-cols-[1fr_auto] items-center gap-3 rounded-xl border-[1.5px] border-rule bg-stub px-4 py-3.5 text-left transition hover:border-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <div>
                    <div className="font-semibold">{z.zoneName}</div>
                    <div className="text-[0.875rem] text-ink-soft">每人限購 {z.maxPerUser} 張</div>
                  </div>
                  <div className="text-right">
                    <div className="num text-[1.35rem] font-bold">NT$ {Number(z.price).toLocaleString()}</div>
                    <div className={`text-[0.875rem] ${soldOut ? 'font-semibold text-stamp' : 'text-refund'}`}>
                      {soldOut ? '已售完' : `剩 ${z.availableCount} 席`}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
          {queueQualified && (
            <button onClick={leaveQueue} disabled={Boolean(busy)} className="link-quiet" data-testid="buy-leave">
              放棄這次購票
            </button>
          )}
        </section>
      )}

      {/* Step 3: choose seats */}
      {step === 2 && zone && (
        <section className="sheet space-y-5 p-5 sm:p-7" data-testid="buy-step-seats">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="t-title text-2xl">選座位</h2>
              <p className="mt-0.5 text-ink-soft">
                {zone.zoneName}，<span className="num text-[1.05rem]">NT$ {Number(zone.price).toLocaleString()}</span>，每人限購 {zone.maxPerUser} 張
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={loadVenue} className="btn btn-ghost btn-sm">
                更新座位
              </button>
              <button
                onClick={() => {
                  setZoneId('');
                  setSelectedSeats([]);
                }}
                className="btn btn-ghost btn-sm"
                data-testid="seats-change-zone"
              >
                換票區
              </button>
            </div>
          </div>

          <div className="mx-auto max-w-lg rounded-b-[2rem] bg-ink py-2.5 text-center text-[0.875rem] tracking-[0.4em] text-white">
            舞台
          </div>

          <div className="flex flex-wrap items-center justify-center gap-5 text-[0.875rem] text-ink-soft">
            <Legend state="free" label="可選" />
            <Legend state="picked" label="已選" />
            <Legend state="taken" label="不可選" />
          </div>

          <div className="space-y-2">
            {[...rows.entries()].map(([row, seats]) => (
              <div key={row} className="flex items-center gap-2">
                {row && <span className="num w-6 flex-none text-center text-[0.95rem] text-ink-soft">{row}</span>}
                <div className="grid flex-1 grid-cols-5 gap-1.5 sm:grid-cols-10">
                  {seats.map((seat) => {
                    const picked = selectedSeats.includes(seat.seatId);
                    const unavailable = seat.status !== 'AVAILABLE';
                    return (
                      <button
                        key={seat.seatId}
                        type="button"
                        disabled={unavailable}
                        aria-pressed={picked}
                        onClick={() => toggleSeat(seat)}
                        aria-label={`${seat.zoneName} ${seat.seatId}${unavailable ? '（不可選）' : ''}`}
                        className="seat"
                        data-testid={`seat-${seat.seatId}`}
                        data-seat-status={seat.status}
                      >
                        {seat.seatId}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          <p className="text-[0.8rem] text-ink-soft">{venue?.disclaimer}</p>

          <div className="sticky bottom-3 z-10 space-y-3 rounded-xl border border-rule bg-stub/95 p-4 shadow-[0_12px_30px_-18px_rgb(26_34_56/0.5)] backdrop-blur">
            {depositLine}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 text-ink" aria-live="polite">
                {seatHint ? (
                  <span className="font-semibold text-stamp">{seatHint}</span>
                ) : selectedSeats.length === 0 ? (
                  <span className="text-ink-soft">點選座位，最多 {zone.maxPerUser} 個</span>
                ) : (
                  <>
                    <span className="num text-[1.15rem] font-bold">{selectedSeats.join('、')}</span>
                    <span className="ml-2 text-ink-soft">
                      共 {selectedSeats.length} 張，
                      <span className="num text-[1.1rem] text-ink">NT$ {(Number(zone.price) * selectedSeats.length).toLocaleString()}</span>
                    </span>
                  </>
                )}
              </div>
              <button
                disabled={selectedSeats.length === 0 || Boolean(busy)}
                onClick={reserveSeats}
                className="btn btn-primary btn-lg"
                data-testid="seats-confirm"
              >
                {busy === 'reserve' ? '正在保留座位…' : '保留座位，下一步'}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Step 4: confirm & pay — rendered as the ticket you are about to get */}
      {step === 3 && activeOrder && (
        <section className="space-y-5" data-testid="buy-step-confirm">
          <div className="stub overflow-hidden">
            <div className="flex flex-wrap items-start justify-between gap-4 p-5 sm:p-7">
              <div>
                <h2 className="t-title text-2xl">確認訂單並付款</h2>
                <p className="mt-1 text-ink-soft">座位已為你保留，關閉頁面也不會失去。</p>
              </div>
              {activeOrder.status === 'PENDING' && (
                <div className="rounded-xl bg-ball-soft px-4 py-2 text-center" role="timer" aria-label={`付款剩餘 ${mmss}`}>
                  <div className="text-[0.8rem] text-ball-ink">付款剩餘時間</div>
                  <div className="num text-[2rem] font-bold leading-none text-ink" data-testid="pay-countdown">
                    {mmss}
                  </div>
                </div>
              )}
            </div>
            <dl className="perf kv px-5 py-5 sm:px-7">
              <dt>活動</dt>
              <dd>{eventTitle}</dd>
              <dt>票區</dt>
              <dd>{activeOrder.zoneName ?? '一般票區'}</dd>
              <dt>座位</dt>
              <dd className="num text-[1.2rem] font-bold">{activeOrder.seatIds?.join('、') || `${activeOrder.quantity} 席`}</dd>
              <dt>張數</dt>
              <dd>{activeOrder.quantity} 張</dd>
              <dt>付款方式</dt>
              <dd>模擬付款（示範環境，不會扣款）</dd>
              <dt className="self-center">應付金額</dt>
              <dd className="num text-[1.8rem] font-bold leading-tight">NT$ {(activeOrder.totalAmountCents / 100).toLocaleString()}</dd>
            </dl>
          </div>

          {depositLine}

          {activeOrder.status === 'FAILED' && (
            <Notice tone="err" title="付款沒有成功">
              座位仍保留到期限結束。你可以再試一次，或取消訂單讓給其他人。
            </Notice>
          )}

          <div className="flex flex-wrap items-center gap-4">
            {activeOrder.status === 'PENDING' && (
              <button disabled={Boolean(busy)} onClick={() => pay('SUCCESS')} className="btn btn-primary btn-lg" data-testid="pay-confirm">
                {busy === 'pay' ? '付款處理中…' : `確認付款 NT$ ${(activeOrder.totalAmountCents / 100).toLocaleString()}`}
              </button>
            )}
            <button disabled={Boolean(busy)} onClick={cancelOrder} className="btn btn-ghost" data-testid="order-cancel">
              取消訂單
            </button>
          </div>
        </section>
      )}

      {/* Step 5: done */}
      {step === 4 && (
        <section className="stub overflow-hidden text-center" data-testid="buy-step-done">
          <div className="space-y-3 p-6 sm:p-8">
            <Stamp tone="green" large>
              購票完成
            </Stamp>
            <h2 className="t-title pt-2 text-2xl">{eventTitle}</h2>
            <p className="num text-[1.4rem] font-bold">
              {[...issuedTickets]
                .sort((a, b) => (a.seatId ?? '').localeCompare(b.seatId ?? ''))
                .map((t) => [t.zoneName, t.seatId].filter(Boolean).join(' '))
                .filter(Boolean)
                .join('、') || `${issuedTickets.length} 張票`}
            </p>
          </div>
          <div className="perf space-y-4 px-6 py-6">
            <p className="text-ink-soft">
              入場 QR Code 在「我的票券」，入場前再打開即可。
              {depositOn ? '入場核銷後押金會自動退回。' : ''}
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link href="/my/tickets" className="btn btn-primary btn-lg" data-testid="view-tickets">
                查看我的票券
              </Link>
              <Link href={`/events/${eventId}`} className="btn btn-ghost btn-lg">
                回活動頁
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* Demo tools drawer (demo mode + ?demo=1 only) */}
      {demoTools && (
        <>
          <button
            onClick={() => setDrawerOpen((o) => !o)}
            aria-expanded={drawerOpen}
            className="btn btn-primary fixed bottom-5 right-5 z-40 rounded-full shadow-lg"
            data-testid="demo-tools-toggle"
          >
            {drawerOpen ? '關閉 Demo 工具' : 'Demo 工具'}
          </button>
          {drawerOpen && (
            <aside className="sheet fixed bottom-20 right-5 z-40 max-h-[75vh] w-[min(380px,calc(100vw-2.5rem))] space-y-4 overflow-y-auto p-4 text-[0.875rem] shadow-2xl">
              <div>
                <div className="font-bold">Demo 工具（展示用）</div>
                <p className="mt-0.5 text-[0.8rem] text-ink-soft">快轉計時、模擬人潮與例外情況。一般購票者看不到這個面板。</p>
              </div>

              <section className="space-y-2">
                <div className="font-semibold">排隊等候室與斷線</div>
                {queueView && (
                  <div className="rounded-lg bg-paper p-2 text-[0.8rem] text-ink-soft">
                    狀態 {queueView.status}，連線 {heartbeatPaused ? 'PAUSED' : queueView.connectionHealth}
                    {queueView.connectionHealth === 'GRACE_PERIOD_RECOVERABLE' && `，寬限剩 ${queueView.remainingGraceSec}s`}
                    <br />
                    心跳逾時 {queueView.heartbeatTimeoutSec}s ＋ 寬限 {queueView.gracePeriodSec}s（僅排隊階段）
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <DemoButton disabled={Boolean(busy) || hasActiveQueue || hasTicket || hasPendingOrder} onClick={() => joinQueue(true)}>
                    進入等候室
                  </DemoButton>
                  <DemoButton disabled={Boolean(busy) || !inWaitingRoom} onClick={advanceFromWaiting}>
                    模擬輪到我
                  </DemoButton>
                  <DemoButton disabled={Boolean(busy) || !inWaitingRoom} onClick={() => runDemoScenario('ENTER_DISCONNECT_GRACE')}>
                    斷線（寬限期內）
                  </DemoButton>
                  <DemoButton disabled={Boolean(busy) || !inWaitingRoom} onClick={() => runDemoScenario('EXCEED_DISCONNECT_GRACE')}>
                    斷線超過寬限期
                  </DemoButton>
                  <DemoButton disabled={Boolean(busy) || !inWaitingRoom} onClick={reconnect}>
                    重新連線
                  </DemoButton>
                </div>
              </section>

              <section className="space-y-2">
                <div className="font-semibold">人潮、付款與逾時</div>
                <div className="grid grid-cols-2 gap-2">
                  <DemoButton disabled={Boolean(busy)} onClick={() => runDemoScenario('SEED_CROWD')}>
                    生成搶票人潮＋候補
                  </DemoButton>
                  <DemoButton disabled={Boolean(busy) || activeOrder?.status !== 'PENDING'} onClick={() => pay('FAILED')}>
                    模擬付款失敗
                  </DemoButton>
                  <DemoButton disabled={Boolean(busy) || activeOrder?.status !== 'PENDING'} onClick={() => runDemoScenario('EXPIRE_MY_PENDING_ORDER')}>
                    快轉付款逾時
                  </DemoButton>
                  <Link href="/my/profile" className="btn btn-ghost btn-sm">
                    切換示範帳號
                  </Link>
                </div>
              </section>

              {venue && venue.releaseLogs.length > 0 && (
                <section className="space-y-2">
                  <div className="font-semibold">名額與座位釋出紀錄</div>
                  {venue.releaseLogs.map((log) => (
                    <div key={log.id} className="rounded-lg bg-paper p-2 text-[0.8rem]">
                      <div className="flex justify-between gap-2">
                        <span className="font-semibold">{REASON_LABELS[log.reason] ?? log.reason}</span>
                        <span className="num text-ink-soft">{new Date(log.releasedAtIso).toLocaleTimeString('zh-TW')}</span>
                      </div>
                      <div className="text-ink-soft">
                        {log.seatIds.length > 0 ? `座位 ${log.seatIds.join('、')}，` : ''}
                        {log.zoneName ? `${log.zoneName}，` : ''}
                        {log.promotedParticipantRef ? '已自動遞補候補者' : '名額回到可售池'}
                      </div>
                    </div>
                  ))}
                </section>
              )}
            </aside>
          )}
        </>
      )}
    </div>
  );
}

function Legend({ state, label }: { state: 'free' | 'picked' | 'taken'; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`seat seat-legend inline-block h-4 w-5 ${state === 'picked' ? 'seat-picked' : state === 'taken' ? 'seat-taken' : ''}`} aria-hidden />
      {label}
    </span>
  );
}

function DemoButton(props: { disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button disabled={props.disabled} onClick={props.onClick} className="btn btn-ghost btn-sm justify-start text-left">
      {props.children}
    </button>
  );
}
