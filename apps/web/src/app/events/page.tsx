'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';
import { formatEventDate, summarizeTicketTypes } from '@/lib/ticket-summary';

interface EventItem {
  id: string;
  title: string;
  description: string;
  venue: string;
  eventDate: string;
  allocationMode: 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';
  status: string;
  ticketTypes: Array<{
    name: string;
    price: string;
    totalQuantity: number;
    fastPassQuota: number;
    lotteryQuota: number;
  }>;
}

export default function EventsPage() {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [mode, setMode] = useState<string>('');
  const [status, setStatus] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (mode) params.set('allocationMode', mode);
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    apiFetch<{ items: EventItem[] }>(`/api/events?${params.toString()}`)
      .then((r) => setEvents(r.items))
      .catch(() => setEvents([]))
      .finally(() => setLoading(false));
  }, [mode, status, search]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">探索活動</h1>
          <p className="text-xs text-zinc-400">依分配模式、狀態或關鍵字篩選可參與活動</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            placeholder="搜尋活動名稱或場地..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="rounded-xl border border-white/15 bg-[#12121c] px-3 py-2 text-sm text-white outline-none focus:border-violet-500"
          />
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value)}
            className="rounded-xl border border-white/15 bg-[#12121c] px-3 py-2 text-sm text-white outline-none"
          >
            <option value="">全部模式</option>
            <option value="FASTPASS">FastPass 先到先得</option>
            <option value="HYBRID">Hybrid 混合分配</option>
            <option value="LUCKYDRAW">LuckyDraw 公平抽籤</option>
          </select>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="rounded-xl border border-white/15 bg-[#12121c] px-3 py-2 text-sm text-white outline-none"
          >
            <option value="">全部狀態</option>
            <option value="SALES_OPEN">售票中</option>
            <option value="REGISTRATION_OPEN">報名中</option>
            <option value="RESULT_PUBLISHED">抽籤結果已公布</option>
            <option value="PUBLISHED">已發布</option>
          </select>
        </div>
      </div>

      {loading ? (
        <div className="text-sm text-zinc-400">搜尋活動中...</div>
      ) : events.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-8 text-center text-sm text-zinc-400">
          找不到符合條件的活動。
        </div>
      ) : (
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {events.map((ev) => {
            const sum = summarizeTicketTypes(ev.ticketTypes);
            return (
              <Link
                key={ev.id}
                href={`/events/${ev.id}`}
                className="flex flex-col justify-between rounded-2xl border border-white/10 bg-[#12121c] p-5 transition hover:border-violet-500/40"
              >
                <div>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <StatusBadge status={ev.allocationMode} />
                    <StatusBadge status={ev.status} />
                  </div>
                  <h2 className="text-lg font-semibold text-white">{ev.title}</h2>
                  <p className="mt-1.5 line-clamp-2 text-xs text-zinc-400">{ev.description}</p>
                </div>
                <div className="mt-4 space-y-1 border-t border-white/10 pt-3 text-xs text-zinc-300">
                  <div>{formatEventDate(ev.eventDate)}</div>
                  <div>{ev.venue}</div>
                  <div className="flex justify-between">
                    <span>{sum.priceText}</span>
                    <span className="text-zinc-400">{sum.zones} 區 · 共 {sum.total} 張</span>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
