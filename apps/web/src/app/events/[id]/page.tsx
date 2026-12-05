'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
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

export default function EventDetailPage() {
  const params = useParams<{ id: string }>();
  const eventId = params.id;

  const [ev, setEv] = useState<EventDetail | null>(null);
  const [loggedIn, setLoggedIn] = useState(false);
  const [queueEntry, setQueueEntry] = useState<{
    sequence: number;
    status: string;
    quantity: number;
    expiresAtMs: number;
  } | null>(null);
  const [lotteryInfo, setLotteryInfo] = useState<{
    status: string;
    participantsCount: number;
    locked: boolean;
    myRegistered?: boolean;
    myParticipantKey?: string;
  } | null>(null);
  const [existingOrder, setExistingOrder] = useState<{ id: string; status: string } | null>(null);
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
        apiFetch<{
          status: string;
          participantsCount: number;
          locked: boolean;
          myRegistered?: boolean;
          myParticipantKey?: string;
        }>(`/api/events/${eventId}/lottery`)
          .then((l) => {
            setLotteryInfo(l);
            if (l.myParticipantKey) setParticipantKey(l.myParticipantKey);
          })
          .catch(() => setLotteryInfo(null));
      }

      try {
        await apiFetch('/api/auth/me');
        setLoggedIn(true);
        const [qs, ordersRes, ticketsRes] = await Promise.all([
          detail.allocationMode !== 'LUCKYDRAW'
            ? apiFetch<{
                entry: { sequence: number; status: string; quantity: number; expiresAtMs: number } | null;
              }>(`/api/events/${eventId}/queue/status`)
            : Promise.resolve({ entry: null }),
          apiFetch<{ items: Array<{ id: string; eventId: string; status: string }> }>('/api/orders'),
          apiFetch<{ items: Array<{ id: string; eventId: string; orderId: string; ticketStatus: string }> }>(
            '/api/tickets'
          ),
        ]);
        setQueueEntry(qs.entry);
        const eventOrd = ordersRes.items.find(
          (o) => o.eventId === eventId && (o.status === 'PENDING' || o.status === 'SUCCESS')
        );
        setExistingOrder(eventOrd ?? null);
        if (eventOrd) setOrderId(eventOrd.id);

        const eventTicket = ticketsRes.items.find((t) => t.eventId === eventId);
        if (eventTicket) {
          setTicketId(eventTicket.id);
          const qr = await apiFetch<Record<string, unknown>>(`/api/tickets/${eventTicket.id}/qr`);
          setQrPayload(JSON.stringify(qr));
        }
      } catch {
        setLoggedIn(false);
        setQueueEntry(null);
        setExistingOrder(null);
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

  async function handleJoinFastPass() {
    setErr('');
    setMsg('');
    setBusy(true);
    try {
      const res = await apiFetch<{
        record: { sequence: number; status: string; quantity: number; expiresAtMs: number };
      }>(`/api/events/${eventId}/queue`, {
        method: 'POST',
        headers: { 'idempotency-key': `web-${eventId}-${Date.now()}` },
        body: JSON.stringify({ quantity: 1 }),
      });
      setQueueEntry(res.record);
      notifyAuthChanged();
      setMsg(
        `已取得 FastPass 排隊序號 #${res.record.sequence}（狀態：${res.record.status}），請於期限內建立訂單並完成 Demo 模擬付款。`
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateAndPayOrder() {
    if (!ev) return;
    setErr('');
    setMsg('');
    setBusy(true);
    try {
      let targetOrderId = existingOrder?.status === 'PENDING' ? existingOrder.id : null;
      if (!targetOrderId) {
        const tt = ev.ticketTypes[0];
        const ord = await apiFetch<{ id: string }>('/api/orders', {
          method: 'POST',
          headers: { 'idempotency-key': `ord-${ev.id}-${queueEntry?.sequence ?? Date.now()}` },
          body: JSON.stringify({
            eventId: ev.id,
            ticketTypeId: tt.id,
            quantity: queueEntry?.quantity ?? 1,
            unitPriceCents: Number(tt.price) * 100,
          }),
        });
        targetOrderId = ord.id;
      }
      setOrderId(targetOrderId);

      const paid = await apiFetch<{ tickets: Array<{ id: string }> }>(
        `/api/orders/${targetOrderId}/mock-payment`,
        {
          method: 'POST',
          body: JSON.stringify({ outcome: 'SUCCESS' }),
        }
      );
      const tId = paid.tickets[0]?.id;
      setTicketId(tId);
      setExistingOrder({ id: targetOrderId, status: 'SUCCESS' });
      if (tId) {
        const qr = await apiFetch<Record<string, unknown>>(`/api/tickets/${tId}/qr`);
        setQrPayload(JSON.stringify(qr));
      }
      notifyAuthChanged();
      setMsg('Demo 模擬付款成功！系統已自動發行電子票券，你也可以至「我的票券」進行 QR 驗票或官方轉讓。');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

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

  const tt = ev.ticketTypes[0];
  const fastPassOpen = ev.status === 'SALES_OPEN' || ev.status === 'PUBLISHED';

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between text-xs text-zinc-400">
        <Link href="/events" className="hover:text-white">
          ← 返回活動列表
        </Link>
        <Link href={`/organizer/events/${ev.id}`} className="text-violet-400 hover:underline">
          主辦方管理此活動 →
        </Link>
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
            票種：{tt?.name}（NT$ {tt?.price} Demo 模擬價）
          </div>
          <div>
            配額：總量 {tt?.totalQuantity}（FastPass {tt?.fastPassQuota} / Lottery{' '}
            {tt?.lotteryQuota}）
          </div>
          <div>身分政策：{ev.requireMeId ? '需 ME ID 一人一次驗證' : '一般錢包'}</div>
          <div>每人購買上限：{tt?.maxPerUser} 張</div>
          <div>
            官方轉讓：{ev.allowTransfer ? `開放（上限 ${ev.maxTransfers} 次）` : '不開放'} · 回流：
            {ev.timeoutPolicy}
          </div>
        </div>

        {!loggedIn && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-500/30 bg-violet-500/10 p-4 text-xs text-violet-200">
            <span>參與排隊、抽籤報名或模擬購票前，請先連接錢包完成簽章登入。</span>
            <Link
              href="/my/profile"
              className="rounded-lg bg-violet-600 px-3 py-1.5 font-medium text-white hover:bg-violet-500"
            >
              前往登入錢包 →
            </Link>
          </div>
        )}

        {queueEntry && (
          <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 p-4 text-xs text-blue-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">
                您的 FastPass 排隊紀錄：序號 #{queueEntry.sequence}（{queueEntry.quantity} 張）
              </span>
              <StatusBadge status={queueEntry.status} />
            </div>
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

        <div className="flex flex-wrap gap-3">
          {ev.allocationMode !== 'LUCKYDRAW' && (
            <button
              disabled={busy || !fastPassOpen || !loggedIn || Boolean(queueEntry)}
              onClick={handleJoinFastPass}
              className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {queueEntry
                ? `已取得排隊序號 (#${queueEntry.sequence})`
                : '加入 FastPass 公平排隊'}
            </button>
          )}

          {queueEntry?.status === 'RESERVED' && !ticketId && existingOrder?.status !== 'SUCCESS' && (
            <button
              disabled={busy}
              onClick={handleCreateAndPayOrder}
              className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {existingOrder?.status === 'PENDING'
                ? '繼續完成待付款訂單 (Demo 付款)'
                : '建立訂單並執行 Demo 模擬付款'}
            </button>
          )}

          {ev.allocationMode !== 'FASTPASS' && (
            <>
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
            </>
          )}
        </div>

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
    </div>
  );
}
