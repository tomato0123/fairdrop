'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ErrorNotice, Loading, Notice, PageHeader, SignInPrompt } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { formatEventDate } from '@/lib/ticket-summary';

const ORDER_STATUS: Record<string, { text: string; tone?: 'ok' | 'warn' | 'err' | 'info' }> = {
  PENDING: { text: '待付款', tone: 'warn' },
  SUCCESS: { text: '已付款', tone: 'ok' },
  FAILED: { text: '付款沒有成功', tone: 'err' },
  CANCELLED: { text: '已取消' },
  EXPIRED: { text: '逾時未付款' },
  REFUNDED: { text: '已退款' },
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
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState<unknown>(null);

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
    setErr(null);
    setMsg('');
    setBusyId(orderId);
    try {
      await apiFetch(path, { method: 'POST', body: JSON.stringify(body) });
      setMsg(label);
      await load();
    } catch (e) {
      setErr(e);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <PageHeader title="我的訂單" lead="示範環境的付款與退款都是模擬的，不會產生真實金流。" />

      {loggedIn === null && <Loading />}
      {loggedIn === false && <SignInPrompt what="查看訂單" />}
      {msg && <Notice tone="ok">{msg}</Notice>}
      {Boolean(err) && <ErrorNotice error={err} />}

      {loggedIn && orders.length === 0 && (
        <div className="sheet p-8 text-center">
          <p className="font-semibold">還沒有訂單</p>
          <Link href="/events" className="btn btn-primary mt-4">
            去看看活動
          </Link>
        </div>
      )}

      {loggedIn && orders.length > 0 && (
        <ul className="sheet divide-y divide-rule-soft">
          {orders.map((o) => {
            const st = ORDER_STATUS[o.status] ?? { text: o.status };
            return (
              <li key={o.id} className="grid gap-4 p-5 sm:grid-cols-[1fr_auto] sm:items-center sm:p-6" data-testid="order-row" data-status={o.status}>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{o.eventTitle ?? '活動訂單'}</span>
                    <span className="tag" data-tone={st.tone}>
                      {st.text}
                    </span>
                  </div>
                  <div className="text-[0.9rem] text-ink-soft">{formatEventDate(o.eventDate)}</div>
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <span>{o.zoneName ?? '一般票區'}</span>
                    {o.seatIds && o.seatIds.length > 0 && <span className="num text-[1.15rem] font-bold">{o.seatIds.join('、')}</span>}
                    <span className="text-ink-soft">
                      {o.quantity} 張，<span className="num text-[1.05rem] text-ink">NT$ {(o.totalAmountCents / 100).toLocaleString()}</span>
                    </span>
                  </div>
                  <div className="text-[0.8rem] text-ink-faint">訂單編號 {o.id.slice(0, 8).toUpperCase()}</div>
                </div>

                <div className="flex flex-wrap gap-2 sm:justify-end">
                  {(o.status === 'PENDING' || o.status === 'FAILED') && (
                    <Link href={`/events/${o.eventId}/buy`} className="btn btn-primary">
                      前往付款
                    </Link>
                  )}
                  {o.status === 'SUCCESS' && (
                    <Link href="/my/tickets" className="btn btn-secondary">
                      查看票券
                    </Link>
                  )}
                  {o.status === 'SUCCESS' && (
                    <button
                      disabled={busyId === o.id}
                      onClick={() => {
                        if (!window.confirm('確定要退款嗎？退款後這筆訂單的票會立即失效，無法復原。')) return;
                        act(o.id, `/api/orders/${o.id}/mock-refund`, {}, '已退款（模擬），這筆訂單的票已失效。');
                      }}
                      className="btn btn-danger"
                    >
                      申請退款
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
