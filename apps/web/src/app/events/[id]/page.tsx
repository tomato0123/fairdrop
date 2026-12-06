'use client';

import type { DepositRecord, DepositSettings, EventDepositSummary, MyDepositsResponse } from '@fairdrop/shared';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { DepositTimeline } from '@/components/DepositTimeline';
import type { PendingOrderItem, QueuePublicView } from '@/components/PurchaseWizard';
import { StatusBadge } from '@/components/StatusBadge';
import { Ball, ErrorNotice, Loading, Notice } from '@/components/ui';
import { apiFetch, notifyAuthChanged } from '@/lib/api';
import { fetchDepositSummary, fetchMyDeposits, hasDeposit, mec, resolveDepositSettings } from '@/lib/deposits';
import { formatEventDate, summarizeTicketTypes } from '@/lib/ticket-summary';

interface EventDetail extends Partial<DepositSettings> {
  id: string;
  title: string;
  description: string;
  venue: string;
  eventDate: string;
  allocationMode: 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';
  status: string;
  settingsHash: string;
  requireMeId: boolean;
  organizerId: string;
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

interface LotteryInfo {
  status: string;
  participantsCount: number;
  locked: boolean;
  myRegistered?: boolean;
  myParticipantKey?: string;
  myQualification?: string;
  myQualificationDeadline?: string;
}

export default function EventDetailPage() {
  const params = useParams<{ id: string }>();
  const eventId = params.id;

  const [ev, setEv] = useState<EventDetail | null>(null);
  const [loggedIn, setLoggedIn] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [queueView, setQueueView] = useState<QueuePublicView | null>(null);
  const [activeOrder, setActiveOrder] = useState<PendingOrderItem | null>(null);
  const [lotteryInfo, setLotteryInfo] = useState<LotteryInfo | null>(null);
  const [participantKey, setParticipantKey] = useState<string | null>(null);
  const [ticketId, setTicketId] = useState<string | null>(null);
  const [summary, setSummary] = useState<EventDepositSummary | null>(null);
  const [wallet, setWallet] = useState<MyDepositsResponse | null>(null);
  const [msg, setMsg] = useState<string>('');
  const [err, setErr] = useState<unknown>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function refreshAll() {
    try {
      const detail = await apiFetch<EventDetail>(`/api/events/${eventId}`);
      setEv(detail);
      fetchDepositSummary(eventId).then(setSummary);

      if (detail.allocationMode !== 'FASTPASS') {
        apiFetch<LotteryInfo>(`/api/events/${eventId}/lottery`)
          .then((l) => {
            setLotteryInfo(l);
            if (l.myParticipantKey) setParticipantKey(l.myParticipantKey);
          })
          .catch(() => setLotteryInfo(null));
      }

      try {
        const me = await apiFetch<{ user?: { id: string } }>('/api/auth/me');
        setLoggedIn(true);
        setCurrentUserId(me.user?.id ?? null);
        fetchMyDeposits().then(setWallet);
        const [qs, ordersRes, ticketsRes] = await Promise.all([
          detail.allocationMode !== 'LUCKYDRAW'
            ? apiFetch<{ publicView: QueuePublicView | null }>(`/api/events/${eventId}/queue/status`)
            : Promise.resolve({ publicView: null }),
          apiFetch<{ items: Array<PendingOrderItem & { eventId: string }> }>('/api/orders'),
          apiFetch<{
            items: Array<{ id: string; eventId: string; orderId: string; ticketStatus: string }>;
          }>('/api/tickets'),
        ]);
        setQueueView(qs.publicView);

        // orders are returned newest-first; pick the newest unfinished order for this event
        const eventOrders = ordersRes.items.filter((o) => o.eventId === eventId);
        const unfinished = eventOrders.find((o) => o.status === 'PENDING' || o.status === 'FAILED');
        setActiveOrder(unfinished ?? null);

        const eventTicket = ticketsRes.items.find(
          (t) => t.eventId === eventId && (t.ticketStatus === 'VALID' || t.ticketStatus === 'USED')
        );
        setTicketId(eventTicket?.id ?? null);
      } catch {
        setLoggedIn(false);
        setCurrentUserId(null);
        setQueueView(null);
        setActiveOrder(null);
        setWallet(null);
      }
    } catch (e) {
      setLoadErr(e);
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

  async function handleRegisterLottery() {
    setErr(null);
    setMsg('');
    setBusy(true);
    try {
      const res = await apiFetch<{ participantKey: string; count: number; deposit?: DepositRecord }>(
        `/api/events/${eventId}/lottery/register`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setParticipantKey(res.participantKey);
      notifyAuthChanged();
      setMsg(
        res.deposit
          ? `報名完成，已鎖定 ${mec(res.deposit.amountMec)} 押金。目前共 ${res.count} 人報名，開獎後到公開驗證頁看結果。`
          : `報名完成。目前共 ${res.count} 人報名，開獎後到公開驗證頁看結果。`
      );
      refreshAll();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  if (!ev) {
    return loadErr ? <ErrorNotice error={loadErr} /> : <Loading>正在載入活動…</Loading>;
  }

  const settings = resolveDepositSettings(ev, summary);
  const fastPassOpen = ev.status === 'SALES_OPEN' || ev.status === 'PUBLISHED';
  const sum = summarizeTicketTypes(ev.ticketTypes);
  const demoQuery = typeof window !== 'undefined' && window.location.search.includes('demo=1') ? '?demo=1' : '';
  const hasQueue = queueView && !['CANCELLED', 'EXPIRED', 'ABANDONED'].includes(queueView.status);
  const buyLabel = ticketId
    ? '已購票，查看結果'
    : activeOrder
      ? '座位保留中，前往付款'
      : hasQueue
        ? '繼續購票'
        : '立即購票';
  const myLocked = wallet?.deposits.find((d) => d.eventId === eventId && d.status === 'LOCKED');
  const canBuy = ev.allocationMode !== 'LUCKYDRAW';
  const canDraw = ev.allocationMode !== 'FASTPASS';
  const lotteryClosed = !lotteryInfo || lotteryInfo.locked || Boolean(lotteryInfo.myRegistered);
  const drawIsPrimary = ev.allocationMode === 'LUCKYDRAW';

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/events" className="link-quiet">
          ‹ 所有活動
        </Link>
        {currentUserId && currentUserId === ev.organizerId && (
          <Link href={`/organizer/events/${ev.id}`} className="link">
            管理這場活動
          </Link>
        )}
      </div>

      <div className="grid items-start gap-8 lg:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-8">
          {/* Ticket header */}
          <article className="stub overflow-hidden">
            <div className="space-y-4 p-5 sm:p-7">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={ev.allocationMode} />
                <StatusBadge status={ev.status} />
              </div>
              <h1 className="t-display text-[1.85rem] text-ink sm:text-[2.4rem]">{ev.title}</h1>
              <p className="prose-w text-ink-soft">{ev.description}</p>
            </div>
            <dl className="perf grid gap-x-8 gap-y-4 px-5 py-5 sm:grid-cols-2 sm:px-7">
              <Info label="時間" value={formatEventDate(ev.eventDate)} />
              <Info label="地點" value={ev.venue} />
              <Info
                label="名額"
                value={
                  <>
                    共 <span className="num text-[1.15rem] font-bold">{sum.total}</span> 張
                    {sum.fastPass > 0 && sum.lottery > 0 && (
                      <span className="text-ink-soft">（先到先得 {sum.fastPass}、抽籤 {sum.lottery}）</span>
                    )}
                  </>
                }
              />
              <Info label="資格" value={ev.requireMeId ? '需要 ME ID 驗證，每人一次' : '登入即可'} />
            </dl>
          </article>

          <section className="sheet overflow-hidden" aria-labelledby="zones">
            <h2 id="zones" className="t-title px-5 pt-5 text-xl sm:px-6">
              票區
            </h2>
            <div className="overflow-x-auto">
              <table className="mt-3 w-full min-w-[28rem] text-left">
                <thead className="text-[0.85rem] text-ink-soft">
                  <tr className="border-b border-rule-soft">
                    <th scope="col" className="px-5 py-2 font-semibold sm:px-6">票區</th>
                    <th scope="col" className="px-3 py-2 font-semibold">票價</th>
                    <th scope="col" className="px-3 py-2 font-semibold">張數</th>
                    <th scope="col" className="px-5 py-2 font-semibold sm:px-6">每人限購</th>
                  </tr>
                </thead>
                <tbody>
                  {ev.ticketTypes.map((t) => (
                    <tr key={t.id} className="border-b border-rule-soft last:border-0">
                      <td className="px-5 py-3 font-semibold sm:px-6">{t.name}</td>
                      <td className="num px-3 py-3 text-[1.1rem]">NT$ {Number(t.price).toLocaleString()}</td>
                      <td className="num px-3 py-3 text-[1.1rem]">{t.totalQuantity}</td>
                      <td className="px-5 py-3 sm:px-6">{t.maxPerUser} 張</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="border-t border-rule-soft px-5 py-3 text-[0.85rem] text-ink-soft sm:px-6">
              票價為示範價格。規則已鎖定，指紋 <span className="hash">{ev.settingsHash.slice(0, 16)}…</span>
            </p>
          </section>

          {settings && (
            <DepositTimeline
              settings={settings}
              mode={ev.allocationMode}
              eventDate={ev.eventDate}
              allowTransfer={ev.allowTransfer}
              summary={summary}
            />
          )}
        </div>

        {/* Action stub: one primary action */}
        <aside className="stub p-5 sm:p-6 lg:sticky lg:top-28" aria-label="購票與報名">
          <div className="space-y-5">
            <div>
              <div className="text-[0.85rem] text-ink-soft">票價</div>
              <div className="num text-[2rem] font-bold leading-tight">{sum.priceText}</div>
            </div>

            {!loggedIn ? (
              <div className="space-y-3">
                <p className="text-ink-soft">登入後就可以{canBuy ? '購票' : '報名抽籤'}。</p>
                <Link href="/my/profile" className="btn btn-primary btn-lg w-full" data-testid="login-to-buy">
                  登入
                </Link>
              </div>
            ) : (
              <>
                {canBuy && (
                  <div className="space-y-2">
                    <Link
                      href={`/events/${ev.id}/buy${demoQuery}`}
                      data-testid="buy-now"
                      aria-disabled={!fastPassOpen && !ticketId}
                      tabIndex={!fastPassOpen && !ticketId ? -1 : undefined}
                      className={`btn btn-lg w-full ${drawIsPrimary ? 'btn-secondary' : 'btn-primary'} ${
                        fastPassOpen || ticketId ? '' : 'pointer-events-none'
                      }`}
                    >
                      {fastPassOpen || ticketId ? buyLabel : '尚未開賣'}
                    </Link>
                    <p className="text-[0.85rem] text-ink-soft">
                      {ev.allocationMode === 'HYBRID' ? '先到先得名額：' : ''}依排隊順序分配，選好座位後保留給你付款。
                    </p>
                  </div>
                )}

                {canDraw && (
                  <div className={`space-y-3 ${canBuy ? 'border-t border-rule-soft pt-5' : ''}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">公開抽籤</span>
                      {lotteryInfo && <StatusBadge status={lotteryInfo.status} />}
                    </div>
                    {lotteryInfo && (
                      <p className="text-[0.925rem] text-ink-soft">
                        已有 <span className="num text-[1.1rem] font-bold text-ink">{lotteryInfo.participantsCount}</span> 人報名
                        {lotteryInfo.locked ? '，名單已鎖定。' : '。'}
                      </p>
                    )}

                    {settings && hasDeposit(settings) && !lotteryInfo?.myRegistered && !lotteryInfo?.locked && (
                      <div className="rounded-lg border border-ball/50 bg-ball-soft p-3 text-[0.9rem]" data-testid="lottery-deposit-notice">
                        報名會鎖定 <strong>{mec(settings.depositAmountMec)}</strong> 押金（Demo 模擬），沒中籤自動退回。
                        {wallet && (
                          <div className="mt-1 text-ink-soft">
                            目前模擬餘額 <span className="num text-[1.05rem] font-semibold text-ink" data-testid="demo-balance">{mec(wallet.demoBalanceMec)}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {(lotteryInfo?.myQualification === 'WINNER' || lotteryInfo?.myQualification === 'PROMOTED') && (
                      <div className="space-y-2" data-testid="lottery-won">
                        <Link href={`/events/${ev.id}/buy${demoQuery}`} className="btn btn-primary btn-lg w-full" data-testid="lottery-buy">
                          {lotteryInfo.myQualification === 'PROMOTED' ? '候補遞補成功，前往購票' : '你中籤了，前往購票'}
                        </Link>
                        {lotteryInfo.myQualificationDeadline && (
                          <p className="text-[0.85rem] text-ink-soft">
                            請在 {formatEventDate(lotteryInfo.myQualificationDeadline)} 前完成付款，逾時資格會讓給候補。
                          </p>
                        )}
                      </div>
                    )}
                    {lotteryInfo?.myRegistered ? (
                      <div className="flex items-center gap-3 rounded-lg bg-refund-soft p-3" data-testid="lottery-registered">
                        <Ball n="✓" c="green" size="sm" />
                        <div className="min-w-0 text-[0.9rem]">
                          <div className="font-semibold text-refund">已報名</div>
                          {myLocked && <div className="text-ink-soft">押金 {mec(myLocked.amountMec)} 鎖定中</div>}
                          {participantKey && (
                            <div className="hash">匿名編號 {participantKey.slice(0, 12)}…</div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <button
                        disabled={busy || lotteryClosed}
                        onClick={handleRegisterLottery}
                        data-testid="lottery-register"
                        className={`btn btn-lg w-full ${drawIsPrimary ? 'btn-primary' : 'btn-secondary'}`}
                      >
                        {!lotteryInfo
                          ? '抽籤尚未開放'
                          : lotteryInfo.locked
                            ? '報名已截止'
                            : busy
                              ? '正在報名…'
                              : settings && hasDeposit(settings)
                                ? `報名抽籤並鎖定押金`
                                : '報名抽籤'}
                      </button>
                    )}
                    <Link href={`/verify/lottery/${ev.id}`} className="link inline-block text-[0.925rem]">
                      查看公開開獎結果
                    </Link>
                  </div>
                )}
              </>
            )}

            {msg && <Notice tone="ok">{msg}</Notice>}
            {Boolean(err) && (
              <ErrorNotice
                error={err}
                fallbackNext={canBuy ? { label: '去排隊購票', href: `/events/${ev.id}/buy` } : undefined}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[0.85rem] text-ink-soft">{label}</dt>
      <dd className="mt-0.5 text-ink">{value}</dd>
    </div>
  );
}
