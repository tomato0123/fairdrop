'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { formatEventDate } from '@/lib/ticket-summary';

const ORDER_STATUS: Record<string, { text: string; cls: string }> = {
  PENDING: { text: '待付款', cls: 'border-amber-400/40 bg-amber-500/15 text-amber-100' },
  SUCCESS: { text: '已付款', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200' },
  FAILED: { text: '付款未成功', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200' },
  CANCELLED: { text: '已取消', cls: 'border-zinc-500/40 bg-zinc-500/15 text-zinc-300' },
  EXPIRED: { text: '逾時未付款', cls: 'border-zinc-500/40 bg-zinc-500/15 text-zinc-300' },
  REFUNDED: { text: '已退款', cls: 'border-zinc-500/40 bg-zinc-500/15 text-zinc-300' },
};

interface OrderItem {
  id: string;
  eventId: string;
  eventTitle?: string;
  eventDate?: string;
  zoneName?: string;
  seatIds?: string[];
  quantity: number;
  totalAmountCents: number;
  status: string;
  demoNotice: string;
}

export default function MyOrdersPage() {
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [loggedIn, setLoggedIn] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  async function load() {
    try {
      const res = await apiFetch<{ items: OrderItem[] }>('/api/orders');
      setOrders(res.items);
      setLoggedIn(true);
    } catch {
      setLoggedIn(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function act(orderId: string, path: string, body: Record<string, unknown>, label: string) {
    setErr('');
    setMsg('');
    setBusyId(orderId);
    try {
      await apiFetch(path, { method: 'POST', body: JSON.stringify(body) });
      setMsg(label);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">我的訂單</h1>
        <p className="mt-1 text-xs text-zinc-400">示範環境的付款與退款皆為模擬，不會產生真實金流。</p>
      </div>

      {!loggedIn ? (
        <div className="rounded-2xl border border-violet-500/30 bg-violet-500/10 p-5 text-sm text-violet-200">
          請先至{' '}
          <Link href="/my/profile" className="font-semibold underline">
            個人中心登入錢包
          </Link>{' '}
          查看訂單。
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6 text-sm text-zinc-400">
          目前尚無訂單紀錄。
        </div>
      ) : (
        <div className="space-y-4">
          {msg && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
              {msg}
            </div>
          )}
          {err && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
              {err}
            </div>
          )}
          {orders.map((o) => (
            <div
              key={o.id}
              className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-base font-semibold text-white">{o.eventTitle ?? '活動訂單'}</div>
                  <div className="text-xs text-zinc-400">{formatEventDate(o.eventDate)}</div>
                  <div className="pt-1 text-sm text-zinc-200">
                    {o.zoneName ?? '一般票區'}
                    {o.seatIds && o.seatIds.length > 0 && (
                      <span className="ml-2 font-mono text-white">{o.seatIds.join('、')}</span>
                    )}
                    <span className="ml-2 text-zinc-400">
                      {o.quantity} 張 · NT$ {(o.totalAmountCents / 100).toLocaleString()}
                    </span>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${
                    (ORDER_STATUS[o.status] ?? { cls: 'border-white/15 text-zinc-200' }).cls
                  }`}
                >
                  {ORDER_STATUS[o.status]?.text ?? o.status}
                </span>
              </div>
              <div className="font-mono text-[10px] text-zinc-600">訂單編號 {o.id.slice(0, 8).toUpperCase()}</div>

              <div className="flex flex-wrap gap-2">
                {(o.status === 'PENDING' || o.status === 'FAILED') && (
                  <Link
                    href={`/events/${o.eventId}/buy`}
                    className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
                  >
                    前往付款
                  </Link>
                )}
                {o.status === 'SUCCESS' && (
                  <Link
                    href="/my/tickets"
                    className="rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
                  >
                    查看票券
                  </Link>
                )}
                {o.status === 'SUCCESS' && (
                  <button
                    disabled={busyId === o.id}
                    onClick={() => {
                      if (!window.confirm('確定要退款嗎？退款後這筆訂單的票券會立即失效，無法復原。')) return;
                      act(o.id, `/api/orders/${o.id}/mock-refund`, {}, '已退款（模擬），這筆訂單的票券已失效。');
                    }}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    申請退款
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
