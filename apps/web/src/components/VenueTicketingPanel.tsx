'use client';

import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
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
  QUEUE_HEARTBEAT_ABANDONED: '排隊失聯超過寬限期（ABANDONED）',
  USER_CANCELLED_ORDER: '買家主動取消訂單',
  PAYMENT_TIMEOUT: '付款期限屆滿未付（EXPIRED）',
  QUALIFICATION_EXPIRED: '購票資格逾期未使用',
};

export function VenueTicketingPanel(props: {
  eventId: string;
  fastPassOpen: boolean;
  loggedIn: boolean;
  queueView: QueuePublicView | null;
  activeOrder: PendingOrderItem | null;
  hasIssuedTicket: boolean;
  onStateChanged: (ticketIssuedId?: string, orderId?: string) => Promise<void>;
}) {
  const {
    eventId,
    fastPassOpen,
    loggedIn,
    queueView,
    activeOrder,
    hasIssuedTicket,
    onStateChanged,
  } = props;

  const [venue, setVenue] = useState<VenueSnapshot | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string>('');
  const [selectedSeats, setSelectedSeats] = useState<string[]>([]);
  const [heartbeatPaused, setHeartbeatPaused] = useState(false);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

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

  // 1-second UI countdown clock (for payment deadline display, NOT a fake queue ETA!)
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Automatic background heartbeat while in WAITING (unless user pauses it to test disconnect!)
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

  const canSelectSeats =
    loggedIn &&
    !hasIssuedTicket &&
    (!activeOrder || activeOrder.status === 'CANCELLED' || activeOrder.status === 'EXPIRED') &&
    (queueView?.status === 'PURCHASE_AVAILABLE' || queueView?.status === 'RESERVED');

  const hasActiveQueue =
    queueView &&
    queueView.status !== 'CANCELLED' &&
    queueView.status !== 'EXPIRED' &&
    queueView.status !== 'ABANDONED';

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
        text: `此票區每人最多選擇 ${currentZone.maxPerUser} 個座位（您可先點選已選座位取消再換位）`,
      });
      return;
    }
    setSelectedSeats([...selectedSeats, seat.seatId]);
  }

  function handleZoneChange(zoneId: string) {
    setSelectedZoneId(zoneId);
    setSelectedSeats([]);
  }

  async function joinQueue(stageInWaitingRoom: boolean) {
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/events/${eventId}/queue`, {
        method: 'POST',
        headers: { 'idempotency-key': `q-${eventId}-${Date.now()}` },
        body: JSON.stringify({ quantity: 1, stageInWaitingRoom }),
      });
      setHeartbeatPaused(false);
      notifyAuthChanged();
      await onStateChanged();
      await loadVenue();
      setFeedback({
        type: 'ok',
        text: stageInWaitingRoom
          ? '已進入排隊等候室（WAITING）！系統正在定期傳送連線心跳，您可點「安排進場選位」或測試「主動離開／斷線恢復」。'
          : '已取得選位購票資格！請於下方場館座位圖點選綠色座位並建立保留訂單。',
      });
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function advanceFromWaiting() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ status: string }>(`/api/events/${eventId}/queue/advance`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await onStateChanged();
      await loadVenue();
      setFeedback({
        type: 'ok',
        text:
          res.status === 'PURCHASE_AVAILABLE'
            ? '已為您安排選位購票資格！請於下方場館圖點選座位。'
            : '目前名額已滿，已為您排入候補名單（WAITLISTED）。',
      });
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function sendManualHeartbeat() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        status: string;
        recoveredFromGrace: boolean;
        connectionHealth: string;
      }>(`/api/events/${eventId}/queue/heartbeat`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setHeartbeatPaused(false);
      notifyAuthChanged();
      await onStateChanged();
      await loadVenue();
      if (res.connectionHealth === 'ABANDONED') {
        setFeedback({
          type: 'err',
          text: '超過失聯寬限期，原排隊資格已標記為 ABANDONED 並釋出佇列位置。',
        });
      } else if (res.recoveredFromGrace) {
        setFeedback({
          type: 'ok',
          text: '重連成功！您已在寬限期內憑原排隊憑證無縫恢復排隊狀態！',
        });
      } else {
        setFeedback({ type: 'ok', text: '心跳同步成功，排隊連線正常。' });
      }
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function leaveQueueVoluntarily() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ promotedWaitlist: boolean }>(`/api/events/${eventId}/queue/leave`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setSelectedSeats([]);
      notifyAuthChanged();
      await onStateChanged();
      await loadVenue();
      setFeedback({
        type: 'ok',
        text: `您已主動離開排隊（狀態：CANCELLED），名額已立即釋出${
          res.promotedWaitlist ? '並自動遞補下一位候補者' : ''
        }。`,
      });
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function lockSeatsAndCreateOrder() {
    if (!currentZone || selectedSeats.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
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
      notifyAuthChanged();
      await onStateChanged(undefined, ord.id);
      await loadVenue();
      setFeedback({
        type: 'ok',
        text: `已原子鎖定座位 [${ord.seatIds?.join(', ')}]！請於付款倒數結束前完成模擬付款，或點「取消本次購票」測試座位釋出。`,
      });
    } catch (e) {
      await loadVenue();
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function settleOrder(outcome: 'SUCCESS' | 'FAILED') {
    if (!activeOrder) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ tickets: Array<{ id: string }> }>(
        `/api/orders/${activeOrder.id}/mock-payment`,
        {
          method: 'POST',
          body: JSON.stringify({ outcome }),
        }
      );
      notifyAuthChanged();
      const firstTicketId = res.tickets[0]?.id;
      await onStateChanged(firstTicketId, activeOrder.id);
      await loadVenue();
      setFeedback({
        type: outcome === 'SUCCESS' ? 'ok' : 'err',
        text:
          outcome === 'SUCCESS'
            ? `Demo 模擬付款成功！座位 [${activeOrder.seatIds?.join(', ') || '指定席'}] 已標記為 SOLD，並核發防偽 QR 電子票券。`
            : '已模擬付款失敗（FAILED），您可選擇取消本次購票以釋出座位。',
      });
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function cancelActiveOrder() {
    if (!activeOrder) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ promotedWaitlist?: boolean }>(
        `/api/orders/${activeOrder.id}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      );
      notifyAuthChanged();
      await onStateChanged();
      await loadVenue();
      setFeedback({
        type: 'ok',
        text: `已主動取消購票訂單！原保留座位 [${
          activeOrder.seatIds?.join(', ') || ''
        }] 已立即變回綠色可售${res.promotedWaitlist ? '，並自動遞補下一位候補者' : ''}。`,
      });
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function runDemoScenario(
    scenario:
      | 'SEED_CROWD'
      | 'ENTER_DISCONNECT_GRACE'
      | 'EXCEED_DISCONNECT_GRACE'
      | 'EXPIRE_MY_PENDING_ORDER'
  ) {
    setBusy(true);
    setFeedback(null);
    try {
      if (scenario === 'ENTER_DISCONNECT_GRACE') {
        setHeartbeatPaused(true);
      }
      const res = await apiFetch<{ message: string }>(`/api/events/${eventId}/demo/simulate-exception`, {
        method: 'POST',
        body: JSON.stringify({ scenario }),
      });
      notifyAuthChanged();
      await onStateChanged();
      await loadVenue();
      setFeedback({ type: 'ok', text: res.message });
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const orderRemainingSec =
    activeOrder && activeOrder.status === 'PENDING'
      ? Math.max(0, Math.ceil((activeOrder.expiresAtMs - nowTick) / 1000))
      : 0;

  return (
    <div className="space-y-6">
      {/* 1. Queue Status & Exception Controls (PRD v2.1 §7.5: No raw sequence shown!) */}
      <div className="rounded-2xl border border-blue-500/25 bg-[#0f1322] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-white">
              FastPass 公平排隊與連線狀態
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              依後端原子接收順序分配購票權（前端依規範不顯示全體排隊號碼或預估假進度條，僅顯示資格狀態）。
            </p>
          </div>
          {queueView ? <StatusBadge status={queueView.status} /> : <StatusBadge status="IDLE" />}
        </div>

        {/* Connection & Heartbeat Bar */}
        {queueView && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/35 p-3 text-xs">
            <div className="flex items-center gap-2">
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  queueView.connectionHealth === 'ABANDONED'
                    ? 'bg-rose-500'
                    : queueView.connectionHealth === 'GRACE_PERIOD_RECOVERABLE' || heartbeatPaused
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-emerald-400'
                }`}
              />
              <span className="text-zinc-200">
                {queueView.connectionHealth === 'ABANDONED'
                  ? '排隊階段失聯超過寬限期，資格已標記為 ABANDONED 並釋出位置'
                  : queueView.connectionHealth === 'GRACE_PERIOD_RECOVERABLE'
                    ? `偵測到連線中斷！失聯寬限期剩餘約 ${queueView.remainingGraceSec} 秒，請點「重新連線恢復排隊」`
                    : heartbeatPaused
                      ? '已暫停自動心跳（模擬關閉網頁／斷線中）'
                      : `連線正常（心跳逾時 ${queueView.heartbeatTimeoutSec}s + 失聯寬限期 ${queueView.gracePeriodSec}s）`}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              {queueView.status === 'WAITING' && (
                <>
                  <button
                    disabled={busy}
                    onClick={advanceFromWaiting}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    安排進場選位 →
                  </button>
                  <button
                    disabled={busy}
                    onClick={sendManualHeartbeat}
                    className="rounded-lg border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                  >
                    重新連線 / 恢復排隊
                  </button>
                </>
              )}
              {hasActiveQueue && !activeOrder && !hasIssuedTicket && (
                <button
                  disabled={busy}
                  onClick={leaveQueueVoluntarily}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                >
                  主動離開排隊
                </button>
              )}
            </div>
          </div>
        )}

        {/* Entry Buttons when not holding an active queue slot */}
        {!hasActiveQueue && !hasIssuedTicket && (
          <div className="flex flex-wrap gap-3">
            <button
              disabled={busy || !fastPassOpen || !loggedIn}
              onClick={() => joinQueue(false)}
              className="rounded-xl bg-blue-600 px-4 py-2.5 text-xs sm:text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              加入 FastPass 排隊並直接選位
            </button>
            <button
              disabled={busy || !fastPassOpen || !loggedIn}
              onClick={() => joinQueue(true)}
              className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-4 py-2.5 text-xs sm:text-sm font-medium text-sky-200 hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              進入排隊等候室（WAITING 模式 · 可測斷線與離開）
            </button>
          </div>
        )}
      </div>

      {/* 2. Concert Venue Zone & Seat Picker Map (PRD v2.1 §1.5 & §18.2) */}
      {venue && (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-white">
                場館座位分區與即時選位圖 — {venue.venueName}
              </h2>
              <p className="mt-0.5 text-[11px] text-amber-300/90">{venue.disclaimer}</p>
            </div>
            <button
              onClick={loadVenue}
              className="rounded-lg border border-white/15 px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/10"
            >
              刷新座位狀態
            </button>
          </div>

          {/* Stage Visual */}
          <div className="mx-auto max-w-2xl">
            <div className="rounded-b-3xl border-x border-b border-violet-400/40 bg-gradient-to-b from-violet-600/35 to-indigo-900/20 py-3 text-center shadow-inner">
              <div className="text-xs font-bold tracking-[0.25em] text-violet-200">
                STAGE 主舞台方向
              </div>
            </div>
          </div>

          {/* Zone Cards */}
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
                    <span className="text-[10px] font-normal text-zinc-400">
                      （上限 {z.maxPerUser} 席）
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                    <span className={soldOut ? 'text-rose-400 font-semibold' : 'text-emerald-300'}>
                      可選 {z.availableCount}
                    </span>
                    <span className="text-amber-300">保留中 {z.reservedCount}</span>
                    <span className="text-rose-300">已售 {z.soldCount}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Legend */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-y border-white/10 py-2.5 text-xs text-zinc-300">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded bg-emerald-500/30 border border-emerald-400" />
                可選座位 (AVAILABLE)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded bg-violet-600 border border-violet-300" />
                您目前勾選
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded bg-amber-500/30 border border-amber-400" />
                限時保留中 (RESERVED)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded bg-rose-500/30 border border-rose-500/60" />
                已售出 (SOLD)
              </span>
            </div>
            <div className="text-[11px] text-zinc-400">
              {canSelectSeats
                ? '請直接點選下方綠色座位格選位'
                : hasIssuedTicket
                  ? '您已完成本場次購票'
                  : activeOrder?.status === 'PENDING'
                    ? '您已鎖定保留座位，請於下方完成付款或取消'
                    : '請先於上方取得「可選位購票」資格後即可點選座位'}
            </div>
          </div>

          {/* Seat Grid */}
          <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
            {zoneSeats.map((seat) => {
              const picked = selectedSeats.includes(seat.seatId);
              let cls =
                'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/30';
              if (seat.status === 'SOLD') {
                cls = 'border-rose-500/40 bg-rose-500/20 text-rose-300/70 cursor-not-allowed';
              } else if (seat.status === 'RESERVED') {
                cls = seat.isMine
                  ? 'border-amber-300 bg-amber-500/35 text-amber-100 font-bold'
                  : 'border-amber-500/40 bg-amber-500/20 text-amber-200/80 cursor-not-allowed';
              } else if (picked) {
                cls =
                  'border-violet-300 bg-violet-600 text-white font-bold shadow-md shadow-violet-500/30';
              } else if (!canSelectSeats) {
                cls = 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300/60 cursor-not-allowed';
              }

              return (
                <button
                  key={seat.seatId}
                  type="button"
                  disabled={!canSelectSeats || seat.status !== 'AVAILABLE'}
                  onClick={() => toggleSeat(seat)}
                  title={`${seat.zoneName} ${seat.seatId} (${seat.status})`}
                  className={`rounded-lg border py-2 text-center font-mono text-[11px] transition ${cls}`}
                >
                  <div>{seat.seatId}</div>
                  <div className="text-[9px] opacity-75">
                    {seat.status === 'SOLD'
                      ? '售出'
                      : seat.status === 'RESERVED'
                        ? seat.isMine
                          ? '我的保留'
                          : '保留中'
                        : picked
                          ? '已選'
                          : '可選'}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Seats Checkout Bar */}
          {canSelectSeats && selectedSeats.length > 0 && currentZone && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-400/40 bg-violet-500/15 p-4">
              <div className="text-xs text-violet-100">
                <div>
                  已選區域：<strong>{currentZone.zoneName}</strong> · 座位：
                  <strong className="ml-1 font-mono text-white">
                    {selectedSeats.join(', ')}
                  </strong>
                </div>
                <div className="mt-0.5 text-violet-200">
                  共 {selectedSeats.length} 張 · 模擬總金額：NT${' '}
                  {(Number(currentZone.price) * selectedSeats.length).toLocaleString()}
                </div>
              </div>
              <button
                disabled={busy}
                onClick={lockSeatsAndCreateOrder}
                className="rounded-xl bg-emerald-600 px-5 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                鎖定座位並建立待付款訂單 →
              </button>
            </div>
          )}
        </div>
      )}

      {/* 3. Active Pending/Failed Order Checkout & Voluntary Cancel Box (PRD v2.1 §7.5 & §14.2) */}
      {activeOrder && (activeOrder.status === 'PENDING' || activeOrder.status === 'FAILED') && (
        <div className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-bold text-amber-100">
                座位已鎖定保留 — 等待完成模擬付款
              </div>
              <div className="mt-0.5 text-xs text-amber-200/90">
                訂單編號：<span className="font-mono">{activeOrder.id.slice(0, 12)}...</span> · 票區：
                {activeOrder.zoneName ?? '一般票區'} · 保留座位：
                <span className="ml-1 font-mono font-bold text-white">
                  {activeOrder.seatIds?.join(', ') || `${activeOrder.quantity} 席`}
                </span>
              </div>
            </div>
            {activeOrder.status === 'PENDING' && (
              <div className="rounded-lg border border-amber-300/40 bg-black/40 px-3 py-1.5 font-mono text-xs text-amber-200">
                付款剩餘時間：{Math.floor(orderRemainingSec / 60)}m {orderRemainingSec % 60}s
              </div>
            )}
          </div>

          <div className="rounded-xl bg-black/30 p-3 text-[11px] text-zinc-300 space-y-1">
            <div className="font-semibold text-amber-200">
              Demo 模擬付款，不會產生真實金錢交易。
            </div>
            <div>
              斷線保護原則（PRD v2.1 §7.5）：已建立保留訂單後，關閉頁面或短暫斷線<strong>不會</strong>提前釋出您的座位；僅在您點擊「取消本次購票」或付款期限屆滿時才會釋出並遞補候補。
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            {activeOrder.status === 'PENDING' && (
              <>
                <button
                  disabled={busy}
                  onClick={() => settleOrder('SUCCESS')}
                  className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  完成 Demo 模擬付款（核發票券）
                </button>
                <button
                  disabled={busy}
                  onClick={() => settleOrder('FAILED')}
                  className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2.5 text-xs sm:text-sm font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                >
                  模擬付款失敗 (FAILED)
                </button>
              </>
            )}
            <button
              disabled={busy}
              onClick={cancelActiveOrder}
              className="rounded-xl border border-rose-500/40 bg-rose-500/20 px-4 py-2.5 text-xs sm:text-sm font-medium text-rose-200 hover:bg-rose-500/30 disabled:opacity-50"
            >
              取消本次購票（立即釋出座位）
            </button>
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`rounded-xl border p-3.5 text-xs sm:text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* 4. Demo Exception Simulator Toolbox */}
      {loggedIn && (
        <div className="rounded-2xl border border-violet-500/30 bg-gradient-to-br from-violet-950/35 to-[#12121c] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-violet-200">
                Demo 搶票與例外處理模擬控制台（測試與展示專用）
              </h3>
              <p className="text-[11px] text-zinc-400">
                免苦等真實計時結束，一鍵在畫面上驗證「人潮搶票候補」、「排隊斷線寬限期恢復」、「失聯釋出 (ABANDONED)」與「未付款逾時釋出遞補 (EXPIRED)」。
              </p>
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <button
              disabled={busy}
              onClick={() => runDemoScenario('SEED_CROWD')}
              className="rounded-xl border border-white/15 bg-black/35 p-3 text-left text-xs text-zinc-200 hover:border-violet-400/50 hover:bg-white/5 disabled:opacity-50"
            >
              <div className="font-semibold text-white">1. 生成場館搶票人潮 ＋ 排隊候補者</div>
              <div className="mt-0.5 text-[11px] text-zinc-400">
                模擬部分座位已售出/保留，並在佇列後方加入 2 位候補買家等待遞補
              </div>
            </button>

            <button
              disabled={busy}
              onClick={() => runDemoScenario('ENTER_DISCONNECT_GRACE')}
              className="rounded-xl border border-white/15 bg-black/35 p-3 text-left text-xs text-zinc-200 hover:border-sky-400/50 hover:bg-white/5 disabled:opacity-50"
            >
              <div className="font-semibold text-sky-300">
                2. 模擬排隊中斷線（進入寬限期可恢復）
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-400">
                需先處於 WAITING 模式；暫停心跳並快轉 22 秒，再點上方「重新連線」驗證無縫恢復
              </div>
            </button>

            <button
              disabled={busy}
              onClick={() => runDemoScenario('EXCEED_DISCONNECT_GRACE')}
              className="rounded-xl border border-white/15 bg-black/35 p-3 text-left text-xs text-zinc-200 hover:border-rose-400/50 hover:bg-white/5 disabled:opacity-50"
            >
              <div className="font-semibold text-rose-300">
                3. 模擬排隊失聯超過寬限期（ABANDONED）
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-400">
                需先處於 WAITING 模式；快轉超過 35 秒寬限期，自動判定離開並釋出佇列位置
              </div>
            </button>

            <button
              disabled={busy}
              onClick={() => runDemoScenario('EXPIRE_MY_PENDING_ORDER')}
              className="rounded-xl border border-white/15 bg-black/35 p-3 text-left text-xs text-zinc-200 hover:border-amber-400/50 hover:bg-white/5 disabled:opacity-50"
            >
              <div className="font-semibold text-amber-300">
                4. 模擬待付款訂單逾時（EXPIRED 釋出遞補）
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-400">
                需先鎖定座位建立訂單；快轉超過付款期限，座位立即變回綠色並遞補候補第 1 名
              </div>
            </button>
          </div>
        </div>
      )}

      {/* 5. Quota & Seat Release Audit Feed (PRD v2.1 §13.4) */}
      {venue && venue.releaseLogs.length > 0 && (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">
            名額與座位釋出即時稽核紀錄（PRD v2.1 §13.4）
          </h3>
          <div className="space-y-2 text-xs">
            {venue.releaseLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/5 bg-black/30 px-3.5 py-2.5"
              >
                <div className="space-y-0.5">
                  <div className="font-medium text-zinc-100">
                    {REASON_LABELS[log.reason] ?? log.reason}
                    {log.seatIds.length > 0 && (
                      <span className="ml-2 rounded bg-emerald-500/20 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                        釋出座位：{log.seatIds.join(', ')}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    分配池：{log.poolType}
                    {log.zoneName ? ` · 區域：${log.zoneName}` : ''}
                    {log.previousOrderId ? ` · 原訂單：${log.previousOrderId}` : ''}
                    {log.promotedParticipantRef
                      ? ` · 已自動遞補候補者：${log.promotedParticipantRef}`
                      : ' · 無待遞補候補者（名額回流池中）'}
                  </div>
                </div>
                <div className="font-mono text-[11px] text-zinc-500">
                  {new Date(log.releasedAtIso).toLocaleTimeString('zh-TW')}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
