'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import {
  VenueTicketingPanel,
  type PendingOrderItem,
  type QueuePublicView,
} from '@/components/VenueTicketingPanel';
import { apiFetch, notifyAuthChanged } from '@/lib/api';

interface EventDetail {
  id: string;
  title: string;
  description: string;
  venue: string;
  eventDate: string;
  allocationMode: 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';
  status: string;
  settingsHash: string;
  requireMeId: boolean;
  organizerId: string;
  timeoutPolicy: string;
  allowTransfer: boolean;
  maxTransfers: number;
  ticketTypes: Array<{
    id: string;
    name: string;
    price: string;
    totalQuantity: number;
    maxPerUser: number;
    fastPassQuota: number;
    lotteryQuota: number;
  }>;
}

interface LotteryInfo {
  status: string;
  participantsCount: number;
  locked: boolean;
  myRegistered?: boolean;
  myParticipantKey?: string;
}

export default function EventDetailPage() {
  const params = useParams<{ id: string }>();
  const eventId = params.id;

  const [ev, setEv] = useState<EventDetail | null>(null);
  const [loggedIn, setLoggedIn] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [demoTools, setDemoTools] = useState(false);
  const [queueView, setQueueView] = useState<QueuePublicView | null>(null);
  const [activeOrder, setActiveOrder] = useState<PendingOrderItem | null>(null);
  const [lotteryInfo, setLotteryInfo] = useState<LotteryInfo | null>(null);
  const [participantKey, setParticipantKey] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [ticketId, setTicketId] = useState<string | null>(null);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [msg, setMsg] = useState<string>('');
  const [err, setErr] = useState<string>('');
  const [busy, setBusy] = useState(false);

  async function refreshAll() {
    try {
      const detail = await apiFetch<EventDetail>(`/api/events/${eventId}`);
      setEv(detail);

      if (detail.allocationMode !== 'FASTPASS') {
        apiFetch<LotteryInfo>(`/api/events/${eventId}/lottery`)
          .then((l) => {
            setLotteryInfo(l);
            if (l.myParticipantKey) setParticipantKey(l.myParticipantKey);
          })
          .catch(() => setLotteryInfo(null));
      }

      try {
        const me = await apiFetch<{ user?: { id: string } }>('/api/auth/me');
        setLoggedIn(true);
        setCurrentUserId(me.user?.id ?? null);
        const [qs, ordersRes, ticketsRes] = await Promise.all([
          detail.allocationMode !== 'LUCKYDRAW'
            ? apiFetch<{ publicView: QueuePublicView | null }>(
                `/api/events/${eventId}/queue/status`
              )
            : Promise.resolve({ publicView: null }),
          apiFetch<{ items: Array<PendingOrderItem & { eventId: string }> }>('/api/orders'),
          apiFetch<{
            items: Array<{ id: string; eventId: string; orderId: string; ticketStatus: string }>;
          }>('/api/tickets'),
        ]);
        setQueueView(qs.publicView);

        // orders are returned newest-first; pick the newest unfinished order for this event
        const eventOrders = ordersRes.items.filter((o) => o.eventId === eventId);
        const unfinished = eventOrders.find((o) => o.status === 'PENDING' || o.status === 'FAILED');
        setActiveOrder(unfinished ?? null);
        setOrderId(unfinished?.id ?? eventOrders[0]?.id ?? null);

        const eventTicket = ticketsRes.items.find(
          (t) => t.eventId === eventId && (t.ticketStatus === 'VALID' || t.ticketStatus === 'USED')
        );
        if (eventTicket) {
          setTicketId(eventTicket.id);
          setOrderId(eventTicket.orderId);
          const qr = await apiFetch<Record<string, unknown>>(`/api/tickets/${eventTicket.id}/qr`);
          setQrPayload(JSON.stringify(qr));
        } else {
          setTicketId(null);
          setQrPayload(null);
        }
      } catch {
        setLoggedIn(false);
        setCurrentUserId(null);
        setQueueView(null);
        setActiveOrder(null);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  // Demo tools drawer: only when the server runs in demo mode AND the page is opened with ?demo=1.
  useEffect(() => {
    const wantDemo = new URLSearchParams(window.location.search).get('demo') === '1';
    if (!wantDemo) return;
    apiFetch<{ meIdMode: 'sdk' | 'demo' }>('/api/blockchain/network-status')
      .then((n) => setDemoTools(n.meIdMode === 'demo'))
      .catch(() => setDemoTools(false));
  }, []);

  useEffect(() => {
    refreshAll();
    const onAuth = () => {
      refreshAll();
    };
    window.addEventListener('fairdrop-auth-changed', onAuth);
    return () => window.removeEventListener('fairdrop-auth-changed', onAuth);
  }, [eventId]);

  async function handleRegisterLottery() {
    setErr('');
    setMsg('');
    setBusy(true);
    try {
      const res = await apiFetch<{ participantKey: string; count: number }>(
        `/api/events/${eventId}/lottery/register`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setParticipantKey(res.participantKey);
      notifyAuthChanged();
      setMsg(`公平抽籤報名成功！目前累積 ${res.count} 位參與者，您的匿名識別碼已產生。`);
      refreshAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!ev) {
    return <div className="text-sm text-zinc-400">{err || '載入活動資料中...'}</div>;
  }

  const fastPassOpen = ev.status === 'SALES_OPEN' || ev.status === 'PUBLISHED';
  const totalQty = ev.ticketTypes.reduce((s, t) => s + t.totalQuantity, 0);
  const fpQty = ev.ticketTypes.reduce((s, t) => s + t.fastPassQuota, 0);
  const lotQty = ev.ticketTypes.reduce((s, t) => s + t.lotteryQuota, 0);
  const priceRange = ev.ticketTypes.map((t) => Number(t.price));
  const minPrice = Math.min(...priceRange);
  const maxPrice = Math.max(...priceRange);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between text-xs text-zinc-400">
        <Link href="/events" className="hover:text-white">
          ← 返回活動列表
        </Link>
        {currentUserId && currentUserId === ev.organizerId && (
          <Link href={`/organizer/events/${ev.id}`} className="text-violet-400 hover:underline">
            主辦方管理此活動 →
          </Link>
        )}
      </div>

      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={ev.allocationMode} />
            <StatusBadge status={ev.status} />
          </div>
          <span className="font-mono text-xs text-zinc-400">
            settingsHash: {ev.settingsHash.slice(0, 18)}...
          </span>
        </div>

        <div>
          <h1 className="text-2xl font-bold text-white">{ev.title}</h1>
          <p className="mt-2 text-sm leading-relaxed text-zinc-300">{ev.description}</p>
        </div>

        <div className="grid gap-3 rounded-xl border border-white/10 bg-black/30 p-4 text-xs text-zinc-300 sm:grid-cols-3">
          <div>場地：{ev.venue}</div>
          <div>
            票區：{ev.ticketTypes.length} 區 · NT$ {minPrice}
            {maxPrice !== minPrice ? ` ~ ${maxPrice}` : ''}（Demo 模擬價）
          </div>
          <div>
            配額：總量 {totalQty}（FastPass {fpQty} / Lottery {lotQty}）
          </div>
          <div>身分政策：{ev.requireMeId ? '需 ME ID 一人一次驗證' : '一般錢包'}</div>
          <div>每人每區購買上限：{Math.max(...ev.ticketTypes.map((t) => t.maxPerUser))} 張</div>
          <div>
            官方轉讓：{ev.allowTransfer ? `開放（上限 ${ev.maxTransfers} 次）` : '不開放'} · 回流：
            {ev.timeoutPolicy}
          </div>
        </div>

        {!loggedIn && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-500/30 bg-violet-500/10 p-4 text-xs text-violet-200">
            <span>參與排隊選位、抽籤報名或模擬購票前，請先連接錢包完成簽章登入。</span>
            <Link
              href="/my/profile"
              className="rounded-lg bg-violet-600 px-3 py-1.5 font-medium text-white hover:bg-violet-500"
            >
              前往登入錢包 →
            </Link>
          </div>
        )}

        {lotteryInfo && (
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4 text-xs text-zinc-300">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                抽籤池目前進度：<strong className="text-white">{lotteryInfo.participantsCount}</strong>{' '}
                人已報名（名單{lotteryInfo.locked ? '已鎖定' : '開放報名中'}）
              </span>
              <StatusBadge status={lotteryInfo.status} />
            </div>
            {participantKey && (
              <div className="mt-2 break-all font-mono text-[11px] text-emerald-300">
                您的活動匿名識別碼：{participantKey}
              </div>
            )}
          </div>
        )}

        {ev.allocationMode !== 'FASTPASS' && (
          <div className="flex flex-wrap gap-3">
            <button
              disabled={
                busy ||
                !loggedIn ||
                !lotteryInfo ||
                lotteryInfo.locked ||
                Boolean(lotteryInfo.myRegistered)
              }
              onClick={handleRegisterLottery}
              className="rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {!lotteryInfo
                ? '抽籤尚未初始化'
                : lotteryInfo.myRegistered
                  ? '已完成抽籤報名 ✓'
                  : lotteryInfo.locked
                    ? '抽籤名單已鎖定'
                    : '報名參加公平抽籤'}
            </button>
            <Link
              href={`/verify/lottery/${ev.id}`}
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm font-medium text-emerald-300 hover:bg-emerald-500/20"
            >
              查看公開抽籤驗證頁 →
            </Link>
          </div>
        )}

        {!fastPassOpen && ev.allocationMode !== 'LUCKYDRAW' && (
          <div className="text-xs text-amber-300">
            原因說明：目前活動狀態為「{ev.status}」，尚未開放 FastPass 售票（主辦方須將狀態切換為
            SALES_OPEN）。
          </div>
        )}
        {ev.allocationMode !== 'FASTPASS' && !lotteryInfo && (
          <div className="text-xs text-amber-300">
            原因說明：主辦方尚未於活動控制台初始化此活動的抽籤 Seed Commitment，暫時無法報名。
          </div>
        )}

        {msg && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">
            {msg}
          </div>
        )}
        {err && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">
            操作無法完成：{err}
          </div>
        )}

        {qrPayload && (
          <div className="mt-4 flex flex-col items-center gap-3 rounded-2xl border border-white/15 bg-white p-6 text-zinc-900 sm:w-fit">
            <QRCodeSVG value={qrPayload} size={180} />
            <div className="text-xs font-semibold">Ticket ID: {ticketId}</div>
            <div className="text-[11px] text-zinc-500">Order: {orderId}（Demo 模擬付款）</div>
            <div className="flex gap-3 pt-1 text-xs">
              <Link href="/my/tickets" className="font-medium text-violet-600 hover:underline">
                前往我的票券（驗票 / 轉讓）→
              </Link>
              <Link href="/my/orders" className="font-medium text-blue-600 hover:underline">
                查看我的訂單 →
              </Link>
            </div>
          </div>
        )}
      </div>

      {ev.allocationMode !== 'LUCKYDRAW' && (
        <VenueTicketingPanel
          eventId={ev.id}
          fastPassOpen={fastPassOpen}
          loggedIn={loggedIn}
          queueView={queueView}
          activeOrder={activeOrder}
          hasIssuedTicket={Boolean(ticketId)}
          demoTools={demoTools}
          onStateChanged={refreshAll}
        />
      )}
    </div>
  );
}
