'use client';

import Link from 'next/link';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, notifyAuthChanged } from '@/lib/api';

interface TicketItem {
  id: string;
  eventId: string;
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
  prevTokenVersion: number;
  newTokenVersion?: number;
}

export default function MyTicketsPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [userAddress, setUserAddress] = useState<string>('');
  const [meIdMode, setMeIdMode] = useState<'sdk' | 'demo'>('sdk');
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [activeQr, setActiveQr] = useState<{ ticketId: string; eventId: string; json: string } | null>(
    null
  );
  const [toAddress, setToAddress] = useState('');
  const [transferTargetId, setTransferTargetId] = useState<string | null>(null);
  const [qrInput, setQrInput] = useState('');
  const [scannerEventId, setScannerEventId] = useState('');
  const [scanResult, setScanResult] = useState<string>('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  async function loadAll() {
    try {
      const [me, net] = await Promise.all([
        apiFetch<{ user: { id: string; address: string } }>('/api/auth/me'),
        apiFetch<{ meIdMode: 'sdk' | 'demo' }>('/api/blockchain/network-status').catch(() => ({
          meIdMode: 'sdk' as const,
        })),
      ]);
      setUserId(me.user.id);
      setUserAddress(me.user.address);
      setMeIdMode(net.meIdMode);
      const [tRes, trRes] = await Promise.all([
        apiFetch<{ items: TicketItem[] }>('/api/tickets'),
        apiFetch<{ items: TransferItem[] }>('/api/transfers'),
      ]);
      setTickets(tRes.items);
      setTransfers(trRes.items);
    } catch {
      setUserId(null);
      setUserAddress('');
      setTickets([]);
      setTransfers([]);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function showQr(t: TicketItem) {
    setErr('');
    try {
      const qr = await apiFetch<Record<string, unknown>>(`/api/tickets/${t.id}/qr`);
      const json = JSON.stringify(qr, null, 2);
      setActiveQr({ ticketId: t.id, eventId: t.eventId, json });
      setQrInput(json);
      setScannerEventId(t.eventId);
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
      setMsg('已送出官方轉讓邀請！待受讓人接受轉讓後，舊版 QR Code 將立即失效。');
      loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function acceptTransfer(transferId: string) {
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/transfers/${transferId}/accept`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      notifyAuthChanged();
      setMsg('已接受官方轉讓！票券已轉入您的帳戶，Token Version 已遞增，原持有人舊 QR 已失效。');
      loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function handleVerifyCheckIn() {
    setScanResult('');
    try {
      const qr = JSON.parse(qrInput);
      const res = await apiFetch<{ ok: boolean; result: string }>('/api/check-in/verify', {
        method: 'POST',
        body: JSON.stringify({
          qr,
          scannerEventId,
          scannerId: 'web-gate-scanner-1',
        }),
      });
      setScanResult(JSON.stringify(res, null, 2));
      loadAll();
    } catch (e) {
      setScanResult(e instanceof Error ? e.message : String(e));
    }
  }

  const incomingPending = transfers.filter(
    (tr) => tr.status === 'PENDING' && tr.toUserId === userId
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-white">我的電子票券 & 現場 QR 驗票</h1>
          <p className="text-xs text-zinc-400">
            QR Payload 僅包含 ticketId、隨機 nonce、tokenVersion 與 HMAC 簽章（零個資）。
            {userAddress && (
              <span className="ml-2 font-mono text-emerald-300">目前帳號：{userAddress}</span>
            )}
          </p>
        </div>
      </div>

      {!userId && (
        <div className="rounded-2xl border border-violet-500/30 bg-violet-500/10 p-5 text-sm text-violet-200">
          請先至{' '}
          <Link href="/my/profile" className="font-semibold underline">
            個人中心連接錢包登入
          </Link>{' '}
          以檢視您的票券與官方轉讓紀錄。
        </div>
      )}

      {msg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
          {err}
        </div>
      )}

      {incomingPending.length > 0 && (
        <div className="rounded-2xl border border-sky-500/30 bg-sky-500/10 p-5 space-y-3">
          <h2 className="text-sm font-semibold text-sky-200">待接受的官方票券轉讓</h2>
          {incomingPending.map((tr) => (
            <div
              key={tr.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-black/30 p-3 text-xs"
            >
              <div>
                票券 <span className="font-mono">{tr.ticketId.slice(0, 12)}...</span>（目前版本 v
                {tr.prevTokenVersion}）
              </div>
              <button
                onClick={() => acceptTransfer(tr.id)}
                className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                接受官方轉讓
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-white">持有票券列表（{tickets.length}）</h2>
          {tickets.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6 text-xs text-zinc-400">
              尚無票券。請至活動頁透過 FastPass 或抽籤購票。
            </div>
          ) : (
            tickets.map((t) => (
              <div
                key={t.id}
                className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <StatusBadge status={t.ticketStatus} />
                  <span className="font-mono text-xs text-zinc-400">
                    Version v{t.tokenVersion} · 已轉讓 {t.transferCount}/{t.maxTransfers}
                  </span>
                </div>
                <div className="font-mono text-xs text-zinc-300">Ticket: {t.id}</div>
                <div className="font-mono text-[11px] text-zinc-500">Event: {t.eventId}</div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    onClick={() => showQr(t)}
                    className="rounded-xl bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
                  >
                    產生 / 顯示入場 QR Code
                  </button>
                  <button
                    disabled={t.ticketStatus !== 'VALID' || t.transferCount >= t.maxTransfers}
                    onClick={() =>
                      setTransferTargetId(transferTargetId === t.id ? null : t.id)
                    }
                    className="rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    官方轉讓
                  </button>
                </div>

                {(t.ticketStatus !== 'VALID' || t.transferCount >= t.maxTransfers) && (
                  <div className="text-[11px] text-zinc-400">
                    不可轉讓原因：
                    {t.ticketStatus === 'USED'
                      ? '票券已於現場核銷入場（USED）'
                      : t.ticketStatus === 'REVOKED'
                        ? '票券已撤銷（REVOKED）'
                        : '已達主辦方設定之最大轉讓次數上限'}
                  </div>
                )}

                {transferTargetId === t.id && (
                  <div className="mt-2 space-y-2 rounded-xl bg-black/30 p-3">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="輸入受讓人錢包地址 (0x...)"
                        value={toAddress}
                        onChange={(e) => setToAddress(e.target.value)}
                        className="flex-1 rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 font-mono text-xs text-white"
                      />
                      <button
                        onClick={() => requestTransfer(t.id)}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                      >
                        送出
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
            ))
          )}

          {activeQr && (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-white/15 bg-white p-5 text-zinc-900">
              <QRCodeSVG value={activeQr.json} size={176} />
              <div className="text-xs font-semibold">Ticket: {activeQr.ticketId.slice(0, 14)}...</div>
              <div className="text-[11px] text-zinc-500">已自動帶入右側驗票模擬器</div>
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6 space-y-4 h-fit">
          <h2 className="text-lg font-semibold text-white">現場入口 QR 驗票模擬器</h2>
          <p className="text-xs text-zinc-400">
            模擬現場工作人員掃描 QR Code：第一次核銷回傳 <code>CHECKED_IN</code>，重複掃描回傳{' '}
            <code>ALREADY_CHECKED_IN</code>，轉讓後掃舊碼回傳 <code>STALE_TRANSFERRED_TOKEN</code>。
          </p>
          <input
            type="text"
            placeholder="輸入活動 Event ID..."
            value={scannerEventId}
            onChange={(e) => setScannerEventId(e.target.value)}
            className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 font-mono text-xs text-white"
          />
          <textarea
            rows={6}
            placeholder='貼上 QR JSON Payload ({"ticketId":...})'
            value={qrInput}
            onChange={(e) => setQrInput(e.target.value)}
            className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 font-mono text-xs text-white"
          />
          <button
            onClick={handleVerifyCheckIn}
            className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500"
          >
            執行原子驗票核銷（Check-in）
          </button>
          {scanResult && (
            <pre className="overflow-x-auto rounded-xl bg-black/40 p-3 font-mono text-xs text-emerald-300">
              {scanResult}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
