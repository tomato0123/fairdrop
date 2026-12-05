'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';

interface OrderItem {
  id: string;
  eventId: string;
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
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-white">我的訂單與 Demo 模擬付款</h1>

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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs text-zinc-300">Order: {o.id}</span>
                <StatusBadge status={o.status} />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-300">
                <span>
                  數量：{o.quantity} 張 · 模擬金額：NT$ {(o.totalAmountCents / 100).toLocaleString()}
                </span>
                <div className="flex gap-3">
                  <Link href={`/events/${o.eventId}`} className="text-violet-400 hover:underline">
                    前往活動頁 →
                  </Link>
                  {o.status === 'SUCCESS' && (
                    <Link href="/my/tickets" className="text-emerald-400 hover:underline">
                      檢視票券 / QR →
                    </Link>
                  )}
                </div>
              </div>
              <div className="text-[11px] text-amber-300">{o.demoNotice}</div>

              <div className="flex flex-wrap gap-2">
                {o.status === 'PENDING' && (
                  <>
                    <button
                      disabled={busyId === o.id}
                      onClick={() =>
                        act(
                          o.id,
                          `/api/orders/${o.id}/mock-payment`,
                          { outcome: 'SUCCESS' },
                          '模擬付款成功，票券已發行！'
                        )
                      }
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      模擬付款成功
                    </button>
                    <button
                      disabled={busyId === o.id}
                      onClick={() =>
                        act(
                          o.id,
                          `/api/orders/${o.id}/mock-payment`,
                          { outcome: 'FAILED' },
                          '已模擬付款失敗（未發票）。'
                        )
                      }
                      className="rounded-lg bg-red-600/80 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
                    >
                      模擬付款失敗
                    </button>
                    <button
                      disabled={busyId === o.id}
                      onClick={() =>
                        act(o.id, `/api/orders/${o.id}/cancel`, {}, '訂單已取消。')
                      }
                      className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10 disabled:opacity-50"
                    >
                      取消訂單
                    </button>
                  </>
                )}
                {o.status === 'SUCCESS' && (
                  <button
                    disabled={busyId === o.id}
                    onClick={() =>
                      act(
                        o.id,
                        `/api/orders/${o.id}/mock-refund`,
                        {},
                        '已完成模擬退款，該訂單之票券已撤銷（REVOKED）。'
                      )
                    }
                    className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    申請 Demo 模擬退款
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
