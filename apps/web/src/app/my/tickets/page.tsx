'use client';

import Link from 'next/link';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { apiFetch, notifyAuthChanged } from '@/lib/api';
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
}

const TICKET_STATUS: Record<string, { text: string; cls: string }> = {
  VALID: { text: '可使用', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200' },
  USED: { text: '已入場', cls: 'border-blue-500/40 bg-blue-500/15 text-blue-200' },
  REVOKED: { text: '已失效', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200' },
};

export default function MyTicketsPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [meIdMode, setMeIdMode] = useState<'sdk' | 'demo'>('sdk');
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [qrByTicket, setQrByTicket] = useState<Record<string, string>>({});
  const [toAddress, setToAddress] = useState('');
  const [transferTargetId, setTransferTargetId] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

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
      const [tRes, trRes] = await Promise.all([
        apiFetch<{ items: TicketItem[] }>('/api/tickets'),
        apiFetch<{ items: TransferItem[] }>('/api/transfers'),
      ]);
      setTickets(tRes.items);
      setTransfers(trRes.items);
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

  async function toggleQr(t: TicketItem) {
    setErr('');
    if (qrByTicket[t.id]) {
      const next = { ...qrByTicket };
      delete next[t.id];
      setQrByTicket(next);
      return;
    }
    try {
      const qr = await apiFetch<Record<string, unknown>>(`/api/tickets/${t.id}/qr`);
      setQrByTicket({ ...qrByTicket, [t.id]: JSON.stringify(qr) });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function requestTransfer(ticketId: string) {
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/tickets/${ticketId}/transfer`, {
        method: 'POST',
        body: JSON.stringify({ toAddress }),
      });
      setTransferTargetId(null);
      setToAddress('');
      notifyAuthChanged();
      setMsg('已送出轉讓邀請。對方接受後票券才會轉出，您手上的 QR Code 同時失效。');
      loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function acceptTransfer(transferId: string) {
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/transfers/${transferId}/accept`, { method: 'POST', body: JSON.stringify({}) });
      notifyAuthChanged();
      setMsg('已接受轉讓，票券已加入您的票夾；原持有人的舊 QR Code 已失效。');
      loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  function copyQr(ticketId: string) {
    navigator.clipboard?.writeText(qrByTicket[ticketId] ?? '');
    setCopied(ticketId);
    setTimeout(() => setCopied(''), 1500);
  }

  const incomingPending = transfers.filter((tr) => tr.status === 'PENDING' && tr.toUserId === userId);
  const outgoingPending = new Set(
    transfers.filter((tr) => tr.status === 'PENDING' && tr.fromUserId === userId).map((tr) => tr.ticketId)
  );

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">我的票券</h1>
        <p className="mt-1 text-xs text-zinc-400">入場時出示 QR Code。QR Code 只包含票券編號與防偽簽章，不含任何個人資料。</p>
      </div>

      {loaded && !userId && (
        <div className="rounded-2xl border border-violet-500/30 bg-violet-500/10 p-5 text-sm text-violet-200">
          請先{' '}
          <Link href="/my/profile" className="font-semibold underline">
            登入
          </Link>{' '}
          以查看您的票券。
        </div>
      )}

      {msg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">{msg}</div>
      )}
      {err && <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">{err}</div>}

      {incomingPending.length > 0 && (
        <div className="space-y-3 rounded-2xl border border-sky-500/30 bg-sky-500/10 p-5">
          <h2 className="text-sm font-semibold text-sky-200">有人轉讓票券給您</h2>
          {incomingPending.map((tr) => (
            <div key={tr.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-black/30 p-3 text-sm">
              <div className="text-zinc-200">
                {tr.eventTitle ?? '活動票券'}
                <span className="ml-2 text-xs text-zinc-400">{[tr.zoneName, tr.seatId].filter(Boolean).join(' ')}</span>
              </div>
              <button
                onClick={() => acceptTransfer(tr.id)}
                className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
              >
                接受轉讓
              </button>
            </div>
          ))}
        </div>
      )}

      {userId && tickets.length === 0 && (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-8 text-center text-sm text-zinc-400">
          目前沒有票券。
          <Link href="/events" className="ml-1 text-violet-300 underline">
            去看看活動
          </Link>
        </div>
      )}

      <div className="space-y-4">
        {tickets.map((t) => {
          const st = TICKET_STATUS[t.ticketStatus] ?? { text: t.ticketStatus, cls: 'border-white/15 text-zinc-200' };
          const canTransfer = t.ticketStatus === 'VALID' && t.transferCount < t.maxTransfers && !outgoingPending.has(t.id);
          const qr = qrByTicket[t.id];
          return (
            <div key={t.id} className="overflow-hidden rounded-2xl border border-white/10 bg-[#12121c]">
              <div className="flex flex-wrap items-start justify-between gap-3 p-5">
                <div className="space-y-1">
                  <div className="text-base font-semibold text-white">{t.eventTitle ?? '活動票券'}</div>
                  <div className="text-xs text-zinc-400">
                    {formatEventDate(t.eventDate)}
                    {t.venue ? ` · ${t.venue}` : ''}
                  </div>
                  <div className="pt-1 text-sm text-zinc-200">
                    {t.zoneName ?? '一般票區'}
                    {t.seatId && <span className="ml-2 font-mono font-semibold text-white">{t.seatId}</span>}
                  </div>
                </div>
                <span className={`rounded-full border px-3 py-1 text-xs font-medium ${st.cls}`}>{st.text}</span>
              </div>

              <div className="flex flex-wrap gap-2 border-t border-white/10 px-5 py-3">
                <button
                  disabled={t.ticketStatus !== 'VALID'}
                  onClick={() => toggleQr(t)}
                  className="rounded-xl bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
                >
                  {qr ? '收起 QR Code' : '顯示入場 QR Code'}
                </button>
                <button
                  disabled={!canTransfer}
                  onClick={() => setTransferTargetId(transferTargetId === t.id ? null : t.id)}
                  className="rounded-xl border border-white/15 px-4 py-2 text-xs text-zinc-200 hover:bg-white/10 disabled:opacity-40"
                >
                  轉讓給朋友
                </button>
                <span className="self-center text-[11px] text-zinc-500">
                  {outgoingPending.has(t.id)
                    ? '轉讓邀請已送出，等待對方接受'
                    : t.ticketStatus === 'VALID'
                      ? `還可轉讓 ${Math.max(0, t.maxTransfers - t.transferCount)} 次`
                      : ''}
                </span>
              </div>

              {qr && (
                <div className="flex flex-col items-center gap-2 border-t border-white/10 bg-white p-5 text-zinc-900">
                  <QRCodeSVG value={qr} size={184} />
                  <div className="text-xs text-zinc-500">入場時出示此 QR Code；票券轉讓後舊碼會失效</div>
                  {meIdMode === 'demo' && (
                    <button onClick={() => copyQr(t.id)} className="text-[11px] text-violet-600 underline">
                      {copied === t.id ? '已複製' : '複製 QR 內容（示範：貼到主辦方驗票頁）'}
                    </button>
                  )}
                </div>
              )}

              {transferTargetId === t.id && (
                <div className="space-y-2 border-t border-white/10 bg-black/30 p-4">
                  <div className="text-xs text-zinc-400">輸入對方的錢包地址。對方接受後票券才會轉出。</div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="0x..."
                      value={toAddress}
                      onChange={(e) => setToAddress(e.target.value)}
                      className="flex-1 rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-xs text-white"
                    />
                    <button
                      disabled={!toAddress}
                      onClick={() => requestTransfer(t.id)}
                      className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                    >
                      送出邀請
                    </button>
                  </div>
                  {meIdMode === 'demo' && (
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setToAddress('0x2222222222222222222222222222222222222222')}
                        className="rounded bg-amber-500/20 px-2 py-0.5 text-amber-200 hover:bg-amber-500/30"
                      >
                        填入 Bob 示範地址
                      </button>
                      <button
                        type="button"
                        onClick={() => setToAddress('0x1111111111111111111111111111111111111111')}
                        className="rounded bg-amber-500/20 px-2 py-0.5 text-amber-200 hover:bg-amber-500/30"
                      >
                        填入 Alice 示範地址
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
