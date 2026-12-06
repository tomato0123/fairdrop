'use client';

import type { DepositSettings, EventDepositSummary, MyDepositsResponse } from '@fairdrop/shared';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  PurchaseWizard,
  type IssuedTicketSummary,
  type PendingOrderItem,
  type QueuePublicView,
} from '@/components/PurchaseWizard';
import { ErrorNotice, Loading, PageHeader, SignInPrompt } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { fetchDepositSummary, fetchMyDeposits, resolveDepositSettings } from '@/lib/deposits';
import { formatEventDate } from '@/lib/ticket-summary';

interface EventDetail extends Partial<DepositSettings> {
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
  const [summary, setSummary] = useState<EventDepositSummary | null>(null);
  const [wallet, setWallet] = useState<MyDepositsResponse | null>(null);
  const [demoTools, setDemoTools] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  async function refresh() {
    try {
      const detail = await apiFetch<EventDetail>(`/api/events/${eventId}`);
      setEv(detail);
      fetchDepositSummary(eventId).then(setSummary);
      try {
        await apiFetch('/api/auth/me');
      } catch {
        setLoggedIn(false);
        return;
      }
      setLoggedIn(true);
      const [qs, ordersRes, ticketsRes, w] = await Promise.all([
        apiFetch<{ publicView: QueuePublicView | null }>(`/api/events/${eventId}/queue/status`),
        apiFetch<{ items: PendingOrderItem[] }>('/api/orders'),
        apiFetch<{ items: TicketItem[] }>('/api/tickets'),
        fetchMyDeposits(),
      ]);
      setQueueView(qs.publicView);
      setWallet(w);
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
      setErr(e);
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
    return err ? <ErrorNotice error={err} /> : <Loading />;
  }

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <PageHeader
        back={{ href: `/events/${ev.id}`, label: '回活動頁' }}
        title={ev.title}
        lead={
          <>
            {formatEventDate(ev.eventDate)}
            <span className="mx-2 text-rule" aria-hidden>
              ｜
            </span>
            {ev.venue}
          </>
        }
      />

      {ev.allocationMode === 'LUCKYDRAW' ? (
        <div className="sheet flex flex-wrap items-center justify-between gap-4 p-6">
          <p>這場活動用公開抽籤分配，請回活動頁報名抽籤。</p>
          <Link href={`/events/${ev.id}`} className="btn btn-primary">
            回活動頁報名
          </Link>
        </div>
      ) : loggedIn === false ? (
        <SignInPrompt what="購票" />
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
          depositSettings={resolveDepositSettings(ev, summary)}
          wallet={wallet}
          onStateChanged={refresh}
        />
      ) : (
        <Loading />
      )}
    </div>
  );
}
