'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  PurchaseWizard,
  type IssuedTicketSummary,
  type PendingOrderItem,
  type QueuePublicView,
} from '@/components/PurchaseWizard';
import { apiFetch } from '@/lib/api';
import { formatEventDate } from '@/lib/ticket-summary';

interface EventDetail {
  id: string;
  title: string;
  venue: string;
  eventDate: string;
  allocationMode: 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';
  status: string;
  paymentTtlSec?: number;
}

interface TicketItem extends IssuedTicketSummary {
  eventId: string;
  ticketStatus: string;
}

export default function BuyTicketsPage() {
  const params = useParams<{ id: string }>();
  const eventId = params.id;

  const [ev, setEv] = useState<EventDetail | null>(null);
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [queueView, setQueueView] = useState<QueuePublicView | null>(null);
  const [activeOrder, setActiveOrder] = useState<PendingOrderItem | null>(null);
  const [tickets, setTickets] = useState<IssuedTicketSummary[]>([]);
  const [demoTools, setDemoTools] = useState(false);
  const [err, setErr] = useState('');

  async function refresh() {
    try {
      const detail = await apiFetch<EventDetail>(`/api/events/${eventId}`);
      setEv(detail);
      try {
        await apiFetch('/api/auth/me');
      } catch {
        setLoggedIn(false);
        return;
      }
      setLoggedIn(true);
      const [qs, ordersRes, ticketsRes] = await Promise.all([
        apiFetch<{ publicView: QueuePublicView | null }>(`/api/events/${eventId}/queue/status`),
        apiFetch<{ items: PendingOrderItem[] }>('/api/orders'),
        apiFetch<{ items: TicketItem[] }>('/api/tickets'),
      ]);
      setQueueView(qs.publicView);
      setActiveOrder(
        ordersRes.items.find((o) => o.eventId === eventId && (o.status === 'PENDING' || o.status === 'FAILED')) ??
          null
      );
      setTickets(
        ticketsRes.items.filter(
          (t) => t.eventId === eventId && (t.ticketStatus === 'VALID' || t.ticketStatus === 'USED')
        )
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    refresh();
    if (new URLSearchParams(window.location.search).get('demo') === '1') {
      apiFetch<{ meIdMode: 'sdk' | 'demo' }>('/api/blockchain/network-status')
        .then((n) => setDemoTools(n.meIdMode === 'demo'))
        .catch(() => setDemoTools(false));
    }
  }, [eventId]);

  if (!ev) {
    return <div className="text-sm text-zinc-400">{err || '載入中…'}</div>;
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div>
        <Link href={`/events/${ev.id}`} className="text-xs text-zinc-400 hover:text-white">
          ← 回活動頁
        </Link>
        <h1 className="mt-2 text-xl font-bold text-white">{ev.title}</h1>
        <p className="mt-1 text-xs text-zinc-400">
          {formatEventDate(ev.eventDate)} · {ev.venue}
        </p>
      </div>

      {ev.allocationMode === 'LUCKYDRAW' ? (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6 text-sm text-zinc-300">
          此活動採抽籤分配，請回活動頁報名抽籤。
        </div>
      ) : loggedIn === false ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-500/30 bg-violet-500/10 p-6 text-sm text-violet-100">
          <span>購票前請先登入（連接錢包並驗證 ME ID）。</span>
          <Link href="/my/profile" className="rounded-lg bg-violet-600 px-4 py-2 font-medium text-white hover:bg-violet-500">
            前往登入 →
          </Link>
        </div>
      ) : loggedIn ? (
        <PurchaseWizard
          eventId={ev.id}
          eventTitle={ev.title}
          salesOpen={ev.status === 'SALES_OPEN' || ev.status === 'PUBLISHED'}
          paymentTtlMin={Math.round((ev.paymentTtlSec ?? 900) / 60)}
          queueView={queueView}
          activeOrder={activeOrder}
          issuedTickets={tickets}
          demoTools={demoTools}
          onStateChanged={refresh}
        />
      ) : (
        <div className="text-sm text-zinc-400">載入中…</div>
      )}
    </div>
  );
}
