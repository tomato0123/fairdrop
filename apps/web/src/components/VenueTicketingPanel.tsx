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
  previousOrderId?: string;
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

const REASON_LABELS: Record<string, string> = {
  USER_LEFT_QUEUE: '買家主動離開排隊',
  QUEUE_HEARTBEAT_ABANDONED: '排隊失聯超過寬限期',
  USER_CANCELLED_ORDER: '買家主動取消訂單',
  PAYMENT_TIMEOUT: '付款期限屆滿未付',
  QUALIFICATION_EXPIRED: '購票資格逾期未使用',
};

type Feedback = { type: 'ok' | 'err'; text: string } | null;

export function VenueTicketingPanel(props: {
  eventId: string;
  fastPassOpen: boolean;
  loggedIn: boolean;
  queueView: QueuePublicView | null;
  activeOrder: PendingOrderItem | null;
  hasIssuedTicket: boolean;
  /** Show the separate Demo tools drawer (only in ME_ID_MODE=demo and when the page is opened with ?demo=1). */
  demoTools?: boolean;
  onStateChanged: (ticketIssuedId?: string, orderId?: string) => Promise<void>;
}) {
  const {
    eventId,
    fastPassOpen,
    loggedIn,
    queueView,
    activeOrder,
    hasIssuedTicket,
    demoTools = false,
    onStateChanged,
  } = props;

  const [venue, setVenue] = useState<VenueSnapshot | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string>('');
  const [selectedSeats, setSelectedSeats] = useState<string[]>([]);
  const [heartbeatPaused, setHeartbeatPaused] = useState(false);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  async function loadVenue() {
    try {
      const snap = await apiFetch<VenueSnapshot>(`/api/events/${eventId}/venue`);
      setVenue(snap);
      if (!selectedZoneId && snap.zones.length > 0) {
        setSelectedZoneId(snap.zones[0].ticketTypeId);
      }
    } catch {
      // ignore initial load error
    }
  }

  useEffect(() => {
    loadVenue();
  }, [eventId, queueView?.status, activeOrder?.status, activeOrder?.id]);

  // 1-second clock for the payment deadline countdown (never a fake queue ETA).
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Background keep-alive only while waiting in the queue. Once the user holds seats, a disconnect
  // never releases them (only cancel or payment timeout does), so no heartbeat is needed there.
  useEffect(() => {
    if (!loggedIn || queueView?.status !== 'WAITING' || heartbeatPaused) return;
    const hb = setInterval(() => {
      apiFetch(`/api/events/${eventId}/queue/heartbeat`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
        .then(() => onStateChanged())
        .catch(() => {});
    }, 6000);
    return () => clearInterval(hb);
  }, [eventId, loggedIn, queueView?.status, heartbeatPaused]);

  const currentZone = venue?.zones.find((z) => z.ticketTypeId === selectedZoneId) ?? venue?.zones[0];
  const zoneSeats = venue?.seats.filter((s) => s.ticketTypeId === currentZone?.ticketTypeId) ?? [];

  const hasPendingOrder =
    Boolean(activeOrder) && (activeOrder?.status === 'PENDING' || activeOrder?.status === 'FAILED');

  const canSelectSeats =
    loggedIn &&
    !hasIssuedTicket &&
    !hasPendingOrder &&
    (queueView?.status === 'PURCHASE_AVAILABLE' || queueView?.status === 'RESERVED');

  const hasActiveQueue =
    queueView &&
    queueView.status !== 'CANCELLED' &&
    queueView.status !== 'EXPIRED' &&
    queueView.status !== 'ABANDONED';

  /** Plain-language purchase state for buyers (no internal status codes, no queue position). */
  function buyerStatus(): { text: string; tone: 'idle' | 'wait' | 'go' | 'hold' | 'done' | 'warn' } {
    if (hasIssuedTicket) return { text: '已完成購票', tone: 'done' };
    if (hasPendingOrder) {
      return activeOrder?.status === 'FAILED'
        ? { text: '付款未成功', tone: 'warn' }
        : { text: '座位保留中・待付款', tone: 'hold' };
    }
    switch (queueView?.status) {
      case 'WAITING':
        return { text: '排隊中', tone: 'wait' };
      case 'PROCESSING':
        return { text: '正在安排購票資格', tone: 'wait' };
      case 'PURCHASE_AVAILABLE':
      case 'RESERVED':
        return { text: '輪到您了・請選位', tone: 'go' };
      case 'WAITLISTED':
        return { text: '候補中', tone: 'wait' };
      case 'ABANDONED':
        return { text: '排隊連線中斷，資格已釋出', tone: 'warn' };
      case 'EXPIRED':
        return { text: '購票資格已逾期', tone: 'warn' };
      default:
        return { text: fastPassOpen ? '開賣中' : '尚未開賣', tone: 'idle' };
    }
  }

  const status = buyerStatus();
  const toneCls: Record<string, string> = {
    idle: 'border-white/15 bg-white/5 text-zinc-200',
    wait: 'border-sky-500/30 bg-sky-500/15 text-sky-200',
    go: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
    hold: 'border-amber-400/40 bg-amber-500/15 text-amber-100',
    done: 'border-violet-400/40 bg-violet-500/15 text-violet-100',
    warn: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
  };

  function toggleSeat(seat: VenueSeatItem) {
    if (!canSelectSeats || seat.status !== 'AVAILABLE' || !currentZone) return;
    setFeedback(null);
    if (selectedSeats.includes(seat.seatId)) {
      setSelectedSeats(selectedSeats.filter((s) => s !== seat.seatId));
      return;
    }
    if (selectedSeats.length >= currentZone.maxPerUser) {
      setFeedback({
        type: 'err',
        text: `此票區每人最多 ${currentZone.maxPerUser} 個座位，可先點已選座位取消再換位。`,
      });
      return;
    }
    setSelectedSeats([...selectedSeats, seat.seatId]);
  }

  function handleZoneChange(zoneId: string) {
    setSelectedZoneId(zoneId);
    setSelectedSeats([]);
  }

  async function run(action: () => Promise<Feedback>) {
    setBusy(true);
    setFeedback(null);
    try {
      const fb = await action();
      if (fb) setFeedback(fb);
    } catch (e) {
      await loadVenue();
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function refreshAfterChange(ticketId?: string, orderId?: string) {
    notifyAuthChanged();
    await onStateChanged(ticketId, orderId);
    await loadVenue();
  }

  const joinQueue = (stageInWaitingRoom: boolean) =>
    run(async () => {
      const res = await apiFetch<{ record?: { status?: string } }>(`/api/events/${eventId}/queue`, {
        method: 'POST',
        headers: { 'idempotency-key': `q-${eventId}-${Date.now()}` },
        body: JSON.stringify({ quantity: 1, stageInWaitingRoom }),
      });
      setHeartbeatPaused(false);
      await refreshAfterChange();
      if (stageInWaitingRoom) return { type: 'ok', text: '已進入排隊等候室（Demo）。' };
      if (res.record?.status === 'WAITLISTED') {
        return { type: 'ok', text: '目前名額已滿，您已列入候補，有名額釋出時會自動遞補。' };
      }
      return { type: 'ok', text: '輪到您了！請在下方座位圖選擇座位。' };
    });

  const advanceFromWaiting = () =>
    run(async () => {
      const res = await apiFetch<{ status: string }>(`/api/events/${eventId}/queue/advance`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await refreshAfterChange();
      return {
        type: 'ok',
        text:
          res.status === 'PURCHASE_AVAILABLE'
            ? '輪到您了！請在下方座位圖選擇座位。'
            : '目前名額已滿，您已列入候補。',
      };
    });

  const reconnect = () =>
    run(async () => {
      const res = await apiFetch<{ recoveredFromGrace: boolean; connectionHealth: string }>(
        `/api/events/${eventId}/queue/heartbeat`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setHeartbeatPaused(false);
      await refreshAfterChange();
      if (res.connectionHealth === 'ABANDONED') {
        return { type: 'err', text: '連線中斷太久，原排隊資格已釋出，請重新購票。' };
      }
      return {
        type: 'ok',
        text: res.recoveredFromGrace ? '已重新連線，排隊資格保留不變。' : '連線正常。',
      };
    });

  const leaveQueue = () =>
    run(async () => {
      await apiFetch(`/api/events/${eventId}/queue/leave`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setSelectedSeats([]);
      await refreshAfterChange();
      return { type: 'ok', text: '已放棄本次購票資格，名額已讓給下一位。' };
    });

  const lockSeatsAndCreateOrder = () =>
    run(async () => {
      if (!currentZone || selectedSeats.length === 0) return null;
      const ord = await apiFetch<PendingOrderItem>('/api/orders', {
        method: 'POST',
        headers: { 'idempotency-key': `seat-ord-${eventId}-${selectedSeats.join('-')}-${Date.now()}` },
        body: JSON.stringify({
          eventId,
          ticketTypeId: currentZone.ticketTypeId,
          seatIds: selectedSeats,
          quantity: selectedSeats.length,
          unitPriceCents: Number(currentZone.price) * 100,
        }),
      });
      setSelectedSeats([]);
      await refreshAfterChange(undefined, ord.id);
      return { type: 'ok', text: `座位 ${ord.seatIds?.join('、')} 已為您保留，請在期限內完成付款。` };
    });

  const settleOrder = (outcome: 'SUCCESS' | 'FAILED') =>
    run(async () => {
      if (!activeOrder) return null;
      const res = await apiFetch<{ tickets: Array<{ id: string }> }>(
        `/api/orders/${activeOrder.id}/mock-payment`,
        { method: 'POST', body: JSON.stringify({ outcome }) }
      );
      await refreshAfterChange(res.tickets[0]?.id, activeOrder.id);
      return outcome === 'SUCCESS'
        ? { type: 'ok', text: '付款完成！電子票券已核發，可在「我的票券」查看 QR Code。' }
        : { type: 'err', text: '付款未成功（Demo 模擬）。可取消訂單釋出座位。' };
    });

  const cancelActiveOrder = () =>
    run(async () => {
      if (!activeOrder) return null;
      await apiFetch(`/api/orders/${activeOrder.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await refreshAfterChange();
      return { type: 'ok', text: '訂單已取消，座位已釋出給其他人。' };
    });

  const runDemoScenario = (
    scenario:
      | 'SEED_CROWD'
      | 'ENTER_DISCONNECT_GRACE'
      | 'EXCEED_DISCONNECT_GRACE'
      | 'EXPIRE_MY_PENDING_ORDER'
  ) =>
    run(async () => {
      if (scenario === 'ENTER_DISCONNECT_GRACE') setHeartbeatPaused(true);
      const res = await apiFetch<{ message: string }>(`/api/events/${eventId}/demo/simulate-exception`, {
        method: 'POST',
        body: JSON.stringify({ scenario }),
      });
      await refreshAfterChange();
      return { type: 'ok', text: res.message };
    });

  const orderRemainingSec =
    activeOrder && activeOrder.status === 'PENDING'
      ? Math.max(0, Math.ceil((activeOrder.expiresAtMs - nowTick) / 1000))
      : 0;
  const mmss = `${Math.floor(orderRemainingSec / 60)}:${String(orderRemainingSec % 60).padStart(2, '0')}`;

  const inWaitingRoom = queueView?.status === 'WAITING';
  const connectionLost =
    inWaitingRoom && (queueView?.connectionHealth === 'GRACE_PERIOD_RECOVERABLE' || heartbeatPaused);

  return (
    <div className="space-y-6">
      {/* 1. Purchase step card */}
      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-white">選位購票</h2>
          <span className={`rounded-full border px-3 py-1 text-xs font-medium ${toneCls[status.tone]}`}>
            {status.text}
          </span>
        </div>

        {!hasActiveQueue && !hasIssuedTicket && !hasPendingOrder && (
          <div className="flex flex-wrap items-center gap-3">
            <button
              disabled={busy || !fastPassOpen || !loggedIn}
              onClick={() => joinQueue(false)}
              className="rounded-xl bg-blue-600 px-6 py-3 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              立即購票
            </button>
            <span className="text-xs text-zinc-400">
              {!loggedIn
                ? '請先登入後再購票。'
                : !fastPassOpen
                  ? '尚未開賣。'
                  : '依送出順序公平分配，每人一次機會。'}
            </span>
          </div>
        )}

        {inWaitingRoom && (
          <div className="rounded-xl border border-sky-500/25 bg-sky-500/10 p-3 text-sm text-sky-100">
            {connectionLost ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>連線不穩定，正在為您保留排隊資格，請勿關閉頁面。</span>
                <button
                  disabled={busy}
                  onClick={reconnect}
                  className="rounded-lg border border-sky-400/40 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  重新連線
                </button>
              </div>
            ) : (
              '排隊中，輪到您時會自動進入選位，請保持此頁面開啟。'
            )}
          </div>
        )}

        {queueView?.status === 'WAITLISTED' && !hasPendingOrder && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-sm text-amber-100">
            目前名額已滿，您已列入候補。有人取消或逾時未付款時，系統會依序自動遞補。
          </div>
        )}

        {canSelectSeats && (
          <div className="text-sm text-emerald-200">請在下方座位圖點選綠色座位，選好後按「保留座位並前往付款」。</div>
        )}

        {hasActiveQueue && !hasPendingOrder && !hasIssuedTicket && (
          <button
            disabled={busy}
            onClick={leaveQueue}
            className="text-xs text-zinc-400 underline hover:text-rose-300 disabled:opacity-50"
          >
            放棄本次購票
          </button>
        )}
      </div>

      {/* 2. Seat map */}
      {venue && (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-white">座位圖 — {venue.venueName}</h2>
              <p className="mt-0.5 text-[11px] text-zinc-500">{venue.disclaimer}</p>
            </div>
            <button
              onClick={loadVenue}
              className="rounded-lg border border-white/15 px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/10"
            >
              重新整理
            </button>
          </div>

          <div className="mx-auto max-w-2xl">
            <div className="rounded-b-3xl border-x border-b border-violet-400/40 bg-gradient-to-b from-violet-600/35 to-indigo-900/20 py-3 text-center shadow-inner">
              <div className="text-xs font-bold tracking-[0.25em] text-violet-200">STAGE 舞台</div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            {venue.zones.map((z) => {
              const isSelected = currentZone?.ticketTypeId === z.ticketTypeId;
              const soldOut = z.availableCount === 0;
              return (
                <button
                  key={z.ticketTypeId}
                  type="button"
                  onClick={() => handleZoneChange(z.ticketTypeId)}
                  className={`rounded-xl border p-3.5 text-left transition ${
                    isSelected
                      ? 'border-violet-400 bg-violet-500/15 shadow-lg shadow-violet-500/10'
                      : 'border-white/10 bg-black/30 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">{z.zoneName}</span>
                    <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                      {z.zoneCode} 區
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-semibold text-violet-300">
                    NT$ {z.price}{' '}
                    <span className="text-[10px] font-normal text-zinc-400">（每人限 {z.maxPerUser} 張）</span>
                  </div>
                  <div className="mt-2 text-[11px]">
                    <span className={soldOut ? 'font-semibold text-rose-400' : 'text-emerald-300'}>
                      {soldOut ? '已售完' : `剩餘 ${z.availableCount} 席`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-4 border-y border-white/10 py-2.5 text-xs text-zinc-300">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-emerald-400 bg-emerald-500/30" />
              可選
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-violet-300 bg-violet-600" />
              已選
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-amber-400 bg-amber-500/30" />
              保留中
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded border border-rose-500/60 bg-rose-500/30" />
              已售出
            </span>
          </div>

          <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
            {zoneSeats.map((seat) => {
              const picked = selectedSeats.includes(seat.seatId);
              let cls = 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/30';
              if (seat.status === 'SOLD') {
                cls = 'border-rose-500/40 bg-rose-500/20 text-rose-300/70 cursor-not-allowed';
              } else if (seat.status === 'RESERVED') {
                cls = seat.isMine
                  ? 'border-amber-300 bg-amber-500/35 text-amber-100 font-bold'
                  : 'border-amber-500/40 bg-amber-500/20 text-amber-200/80 cursor-not-allowed';
              } else if (picked) {
                cls = 'border-violet-300 bg-violet-600 text-white font-bold shadow-md shadow-violet-500/30';
              } else if (!canSelectSeats) {
                cls = 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300/60 cursor-not-allowed';
              }
              return (
                <button
                  key={seat.seatId}
                  type="button"
                  disabled={!canSelectSeats || seat.status !== 'AVAILABLE'}
                  onClick={() => toggleSeat(seat)}
                  title={`${seat.zoneName} ${seat.seatId}`}
                  className={`rounded-lg border py-2 text-center font-mono text-[11px] transition ${cls}`}
                >
                  <div>{seat.seatId}</div>
                  <div className="text-[9px] opacity-75">
                    {seat.status === 'SOLD'
                      ? '售出'
                      : seat.status === 'RESERVED'
                        ? seat.isMine
                          ? '我的'
                          : '保留'
                        : picked
                          ? '已選'
                          : '可選'}
                  </div>
                </button>
              );
            })}
          </div>

          {canSelectSeats && selectedSeats.length > 0 && currentZone && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-400/40 bg-violet-500/15 p-4">
              <div className="text-xs text-violet-100">
                <div>
                  {currentZone.zoneName} · 座位
                  <strong className="ml-1 font-mono text-white">{selectedSeats.join('、')}</strong>
                </div>
                <div className="mt-0.5 text-violet-200">
                  共 {selectedSeats.length} 張 · NT$ {(Number(currentZone.price) * selectedSeats.length).toLocaleString()}
                </div>
              </div>
              <button
                disabled={busy}
                onClick={lockSeatsAndCreateOrder}
                className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                保留座位並前往付款 →
              </button>
            </div>
          )}
        </div>
      )}

      {/* 3. Checkout */}
      {activeOrder && hasPendingOrder && (
        <div className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-bold text-amber-100">
                {activeOrder.status === 'FAILED' ? '付款未成功' : '座位已為您保留'}
              </div>
              <div className="mt-0.5 text-xs text-amber-200/90">
                {activeOrder.zoneName ?? '一般票區'} · 座位
                <span className="ml-1 font-mono font-bold text-white">
                  {activeOrder.seatIds?.join('、') || `${activeOrder.quantity} 席`}
                </span>
                {' '}· NT$ {(activeOrder.totalAmountCents / 100).toLocaleString()}
              </div>
            </div>
            {activeOrder.status === 'PENDING' && (
              <div className="rounded-lg border border-amber-300/40 bg-black/40 px-3 py-1.5 font-mono text-sm text-amber-200">
                付款剩餘 {mmss}
              </div>
            )}
          </div>

          <p className="text-xs text-zinc-300">
            保留期間關閉頁面或斷線<strong>不會</strong>失去座位；逾時未付款或取消訂單才會釋出給下一位。
          </p>

          <div className="flex flex-wrap gap-3">
            {activeOrder.status === 'PENDING' && (
              <button
                disabled={busy}
                onClick={() => settleOrder('SUCCESS')}
                className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                確認付款
              </button>
            )}
            <button
              disabled={busy}
              onClick={cancelActiveOrder}
              className="rounded-xl border border-white/20 px-4 py-2.5 text-sm text-zinc-200 hover:bg-white/10 disabled:opacity-50"
            >
              取消訂單
            </button>
          </div>
          <p className="text-[11px] text-zinc-500">示範環境：付款為模擬流程，不會產生真實扣款。</p>
        </div>
      )}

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

      {/* 4. Demo tools: a separate drawer, only when explicitly requested */}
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
                <p className="mt-0.5 text-[11px] text-zinc-500">
                  用來快轉計時、模擬人潮與例外情況。一般購票者看不到這個面板。
                </p>
              </div>

              <section className="space-y-2">
                <div className="font-semibold text-zinc-200">排隊等候室與斷線</div>
                {queueView && (
                  <div className="rounded-lg bg-black/40 p-2 font-mono text-[11px] text-zinc-400">
                    狀態 {queueView.status} · 連線 {heartbeatPaused ? 'PAUSED' : queueView.connectionHealth}
                    {queueView.connectionHealth === 'GRACE_PERIOD_RECOVERABLE' &&
                      ` · 寬限剩 ${queueView.remainingGraceSec}s`}
                    <br />
                    心跳逾時 {queueView.heartbeatTimeoutSec}s ＋ 寬限 {queueView.gracePeriodSec}s（僅排隊階段）
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <DemoButton disabled={busy || Boolean(hasActiveQueue) || hasIssuedTicket || !loggedIn} onClick={() => joinQueue(true)}>
                    進入等候室
                  </DemoButton>
                  <DemoButton disabled={busy || !inWaitingRoom} onClick={advanceFromWaiting}>
                    模擬輪到我
                  </DemoButton>
                  <DemoButton disabled={busy || !inWaitingRoom} onClick={() => runDemoScenario('ENTER_DISCONNECT_GRACE')}>
                    斷線（寬限期內）
                  </DemoButton>
                  <DemoButton disabled={busy || !inWaitingRoom} onClick={() => runDemoScenario('EXCEED_DISCONNECT_GRACE')}>
                    斷線超過寬限期
                  </DemoButton>
                  <DemoButton disabled={busy || !inWaitingRoom} onClick={reconnect}>
                    重新連線
                  </DemoButton>
                </div>
              </section>

              <section className="space-y-2">
                <div className="font-semibold text-zinc-200">人潮、付款與逾時</div>
                <div className="grid grid-cols-2 gap-2">
                  <DemoButton disabled={busy} onClick={() => runDemoScenario('SEED_CROWD')}>
                    生成搶票人潮＋候補
                  </DemoButton>
                  <DemoButton disabled={busy || activeOrder?.status !== 'PENDING'} onClick={() => settleOrder('FAILED')}>
                    模擬付款失敗
                  </DemoButton>
                  <DemoButton disabled={busy || activeOrder?.status !== 'PENDING'} onClick={() => runDemoScenario('EXPIRE_MY_PENDING_ORDER')}>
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
                        <span className="font-mono text-zinc-500">
                          {new Date(log.releasedAtIso).toLocaleTimeString('zh-TW')}
                        </span>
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
