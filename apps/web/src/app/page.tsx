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
  requireMeId: boolean;
  ticketTypes: Array<{
    name: string;
    price: string;
    totalQuantity: number;
    fastPassQuota: number;
    lotteryQuota: number;
  }>;
}

export default function HomePage() {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ items: EventItem[] }>('/api/events')
      .then((res) => setEvents(res.items))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-10">
      <section className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-violet-950/70 via-[#12121e] to-blue-950/50 p-8 shadow-2xl">
        <div className="max-w-3xl space-y-5">
          <div className="inline-flex items-center gap-2 rounded-full border border-violet-400/30 bg-violet-500/15 px-3 py-1 text-xs font-medium text-violet-200">
            FairDrop — Fair Chances. Verifiable Results.
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
            公平參與、結果可驗證的活動票券平台
          </h1>
          <p className="text-sm leading-relaxed text-zinc-300">
            結合 Meta Earth（ME ID）一人一次資格驗證、後端原子防超賣排隊、Commit-Reveal + drand
            可重算公平抽籤、與防偽 QR Code 核銷流程，讓每一張票的產生與分配都公開透明。
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link
              href="/events"
              className="rounded-xl bg-violet-600 px-5 py-2.5 text-sm font-medium text-white shadow-lg shadow-violet-600/25 hover:bg-violet-500"
            >
              瀏覽所有活動
            </Link>
            <Link
              href="/my/profile"
              className="rounded-xl border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-medium text-zinc-100 hover:bg-white/10"
            >
              連接錢包 / 驗證 ME ID
            </Link>
            <Link
              href="/organizer/events/create"
              className="rounded-xl border border-violet-400/30 bg-violet-500/10 px-5 py-2.5 text-sm font-medium text-violet-200 hover:bg-violet-500/20"
            >
              主辦方建立活動
            </Link>
          </div>
        </div>

        <div className="mt-8 grid gap-3 border-t border-white/10 pt-6 text-xs text-zinc-300 sm:grid-cols-4">
          <div className="rounded-xl bg-black/25 p-3">
            <div className="font-semibold text-white">1. ME ID 一人一次</div>
            <div className="mt-1 text-zinc-400">主／子帳戶歸一化與活動專用識別碼，降低多帳號囤票</div>
          </div>
          <div className="rounded-xl bg-black/25 p-3">
            <div className="font-semibold text-white">2. 原子防超賣佇列</div>
            <div className="mt-1 text-zinc-400">後端單調序號與 HMAC 排隊 Token，確保零超賣</div>
          </div>
          <div className="rounded-xl bg-black/25 p-3">
            <div className="font-semibold text-white">3. 可驗證公平抽籤</div>
            <div className="mt-1 text-zinc-400">Commit-Reveal + drand BLS + Merkle Proof 獨立重算</div>
          </div>
          <div className="rounded-xl bg-black/25 p-3">
            <div className="font-semibold text-white">4. 防偽 QR 與官方轉讓</div>
            <div className="mt-1 text-zinc-400">原子核銷防重掃，兩步驟官方轉讓使舊碼立即失效</div>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold text-white">精選活動</h2>
          <Link href="/events" className="text-sm text-violet-400 hover:text-violet-300">
            查看全部 →
          </Link>
        </div>

        {loading && <div className="text-sm text-zinc-400">載入活動中...</div>}

        {error && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
            無法連線至後端 API（{error}）。請確認已啟動後端服務（Port 4000）。
          </div>
        )}

        <div className="grid gap-5 md:grid-cols-3">
          {events.map((ev) => {
            const sum = summarizeTicketTypes(ev.ticketTypes);
            return (
              <div
                key={ev.id}
                className="flex flex-col justify-between rounded-2xl border border-white/10 bg-[#12121c] p-5 transition hover:border-violet-500/40"
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <StatusBadge status={ev.allocationMode} />
                    <StatusBadge status={ev.status} />
                  </div>
                  <h3 className="text-lg font-semibold text-white">{ev.title}</h3>
                  <p className="line-clamp-2 text-xs leading-relaxed text-zinc-400">
                    {ev.description}
                  </p>
                  <div className="space-y-1.5 rounded-xl bg-black/25 p-3 text-xs text-zinc-300">
                    <div>時間：{formatEventDate(ev.eventDate)}</div>
                    <div>地點：{ev.venue}</div>
                    <div>
                      票價：<span className="font-semibold text-white">{sum.priceText}</span>（示範價格）
                    </div>
                    <div>
                      共 {sum.total} 張（先到先得 {sum.fastPass} / 抽籤 {sum.lottery}）
                    </div>
                  </div>
                </div>

                <div className="mt-5 flex gap-2">
                  <Link
                    href={`/events/${ev.id}`}
                    className="flex-1 rounded-xl bg-violet-600/90 py-2 text-center text-xs font-medium text-white hover:bg-violet-500"
                  >
                    進入活動購票 / 報名
                  </Link>
                  {ev.allocationMode !== 'FASTPASS' && (
                    <Link
                      href={`/verify/lottery/${ev.id}`}
                      className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                    >
                      公開驗證
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
