'use client';

import type { DepositRecord, DepositSettings, MyDepositsResponse } from '@fairdrop/shared';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { RotatingQr } from '@/components/RotatingQr';
import { ErrorNotice, Loading, Notice, PageHeader, SignInPrompt, Stamp } from '@/components/ui';
import { apiFetch, notifyAuthChanged } from '@/lib/api';
import { DEPOSIT_STATUS, fetchMyDeposits, mec, resolveDepositSettings } from '@/lib/deposits';
import { formatEventDate } from '@/lib/ticket-summary';

interface TicketItem {
  id: string;
  eventId: string;
  eventTitle?: string;
  eventDate?: string;
  venue?: string;
  zoneName?: string;
  seatId?: string;
  orderId: string;
  tokenVersion: number;
  ticketStatus: string;
  transferCount: number;
  maxTransfers: number;
  expiresAtMs: number;
}

interface TransferItem {
  id: string;
  ticketId: string;
  fromUserId: string;
  toUserId: string;
  status: string;
  eventTitle?: string;
  zoneName?: string;
  seatId?: string;
  askPriceCents?: number;
}

interface OrderLite {
  id: string;
  quantity: number;
  totalAmountCents: number;
}

interface EventLite extends Partial<DepositSettings> {
  id: string;
  allowTransfer: boolean;
}

export default function MyTicketsPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [meIdMode, setMeIdMode] = useState<'sdk' | 'demo'>('sdk');
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [faceCents, setFaceCents] = useState<Record<string, number>>({});
  const [events, setEvents] = useState<Record<string, EventLite>>({});
  const [wallet, setWallet] = useState<MyDepositsResponse | null>(null);
  const [openQr, setOpenQr] = useState<Record<string, boolean>>({});
  const [toAddress, setToAddress] = useState('');
  const [askPrice, setAskPrice] = useState('');
  const [transferTargetId, setTransferTargetId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function loadAll() {
    try {
      const [me, net] = await Promise.all([
        apiFetch<{ user: { id: string } }>('/api/auth/me'),
        apiFetch<{ meIdMode: 'sdk' | 'demo' }>('/api/blockchain/network-status').catch(() => ({
          meIdMode: 'sdk' as const,
        })),
      ]);
      setUserId(me.user.id);
      setMeIdMode(net.meIdMode);
      const [tRes, trRes, oRes, w] = await Promise.all([
        apiFetch<{ items: TicketItem[] }>('/api/tickets'),
        apiFetch<{ items: TransferItem[] }>('/api/transfers'),
        apiFetch<{ items: OrderLite[] }>('/api/orders').catch(() => ({ items: [] as OrderLite[] })),
        fetchMyDeposits(),
      ]);
      setTickets(tRes.items);
      setTransfers(trRes.items);
      setWallet(w);
      const face: Record<string, number> = {};
      for (const o of oRes.items) if (o.quantity > 0) face[o.id] = Math.round(o.totalAmountCents / o.quantity);
      setFaceCents(face);
      const ids = [...new Set(tRes.items.map((t) => t.eventId))];
      const evs = await Promise.all(ids.map((id) => apiFetch<EventLite>(`/api/events/${id}`).catch(() => null)));
      const map: Record<string, EventLite> = {};
      for (const e of evs) if (e) map[e.id] = e;
      setEvents(map);
    } catch {
      setUserId(null);
      setTickets([]);
      setTransfers([]);
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function requestTransfer(t: TicketItem) {
    setErr(null);
    setMsg('');
    setBusy(true);
    try {
      const priceCents = askPrice.trim() ? Math.round(Number(askPrice) * 100) : 0;
      await apiFetch(`/api/tickets/${t.id}/transfer`, {
        method: 'POST',
        body: JSON.stringify({ toAddress, askPriceCents: priceCents }),
      });
      setTransferTargetId(null);
      setToAddress('');
      setAskPrice('');
      notifyAuthChanged();
      setMsg('轉讓邀請已送出。對方接受後票才會轉出，你手上的 QR Code 會同時失效。');
      loadAll();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  async function acceptTransfer(transferId: string) {
    setErr(null);
    setMsg('');
    setBusy(true);
    try {
      await apiFetch(`/api/transfers/${transferId}/accept`, { method: 'POST', body: JSON.stringify({}) });
      notifyAuthChanged();
      setMsg('已接受轉讓，票已放進你的票夾；原持有人的舊 QR Code 已失效。');
      loadAll();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  const incomingPending = transfers.filter((tr) => tr.status === 'PENDING' && tr.toUserId === userId);
  const outgoingPending = new Set(
    transfers.filter((tr) => tr.status === 'PENDING' && tr.fromUserId === userId).map((tr) => tr.ticketId)
  );

  function depositFor(eventId: string): DepositRecord | undefined {
    const list = wallet?.deposits.filter((d) => d.eventId === eventId) ?? [];
    return list.find((d) => d.status === 'LOCKED') ?? list[0];
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <PageHeader title="我的票券" lead="入場時打開 QR Code 給工作人員掃描。QR Code 會定時自動換新。" />

      {loaded && !userId && <SignInPrompt what="查看票券" />}
      {!loaded && <Loading />}

      {msg && <Notice tone="ok">{msg}</Notice>}
      {Boolean(err) && <ErrorNotice error={err} />}

      {incomingPending.length > 0 && (
        <section className="sheet space-y-3 p-5" aria-labelledby="incoming">
          <h2 id="incoming" className="t-title text-xl">
            有人轉讓票給你
          </h2>
          {incomingPending.map((tr) => (
            <div key={tr.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-paper p-3">
              <div>
                <div className="font-semibold">{tr.eventTitle ?? '活動票券'}</div>
                <div className="text-[0.9rem] text-ink-soft">
                  {[tr.zoneName, tr.seatId].filter(Boolean).join(' ')}
                  {typeof tr.askPriceCents === 'number' &&
                    (tr.askPriceCents > 0 ? `，對方開價 NT$ ${(tr.askPriceCents / 100).toLocaleString()}（模擬付款）` : '，贈送')}
                </div>
              </div>
              <button onClick={() => acceptTransfer(tr.id)} disabled={busy} className="btn btn-primary" data-testid="transfer-accept">
                接受轉讓
              </button>
            </div>
          ))}
        </section>
      )}

      {userId && loaded && tickets.length === 0 && (
        <div className="sheet p-8 text-center">
          <p className="font-semibold">還沒有票</p>
          <p className="mt-1 text-ink-soft">買到的票和抽中的票都會出現在這裡。</p>
          <Link href="/events" className="btn btn-primary mt-4">
            去看看活動
          </Link>
        </div>
      )}

      <div className="space-y-6">
        {tickets.map((t) => {
          const ev = events[t.eventId];
          const settings = resolveDepositSettings(ev, null);
          const rotation = settings?.qrRotationSec ?? 30;
          const priceCap = settings?.resalePriceCap ?? false;
          const face = faceCents[t.orderId];
          const canTransfer =
            t.ticketStatus === 'VALID' && t.transferCount < t.maxTransfers && !outgoingPending.has(t.id) && ev?.allowTransfer !== false;
          const qrOpen = Boolean(openQr[t.id]);
          const dep = depositFor(t.eventId);
          const askNum = Number(askPrice || 0);
          const overCap = priceCap && face !== undefined && askNum * 100 > face;
          return (
            <article
              key={t.id}
              className="stub grid overflow-hidden md:grid-cols-[1fr_17rem]"
              data-testid="ticket-card"
              data-ticket-id={t.id}
              data-ticket-status={t.ticketStatus}
            >
              <div className="relative min-w-0 space-y-4 p-5 sm:p-6">
                <div>
                  <div className="t-title text-[1.3rem]">{t.eventTitle ?? '活動票券'}</div>
                  <div className="text-[0.925rem] text-ink-soft">
                    {formatEventDate(t.eventDate)}
                    {t.venue ? `，${t.venue}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
                  <div>
                    <div className="text-[0.8rem] text-ink-soft">票區</div>
                    <div className="font-semibold">{t.zoneName ?? '一般票區'}</div>
                  </div>
                  {t.seatId && (
                    <div>
                      <div className="text-[0.8rem] text-ink-soft">座位</div>
                      <div className="num text-[2rem] font-bold leading-none">{t.seatId}</div>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[0.875rem]">
                  {t.ticketStatus === 'VALID' && (
                    <span className="tag" data-tone="ok">
                      可使用
                    </span>
                  )}
                  {t.ticketStatus === 'REVOKED' && (
                    <span className="tag" data-tone="err">
                      已失效
                    </span>
                  )}
                  {dep && (
                    <span
                      className="tag"
                      data-tone={dep.status === 'REFUNDED' ? 'ok' : dep.status === 'FORFEITED' ? 'err' : undefined}
                      data-testid="ticket-deposit-status"
                    >
                      押金 {mec(dep.amountMec)} {DEPOSIT_STATUS[dep.status].text}
                    </span>
                  )}
                  {t.ticketStatus === 'VALID' && (
                    <span className="text-ink-soft">
                      {outgoingPending.has(t.id)
                        ? '轉讓邀請已送出，等對方接受'
                        : ev?.allowTransfer === false
                          ? '這場不能轉讓'
                          : `還可轉讓 ${Math.max(0, t.maxTransfers - t.transferCount)} 次`}
                    </span>
                  )}
                </div>

                {t.ticketStatus === 'USED' && (
                  <Stamp large className="absolute right-5 top-5" testId="ticket-used-stamp">
                    已核銷
                  </Stamp>
                )}

                {t.ticketStatus === 'VALID' && (
                  <div className="flex flex-wrap gap-3 pt-1">
                    <button
                      disabled={!canTransfer}
                      onClick={() => {
                        setTransferTargetId(transferTargetId === t.id ? null : t.id);
                        setAskPrice('');
                        setErr(null);
                      }}
                      aria-expanded={transferTargetId === t.id}
                      className="btn btn-ghost btn-sm"
                      data-testid="ticket-transfer-open"
                    >
                      轉讓給朋友
                    </button>
                  </div>
                )}

                {transferTargetId === t.id && (
                  <form
                    className="space-y-4 rounded-xl border border-rule p-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      requestTransfer(t);
                    }}
                    data-testid="transfer-form"
                  >
                    <div>
                      <label className="field-label" htmlFor={`to-${t.id}`}>
                        對方的錢包地址
                      </label>
                      <input
                        id={`to-${t.id}`}
                        type="text"
                        placeholder="0x…"
                        value={toAddress}
                        onChange={(e) => setToAddress(e.target.value)}
                        className="field hash !text-[0.9rem] !text-ink"
                        data-testid="transfer-to"
                        autoComplete="off"
                      />
                      {meIdMode === 'demo' && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button type="button" onClick={() => setToAddress('0x2222222222222222222222222222222222222222')} className="btn btn-ghost btn-sm">
                            填入 Bob 示範地址
                          </button>
                          <button type="button" onClick={() => setToAddress('0x1111111111111111111111111111111111111111')} className="btn btn-ghost btn-sm">
                            填入 Alice 示範地址
                          </button>
                        </div>
                      )}
                    </div>
                    <div>
                      <label className="field-label" htmlFor={`price-${t.id}`}>
                        轉讓價格（選填，NT$）
                      </label>
                      <input
                        id={`price-${t.id}`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1}
                        placeholder="0，直接贈送"
                        value={askPrice}
                        onChange={(e) => setAskPrice(e.target.value)}
                        className="field max-w-[14rem]"
                        aria-describedby={`price-hint-${t.id}`}
                        aria-invalid={overCap}
                        data-testid="transfer-price"
                      />
                      <p id={`price-hint-${t.id}`} className={`mt-1 text-[0.85rem] ${overCap ? 'font-semibold text-stamp' : 'text-ink-soft'}`} data-testid="transfer-cap-hint">
                        {priceCap
                          ? face !== undefined
                            ? `這場限制轉售不能加價：最高 NT$ ${(face / 100).toLocaleString()}（票面價）。`
                            : '這場限制轉售不能高於票面價。'
                          : '不填就是贈送。付款為模擬。'}
                      </p>
                    </div>
                    {settings && Number(settings.depositAmountMec) > 0 && (
                      <p className="text-[0.85rem] text-ink-soft">
                        對方接受時會鎖定自己的 {mec(settings.depositAmountMec)} 押金，你的押金同時退回。
                      </p>
                    )}
                    <button type="submit" disabled={!toAddress || busy} className="btn btn-primary" data-testid="transfer-submit">
                      送出轉讓邀請
                    </button>
                  </form>
                )}
              </div>

              <div className="perf perf-md-v flex flex-col items-center justify-center gap-3 p-5">
                {t.ticketStatus === 'VALID' ? (
                  qrOpen ? (
                    <>
                      <RotatingQr ticketId={t.id} rotationSec={rotation} showCopy={meIdMode === 'demo'} />
                      <button onClick={() => setOpenQr({ ...openQr, [t.id]: false })} className="link-quiet" data-testid="ticket-hide-qr">
                        收起 QR Code
                      </button>
                    </>
                  ) : (
                    <>
                      <p className="text-center text-[0.9rem] text-ink-soft">到入口時再打開，QR Code 每 {rotation} 秒換新。</p>
                      <button
                        onClick={() => setOpenQr({ ...openQr, [t.id]: true })}
                        className="btn btn-primary btn-lg w-full"
                        data-testid="ticket-show-qr"
                      >
                        顯示入場 QR Code
                      </button>
                    </>
                  )
                ) : (
                  <p className="text-center text-[0.9rem] text-ink-soft">
                    {t.ticketStatus === 'USED' ? '這張票已入場使用。' : '這張票已失效，不能入場。'}
                  </p>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
