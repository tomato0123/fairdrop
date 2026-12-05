'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';
import { formatEventDate, summarizeTicketTypes } from '@/lib/ticket-summary';

interface EventItem {
  id: string;
  title: string;
  venue: string;
  eventDate: string;
  allocationMode: string;
  status: string;
  settingsHash: string;
  organizerId: string;
  ticketTypes: Array<{
    name: string;
    price: string;
    totalQuantity: number;
    fastPassQuota: number;
    lotteryQuota: number;
  }>;
}

interface NetworkStatus {
  meIdMode?: 'sdk' | 'demo';
  hubChainId?: string;
  evmChainId?: number;
  realDeploymentCompleted?: boolean;
  registryContractAddress?: string;
  ticket721ContractAddress?: string;
}

export default function OrganizerDashboardPage() {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [me, setMe] = useState<{ user?: { id: string; walletAddress: string } }>({});
  const [net, setNet] = useState<NetworkStatus | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      apiFetch<{ items: EventItem[] }>('/api/events?limit=50').catch(() => ({ items: [] })),
      apiFetch<{ user?: { id: string; walletAddress: string } }>('/api/auth/me').catch(() => ({})),
      apiFetch<NetworkStatus>('/api/blockchain/network-status').catch(() => null),
    ]).then(([evRes, meRes, netRes]) => {
      setEvents(evRes.items);
      setMe(meRes);
      setNet(netRes);
      setLoading(false);
    });
  }, []);

  const totalQuota = events.reduce(
    (s, e) => s + e.ticketTypes.reduce((ts, t) => ts + t.totalQuantity, 0),
    0
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">主辦方管理後台（Organizer Dashboard）</h1>
          <p className="mt-1 text-xs text-zinc-400">
            建立活動、鎖定不可篡改規則 Settings Hash，並管理售票開關與 Commit-Reveal 公平抽籤流程。
          </p>
        </div>
        <Link
          href="/organizer/events/create"
          className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
        >
          ＋ 建立新活動
        </Link>
      </div>

      {!me.user && !loading && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
          <span>
            目前尚未登入錢包帳號。建立新活動、切換活動狀態與執行抽籤需先於「個人中心」完成登入。
          </span>
          <Link
            href="/my/profile"
            className="rounded-lg bg-amber-500/20 px-3 py-1.5 font-medium text-amber-100 hover:bg-amber-500/30"
          >
            {net?.meIdMode === 'demo' ? '前往登入 / 切換示範身分 →' : '前往連接錢包登入 →'}
          </Link>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5">
          <div className="text-xs text-zinc-400">平台活動總數</div>
          <div className="mt-1 text-2xl font-bold text-white">{events.length}</div>
          <div className="mt-1 text-[11px] text-zinc-500">
            我的主辦活動：{me.user ? events.filter((e) => e.organizerId === me.user?.id).length : 0} 場
          </div>
        </div>
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5">
          <div className="text-xs text-zinc-400">累計發行總配額</div>
          <div className="mt-1 text-2xl font-bold text-white">{totalQuota} 張</div>
          <div className="mt-1 text-[11px] text-zinc-500">包含 FastPass 與 LuckyDraw 配額</div>
        </div>
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5">
          <div className="text-xs text-zinc-400">ME Network 測試網狀態（Gate C）</div>
          <div
            className={`mt-1 text-sm font-semibold ${
              net?.realDeploymentCompleted ? 'text-emerald-300' : 'text-amber-300'
            }`}
          >
            {net?.realDeploymentCompleted
              ? '已完成鏈上部署 (VERIFIED-PASS)'
              : '待測試代幣（合約尚未上鏈）'}
          </div>
          {net?.registryContractAddress && (
            <div className="mt-1 truncate font-mono text-[11px] text-zinc-300">
              Registry: {net.registryContractAddress}
            </div>
          )}
          <div className="mt-1 text-[11px] text-zinc-400">
            ME ID 模式：{net?.meIdMode ?? '讀取中'} · Hub {net?.hubChainId ?? 'mechain_400-1'} · EVM Chain {net?.evmChainId ?? 400}
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5">
        <h2 className="mb-4 text-sm font-semibold text-white">活動列表與管理入口</h2>
        {loading ? (
          <div className="py-6 text-center text-xs text-zinc-400">載入活動資料中...</div>
        ) : events.length === 0 ? (
          <div className="py-6 text-center text-xs text-zinc-400">目前尚無活動，請點擊右上方建立新活動。</div>
        ) : (
          <div className="space-y-3 text-xs">
            {events.map((ev) => {
              const sum = summarizeTicketTypes(ev.ticketTypes);
              const isMine = me.user?.id === ev.organizerId;
              return (
                <div
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 p-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-white">{ev.title}</span>
                      <StatusBadge status={ev.allocationMode} />
                      <StatusBadge status={ev.status} />
                      {isMine && (
                        <span className="rounded border border-violet-500/30 bg-violet-500/15 px-2 py-0.5 text-[10px] text-violet-200">
                          我建立的活動
                        </span>
                      )}
                    </div>
                    <div className="text-zinc-400">
                      地點：{ev.venue}
                      {` · ${formatEventDate(ev.eventDate)} · ${sum.zones} 區 ${sum.priceText} · 共 ${sum.total} 張（先到先得 ${sum.fastPass} / 抽籤 ${sum.lottery}）`}
                    </div>
                    <div className="font-mono text-[11px] text-zinc-500">
                      settingsHash: {ev.settingsHash}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/organizer/events/${ev.id}`}
                      className="rounded-lg bg-violet-600/80 px-3 py-1.5 font-medium text-white hover:bg-violet-500"
                    >
                      控制台與抽籤管理
                    </Link>
                    {(ev.allocationMode === 'HYBRID' || ev.allocationMode === 'LUCKYDRAW') && (
                      <Link
                        href={`/verify/lottery/${ev.id}`}
                        className="rounded-lg border border-white/15 px-3 py-1.5 text-zinc-200 hover:bg-white/10"
                      >
                        抽籤驗證頁
                      </Link>
                    )}
                    <Link
                      href={`/events/${ev.id}`}
                      className="rounded-lg border border-white/15 px-3 py-1.5 text-zinc-200 hover:bg-white/10"
                    >
                      購票公開頁
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
