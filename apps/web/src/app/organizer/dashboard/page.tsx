'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { Loading, Notice, PageHeader } from '@/components/ui';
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
  const [me, setMe] = useState<{ user?: { id: string } }>({});
  const [net, setNet] = useState<NetworkStatus | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      apiFetch<{ items: EventItem[] }>('/api/events?limit=50').catch(() => ({ items: [] })),
      apiFetch<{ user?: { id: string } }>('/api/auth/me').catch(() => ({})),
      apiFetch<NetworkStatus>('/api/blockchain/network-status').catch(() => null),
    ]).then(([evRes, meRes, netRes]) => {
      setEvents(evRes.items);
      setMe(meRes);
      setNet(netRes);
      setLoading(false);
    });
  }, []);

  const mine = events.filter((e) => e.organizerId === me.user?.id);
  const others = events.filter((e) => e.organizerId !== me.user?.id);
  const totalQuota = mine.reduce((s, e) => s + e.ticketTypes.reduce((ts, t) => ts + t.totalQuantity, 0), 0);

  return (
    <div className="space-y-8">
      <PageHeader
        title="主辦方後台"
        lead="建立活動、開獎、現場驗票與結算押金。活動發布後規則就鎖定，不能偷偷改。"
        actions={
          <Link href="/organizer/events/create" className="btn btn-primary" data-testid="organizer-create">
            建立新活動
          </Link>
        }
      />

      {!me.user && !loading && (
        <Notice
          tone="warn"
          title="還沒有登入"
          action={
            <Link href="/my/profile" className="btn btn-secondary btn-sm">
              {net?.meIdMode === 'demo' ? '用 organizer 登入' : '連接錢包登入'}
            </Link>
          }
        >
          建立活動、開獎與驗票都需要主辦方帳號。
        </Notice>
      )}

      <dl className="sheet grid divide-y divide-rule-soft sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <div className="p-5">
          <dt className="text-[0.85rem] text-ink-soft">我辦的活動</dt>
          <dd className="num text-[2rem] font-bold leading-tight">{mine.length}</dd>
        </div>
        <div className="p-5">
          <dt className="text-[0.85rem] text-ink-soft">我發行的票</dt>
          <dd className="num text-[2rem] font-bold leading-tight">{totalQuota.toLocaleString()}</dd>
        </div>
        <div className="p-5">
          <dt className="text-[0.85rem] text-ink-soft">ME Network 測試網</dt>
          <dd className={`font-semibold ${net?.realDeploymentCompleted ? 'text-refund' : 'text-ball-ink'}`}>
            {net?.realDeploymentCompleted ? '合約已部署' : '合約尚未部署'}
          </dd>
          {net?.registryContractAddress && <dd className="hash truncate">{net.registryContractAddress}</dd>}
        </div>
      </dl>

      {loading ? (
        <Loading />
      ) : (
        <>
          <EventTable title="我的活動" items={mine} empty="還沒有活動。按右上角「建立新活動」開始。" manage />
          {others.length > 0 && <EventTable title="平台上的其他活動" items={others} empty="" />}
        </>
      )}
    </div>
  );
}

function EventTable({ title, items, empty, manage }: { title: string; items: EventItem[]; empty: string; manage?: boolean }) {
  return (
    <section className="space-y-3">
      <h2 className="t-title text-xl">{title}</h2>
      {items.length === 0 ? (
        <div className="sheet p-6 text-ink-soft">{empty}</div>
      ) : (
        <ul className="sheet divide-y divide-rule-soft">
          {items.map((ev) => {
            const sum = summarizeTicketTypes(ev.ticketTypes);
            return (
              <li key={ev.id} className="grid gap-3 p-5 md:grid-cols-[1fr_auto] md:items-center" data-testid="organizer-event-row">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{ev.title}</span>
                    <StatusBadge status={ev.allocationMode} />
                    <StatusBadge status={ev.status} />
                  </div>
                  <div className="text-[0.9rem] text-ink-soft">
                    {formatEventDate(ev.eventDate)}，{ev.venue}
                  </div>
                  <div className="text-[0.9rem] text-ink-soft">
                    {sum.zones} 個票區，{sum.priceText}，共 {sum.total} 張（先到先得 {sum.fastPass}、抽籤 {sum.lottery}）
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {manage && (
                    <Link href={`/organizer/events/${ev.id}`} className="btn btn-primary btn-sm" data-testid="organizer-manage">
                      管理
                    </Link>
                  )}
                  <Link href={`/events/${ev.id}`} className="btn btn-ghost btn-sm">
                    公開頁
                  </Link>
                  {ev.allocationMode !== 'FASTPASS' && (
                    <Link href={`/verify/lottery/${ev.id}`} className="btn btn-ghost btn-sm">
                      開獎驗證
                    </Link>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
