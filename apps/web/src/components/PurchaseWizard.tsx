'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiFetch, notifyAuthChanged } from '@/lib/api';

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

const STEPS = ['購票須知', '選擇票區', '選擇座位', '確認付款', '完成'] as const;

type Feedback = { type: 'ok' | 'err'; text: string } | null;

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
  const qualified = queueView?.status === 'PURCHASE_AVAILABLE' || queueView?.status === 'RESERVED';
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

  async function run(label: string, action: () => Promise<Feedback>) {
    setBusy(label);
    setFeedback(null);
    try {
      const fb = await action();
      if (fb) setFeedback(fb);
    } catch (e) {
      await loadVenue();
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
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
        return { type: 'ok', text: '目前名額已滿，您已列入候補。' };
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
        return { type: 'err', text: '連線中斷太久，原排隊資格已釋出，請重新購票。' };
      }
      return { type: 'ok', text: '已重新連線，排隊資格保留不變。' };
    });

  const leaveQueue = () =>
    run('leave', async () => {
      await apiFetch(`/api/events/${eventId}/queue/leave`, { method: 'POST', body: JSON.stringify({}) });
      setSelectedSeats([]);
      setZoneId('');
      await refreshAfterChange();
      return { type: 'ok', text: '已放棄本次購票，名額已讓給下一位。' };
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
      return outcome === 'FAILED' ? { type: 'err', text: '付款未成功，請再試一次或取消訂單。' } : null;
    });

  const cancelOrder = () =>
    run('cancel', async () => {
      if (!activeOrder) return null;
      await apiFetch(`/api/orders/${activeOrder.id}/cancel`, { method: 'POST', body: JSON.stringify({}) });
      setZoneId('');
      await refreshAfterChange();
      return { type: 'ok', text: '訂單已取消，座位已釋出。' };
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

  const card = 'rounded-2xl border border-white/10 bg-[#12121c] p-6';
  const primaryBtn =
    'rounded-xl bg-blue-600 px-6 py-3 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40';
  const ghostBtn =
    'rounded-xl border border-white/20 px-4 py-2.5 text-sm text-zinc-200 hover:bg-white/10 disabled:opacity-40';

  return (
    <div className="space-y-5">
      {/* Stepper */}
      <ol className="grid grid-cols-5 gap-1 text-center text-[11px] sm:text-xs">
        {STEPS.map((label, i) => (
          <li key={label} className="space-y-1.5">
            <div
              className={`h-1.5 rounded-full ${
                i < step || step === STEPS.length - 1 ? 'bg-emerald-500' : i === step ? 'bg-blue-500' : 'bg-white/10'
              }`}
            />
            <div className={i === step ? 'font-semibold text-white' : i < step ? 'text-emerald-300' : 'text-zinc-500'}>
              {i + 1}. {label}
            </div>
          </li>
        ))}
      </ol>

      {feedback && (
        <div
          className={`rounded-xl border p-3.5 text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Step 1: notice / queue */}
      {step === 0 && (
        <div className={`${card} space-y-5`}>
          {inWaitingRoom ? (
            <div className="space-y-4 py-6 text-center">
              <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-sky-500/30 border-t-sky-400" />
              <div className="text-lg font-semibold text-white">排隊中</div>
              <p className="text-sm text-zinc-300">
                {connectionLost
                  ? '連線不穩定，正在為您保留排隊資格，請勿關閉頁面。'
                  : '輪到您時會自動進入選位，請保持此頁面開啟，不要重新整理。'}
              </p>
              {connectionLost && (
                <button disabled={Boolean(busy)} onClick={reconnect} className={ghostBtn}>
                  重新連線
                </button>
              )}
              <div>
                <button onClick={leaveQueue} disabled={Boolean(busy)} className="text-xs text-zinc-500 underline hover:text-rose-300">
                  放棄排隊
                </button>
              </div>
            </div>
          ) : queueView?.status === 'WAITLISTED' ? (
            <div className="space-y-3 py-6 text-center">
              <div className="text-lg font-semibold text-amber-200">目前名額已滿，您已列入候補</div>
              <p className="text-sm text-zinc-300">有人取消或逾時未付款時，系統會依序自動遞補，並發送站內通知給您。</p>
              <button onClick={leaveQueue} disabled={Boolean(busy)} className="text-xs text-zinc-500 underline hover:text-rose-300">
                取消候補
              </button>
            </div>
          ) : (
            <>
              <div>
                <h2 className="text-lg font-bold text-white">購票須知</h2>
                <p className="mt-1 text-sm text-zinc-400">{eventTitle}</p>
              </div>
              {queueView?.status === 'ABANDONED' && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
                  上次排隊連線中斷太久，資格已釋出，可以重新購票。
                </div>
              )}
              <ul className="list-disc space-y-1.5 pl-5 text-sm text-zinc-300">
                <li>每個身分（ME ID）每場活動只有一次購票機會，重複帳號不會增加機會。</li>
                <li>依送出順序公平分配；本頁不顯示排隊序號，也不會顯示假的等待進度。</li>
                <li>選好座位後會為您保留 {paymentTtlMin} 分鐘，期間關閉頁面也不會失去座位；逾時未付款會自動釋出。</li>
                <li>每個票區都有每人限購張數，選位時會提示。</li>
                <li>示範環境的付款為模擬流程，不會產生真實扣款。</li>
              </ul>
              <label className="flex items-center gap-2 text-sm text-zinc-200">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="h-4 w-4" />
                我已閱讀並同意以上購票須知
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <button disabled={!agreed || !salesOpen || Boolean(busy)} onClick={() => joinQueue(false)} className={primaryBtn}>
                  {busy === 'join' ? '正在為您安排購票資格…' : '開始購票'}
                </button>
                {!salesOpen && <span className="text-xs text-amber-300">尚未開賣</span>}
              </div>
            </>
          )}
        </div>
      )}

      {/* Step 2: choose zone */}
      {step === 1 && venue && (
        <div className={`${card} space-y-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-white">選擇票區</h2>
            <span className="text-xs text-zinc-500">{venue.venueName}</span>
          </div>
          <div className="space-y-2.5">
            {venue.zones.map((z) => {
              const soldOut = z.availableCount === 0;
              return (
                <button
                  key={z.ticketTypeId}
                  disabled={soldOut}
                  onClick={() => {
                    setZoneId(z.ticketTypeId);
                    setSelectedSeats([]);
                    setFeedback(null);
                  }}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-4 py-3.5 text-left transition hover:border-blue-400/60 hover:bg-blue-500/5 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <div>
                    <div className="text-sm font-semibold text-white">{z.zoneName}</div>
                    <div className="mt-0.5 text-xs text-zinc-400">每人限購 {z.maxPerUser} 張</div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-semibold text-violet-300">NT$ {Number(z.price).toLocaleString()}</div>
                    <div className={`text-xs ${soldOut ? 'text-rose-400' : 'text-emerald-300'}`}>
                      {soldOut ? '已售完' : `剩餘 ${z.availableCount}`}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
          <button onClick={leaveQueue} disabled={Boolean(busy)} className="text-xs text-zinc-500 underline hover:text-rose-300">
            放棄本次購票
          </button>
        </div>
      )}

      {/* Step 3: choose seats */}
      {step === 2 && zone && (
        <div className={`${card} space-y-5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold text-white">選擇座位 · {zone.zoneName}</h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                NT$ {Number(zone.price).toLocaleString()} · 每人限購 {zone.maxPerUser} 張
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={loadVenue} className="rounded-lg border border-white/15 px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/10">
                重新整理
              </button>
              <button
                onClick={() => {
                  setZoneId('');
                  setSelectedSeats([]);
                }}
                className="rounded-lg border border-white/15 px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/10"
              >
                ← 換票區
              </button>
            </div>
          </div>

          <div className="mx-auto max-w-xl rounded-b-3xl border-x border-b border-violet-400/40 bg-gradient-to-b from-violet-600/35 to-indigo-900/20 py-2.5 text-center text-xs font-bold tracking-[0.25em] text-violet-200">
            STAGE 舞台
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-400">
            <Legend cls="border-emerald-400 bg-emerald-500/30" label="可選" />
            <Legend cls="border-violet-300 bg-violet-600" label="已選" />
            <Legend cls="border-zinc-500 bg-zinc-600/40" label="不可選" />
          </div>

          <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
            {zoneSeats.map((seat) => {
              const picked = selectedSeats.includes(seat.seatId);
              const unavailable = seat.status !== 'AVAILABLE';
              const cls = unavailable
                ? 'border-zinc-600/50 bg-zinc-700/30 text-zinc-500 cursor-not-allowed'
                : picked
                  ? 'border-violet-300 bg-violet-600 text-white font-bold shadow-md shadow-violet-500/30'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/30';
              return (
                <button
                  key={seat.seatId}
                  type="button"
                  disabled={unavailable}
                  onClick={() => toggleSeat(seat)}
                  title={`${seat.zoneName} ${seat.seatId}`}
                  className={`rounded-lg border py-2.5 text-center font-mono text-[11px] transition ${cls}`}
                >
                  {seat.seatId}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-zinc-500">{venue?.disclaimer}</p>

          <div className="sticky bottom-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/15 bg-[#181826]/95 p-4 backdrop-blur">
            <div className="text-sm text-zinc-200">
              {seatHint ? (
                <span className="text-rose-300">{seatHint}</span>
              ) : selectedSeats.length === 0 ? (
                <span className="text-zinc-400">請點選座位</span>
              ) : (
                <>
                  座位 <strong className="font-mono text-white">{selectedSeats.join('、')}</strong> · 共{' '}
                  {selectedSeats.length} 張 · NT$ {(Number(zone.price) * selectedSeats.length).toLocaleString()}
                </>
              )}
            </div>
            <button disabled={selectedSeats.length === 0 || Boolean(busy)} onClick={reserveSeats} className={primaryBtn}>
              {busy === 'reserve' ? '正在保留座位…' : '下一步：確認訂單'}
            </button>
          </div>
        </div>
      )}

      {/* Step 4: confirm & pay */}
      {step === 3 && activeOrder && (
        <div className={`${card} space-y-5`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-white">確認訂單並付款</h2>
              <p className="mt-0.5 text-xs text-zinc-400">保留期間關閉頁面也不會失去座位。</p>
            </div>
            {activeOrder.status === 'PENDING' && (
              <div className="rounded-xl border border-amber-300/40 bg-amber-500/10 px-4 py-2 text-center">
                <div className="text-[11px] text-amber-200/80">付款剩餘時間</div>
                <div className="font-mono text-xl font-bold text-amber-200">{mmss}</div>
              </div>
            )}
          </div>

          <dl className="divide-y divide-white/10 rounded-xl border border-white/10 bg-black/30 text-sm">
            <Row label="活動" value={eventTitle} />
            <Row label="票區" value={activeOrder.zoneName ?? '一般票區'} />
            <Row label="座位" value={activeOrder.seatIds?.join('、') || `${activeOrder.quantity} 席`} mono />
            <Row label="張數" value={`${activeOrder.quantity} 張`} />
            <Row label="應付金額" value={`NT$ ${(activeOrder.totalAmountCents / 100).toLocaleString()}`} strong />
            <Row label="付款方式" value="模擬付款（示範環境，不會扣款）" />
          </dl>

          {activeOrder.status === 'FAILED' && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
              付款未成功。座位仍為您保留到期限結束，您可以取消訂單讓給其他人。
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            {activeOrder.status === 'PENDING' && (
              <button disabled={Boolean(busy)} onClick={() => pay('SUCCESS')} className={primaryBtn}>
                {busy === 'pay' ? '付款處理中…' : `確認付款 NT$ ${(activeOrder.totalAmountCents / 100).toLocaleString()}`}
              </button>
            )}
            <button disabled={Boolean(busy)} onClick={cancelOrder} className={ghostBtn}>
              取消訂單
            </button>
          </div>
        </div>
      )}

      {/* Step 5: done */}
      {step === 4 && (
        <div className={`${card} space-y-4 text-center`}>
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/20 text-2xl text-emerald-300">
            ✓
          </div>
          <h2 className="text-lg font-bold text-white">購票完成</h2>
          <p className="text-sm text-zinc-300">
            {eventTitle}
            <br />
            {[...issuedTickets]
              .sort((a, b) => (a.seatId ?? '').localeCompare(b.seatId ?? ''))
              .map((t) => [t.zoneName, t.seatId].filter(Boolean).join(' '))
              .filter(Boolean)
              .join('、') || `${issuedTickets.length} 張票`}
          </p>
          <p className="text-xs text-zinc-500">入場 QR Code 在「我的票券」，入場前再打開即可。</p>
          <div className="flex justify-center gap-3">
            <Link href="/my/tickets" className="rounded-xl bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-500">
              查看我的票券
            </Link>
            <Link href={`/events/${eventId}`} className={ghostBtn}>
              回活動頁
            </Link>
          </div>
        </div>
      )}

      {/* Demo tools drawer (demo mode + ?demo=1 only) */}
      {demoTools && (
        <>
          <button
            onClick={() => setDrawerOpen((o) => !o)}
            className="fixed bottom-5 right-5 z-40 rounded-full border border-violet-400/50 bg-violet-700 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-violet-900/40 hover:bg-violet-600"
          >
            {drawerOpen ? '關閉 Demo 工具' : 'Demo 工具'}
          </button>
          {drawerOpen && (
            <aside className="fixed bottom-20 right-5 z-40 max-h-[75vh] w-[min(380px,calc(100vw-2.5rem))] space-y-4 overflow-y-auto rounded-2xl border border-violet-500/40 bg-[#0f0f1a] p-4 text-xs text-zinc-300 shadow-2xl">
              <div>
                <div className="text-sm font-bold text-violet-200">Demo 工具（評審／展示用）</div>
                <p className="mt-0.5 text-[11px] text-zinc-500">快轉計時、模擬人潮與例外情況。一般購票者看不到這個面板。</p>
              </div>

              <section className="space-y-2">
                <div className="font-semibold text-zinc-200">排隊等候室與斷線</div>
                {queueView && (
                  <div className="rounded-lg bg-black/40 p-2 font-mono text-[11px] text-zinc-400">
                    狀態 {queueView.status} · 連線 {heartbeatPaused ? 'PAUSED' : queueView.connectionHealth}
                    {queueView.connectionHealth === 'GRACE_PERIOD_RECOVERABLE' && ` · 寬限剩 ${queueView.remainingGraceSec}s`}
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
                <div className="font-semibold text-zinc-200">人潮、付款與逾時</div>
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
                  <Link
                    href="/my/profile"
                    className="rounded-lg border border-white/15 bg-black/35 px-2.5 py-2 text-center text-zinc-200 hover:border-violet-400/50"
                  >
                    切換示範帳號 →
                  </Link>
                </div>
              </section>

              {venue && venue.releaseLogs.length > 0 && (
                <section className="space-y-2">
                  <div className="font-semibold text-zinc-200">名額／座位釋出紀錄</div>
                  {venue.releaseLogs.map((log) => (
                    <div key={log.id} className="rounded-lg border border-white/5 bg-black/30 p-2 text-[11px]">
                      <div className="flex justify-between gap-2 text-zinc-200">
                        <span>{REASON_LABELS[log.reason] ?? log.reason}</span>
                        <span className="font-mono text-zinc-500">{new Date(log.releasedAtIso).toLocaleTimeString('zh-TW')}</span>
                      </div>
                      <div className="text-zinc-400">
                        {log.seatIds.length > 0 ? `座位 ${log.seatIds.join('、')} · ` : ''}
                        {log.zoneName ? `${log.zoneName} · ` : ''}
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

function Legend({ cls, label }: { cls: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`h-3 w-3 rounded border ${cls}`} />
      {label}
    </span>
  );
}

function Row({ label, value, mono, strong }: { label: string; value: string; mono?: boolean; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-4 px-4 py-2.5">
      <dt className="text-zinc-400">{label}</dt>
      <dd className={`text-right ${mono ? 'font-mono' : ''} ${strong ? 'text-base font-bold text-white' : 'text-zinc-100'}`}>
        {value}
      </dd>
    </div>
  );
}

function DemoButton(props: { disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      disabled={props.disabled}
      onClick={props.onClick}
      className="rounded-lg border border-white/15 bg-black/35 px-2.5 py-2 text-left text-zinc-200 hover:border-violet-400/50 disabled:opacity-40"
    >
      {props.children}
    </button>
  );
}
