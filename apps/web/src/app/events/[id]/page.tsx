'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import type { PendingOrderItem, QueuePublicView } from '@/components/PurchaseWizard';
import { apiFetch, notifyAuthChanged } from '@/lib/api';
import { formatEventDate, summarizeTicketTypes } from '@/lib/ticket-summary';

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
  const [queueView, setQueueView] = useState<QueuePublicView | null>(null);
  const [activeOrder, setActiveOrder] = useState<PendingOrderItem | null>(null);
  const [lotteryInfo, setLotteryInfo] = useState<LotteryInfo | null>(null);
  const [participantKey, setParticipantKey] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [ticketId, setTicketId] = useState<string | null>(null);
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
        } else {
          setTicketId(null);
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
  const sum = summarizeTicketTypes(ev.ticketTypes);
  const demoQuery = typeof window !== 'undefined' && window.location.search.includes('demo=1') ? '?demo=1' : '';
  const hasQueue =
    queueView && !['CANCELLED', 'EXPIRED', 'ABANDONED'].includes(queueView.status);
  const buyLabel = ticketId
    ? '已購票，查看購票結果'
    : activeOrder
      ? '座位保留中，前往付款'
      : hasQueue
        ? '繼續購票'
        : '立即購票';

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
          <span className="font-mono text-[11px] text-zinc-500" title="活動規則雜湊值：發布後規則若被修改，此值就會改變">
            規則指紋 {ev.settingsHash.slice(0, 10)}…
          </span>
        </div>

        <div>
          <h1 className="text-2xl font-bold text-white">{ev.title}</h1>
          <p className="mt-2 text-sm leading-relaxed text-zinc-300">{ev.description}</p>
        </div>

        <div className="grid gap-3 rounded-xl border border-white/10 bg-black/30 p-4 text-sm text-zinc-300 sm:grid-cols-2">
          <div>時間：{formatEventDate(ev.eventDate)}</div>
          <div>地點：{ev.venue}</div>
          <div>票價：{sum.priceText}（示範價格）</div>
          <div>
            名額：共 {sum.total} 張
            {sum.fastPass > 0 && sum.lottery > 0 && `（先到先得 ${sum.fastPass}、抽籤 ${sum.lottery}）`}
          </div>
          <div>購票資格：{ev.requireMeId ? '需驗證 ME ID，每人一次' : '登入錢包即可'}</div>
          <div>轉讓：{ev.allowTransfer ? `可官方轉讓 ${ev.maxTransfers} 次` : '不可轉讓'}</div>
        </div>

        <table className="w-full text-left text-sm">
          <thead className="text-xs text-zinc-500">
            <tr>
              <th className="py-1.5 font-normal">票區</th>
              <th className="py-1.5 font-normal">票價</th>
              <th className="py-1.5 font-normal">數量</th>
              <th className="py-1.5 font-normal">每人限購</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5 text-zinc-200">
            {ev.ticketTypes.map((t) => (
              <tr key={t.id}>
                <td className="py-2">{t.name}</td>
                <td className="py-2">NT$ {Number(t.price).toLocaleString()}</td>
                <td className="py-2">{t.totalQuantity}</td>
                <td className="py-2">{t.maxPerUser} 張</td>
              </tr>
            ))}
          </tbody>
        </table>

        {!loggedIn && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-500/30 bg-violet-500/10 p-4 text-xs text-violet-200">
            <span>購票或報名抽籤前，請先登入（連接錢包並驗證 ME ID）。</span>
            <Link
              href="/my/profile"
              className="rounded-lg bg-violet-600 px-3 py-1.5 font-medium text-white hover:bg-violet-500"
            >
              前往登入錢包 →
            </Link>
          </div>
        )}

        {ev.allocationMode !== 'LUCKYDRAW' && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-blue-500/25 bg-blue-500/5 p-4">
            <Link
              href={`/events/${ev.id}/buy${demoQuery}`}
              aria-disabled={!fastPassOpen && !ticketId}
              className={`rounded-xl px-6 py-3 text-sm font-semibold text-white ${
                fastPassOpen || ticketId
                  ? 'bg-blue-600 hover:bg-blue-500'
                  : 'pointer-events-none bg-blue-600/40'
              }`}
            >
              {fastPassOpen || ticketId ? buyLabel : '尚未開賣'}
            </Link>
            <span className="text-xs text-zinc-400">
              {ev.allocationMode === 'HYBRID' ? '先到先得名額：' : ''}依送出順序公平分配，選位後保留座位等您付款。
            </span>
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
                您已報名，本活動匿名識別碼：{participantKey.slice(0, 18)}…（開獎後可在驗證頁查詢結果）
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
            目前尚未開賣，開賣後即可購票。
          </div>
        )}
        {ev.allocationMode !== 'FASTPASS' && !lotteryInfo && (
          <div className="text-xs text-amber-300">
            主辦方尚未開放抽籤報名。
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

      </div>

    </div>
  );
}
