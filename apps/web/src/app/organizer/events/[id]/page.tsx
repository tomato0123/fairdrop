'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';

interface EventDetail {
  id: string;
  title: string;
  description: string;
  venue: string;
  eventDate: string;
  allocationMode: 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';
  status: string;
  settingsHash: string;
  organizerId: string;
  timeoutPolicy: string;
  allowTransfer: boolean;
  maxTransfers: number;
  ticketTypes: Array<{
    id: string;
    name: string;
    price: string;
    totalQuantity: number;
    fastPassQuota: number;
    lotteryQuota: number;
  }>;
}

interface EventStats {
  eventId: string;
  status: string;
  allocationMode: string;
  totalCapacity: number;
  settingsHash: string;
  ordersTotal: number;
  paidOrders: number;
  pendingOrders: number;
  refundedOrders: number;
  ticketsIssued: number;
  validTickets: number;
  usedTickets: number;
  revokedTickets: number;
}

interface LotteryRunState {
  eventId: string;
  seedCommitment: string;
  winnerQuota: number;
  waitlistQuota: number;
  expectedBeaconRound: number;
  participantsCount: number;
  locked: boolean;
  participantMerkleRoot?: string;
  status: string;
}

const CHECKIN_RESULT: Record<string, { text: string; ok: boolean }> = {
  CHECKED_IN: { text: '驗票成功，可以入場', ok: true },
  ALREADY_CHECKED_IN: { text: '此票已入場過，請勿重複放行', ok: false },
  STALE_TRANSFERRED_TOKEN: { text: '此 QR Code 已因轉讓失效（舊票）', ok: false },
  INVALID_SIGNATURE: { text: 'QR Code 簽章不正確，疑似偽造', ok: false },
  WRONG_EVENT_SCANNER: { text: '這張票不是本場活動的票', ok: false },
  TICKET_REVOKED: { text: '此票已被撤銷', ok: false },
  TICKET_EXPIRED: { text: '此票已過期', ok: false },
  TICKET_NOT_FOUND: { text: '查無此票', ok: false },
};

const SEED_STORAGE_PREFIX = 'fairdrop:lottery-seed:';

function generateSecretSeed(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['PUBLISHED', 'CANCELLED'],
  PUBLISHED: ['UPCOMING', 'REGISTRATION_OPEN', 'SALES_OPEN', 'CANCELLED'],
  UPCOMING: ['REGISTRATION_OPEN', 'SALES_OPEN', 'CANCELLED'],
  REGISTRATION_OPEN: ['REGISTRATION_CLOSED', 'SALES_OPEN', 'CANCELLED'],
  SALES_OPEN: ['SOLD_OUT', 'COMPLETED', 'REGISTRATION_CLOSED', 'CANCELLED'],
  REGISTRATION_CLOSED: ['DRAWING', 'PAYMENT_OPEN', 'COMPLETED', 'CANCELLED'],
  DRAWING: ['RESULT_PUBLISHED', 'CANCELLED'],
  RESULT_PUBLISHED: ['PAYMENT_OPEN', 'COMPLETED', 'CANCELLED'],
  PAYMENT_OPEN: ['SOLD_OUT', 'COMPLETED', 'CANCELLED'],
  SOLD_OUT: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

const STATUS_LABELS: Record<string, string> = {
  PUBLISHED: '發布 (PUBLISHED)',
  UPCOMING: '即將開始 (UPCOMING)',
  REGISTRATION_OPEN: '開放抽籤報名 (REGISTRATION_OPEN)',
  SALES_OPEN: '開放售票 (SALES_OPEN)',
  REGISTRATION_CLOSED: '截止報名 (REGISTRATION_CLOSED)',
  DRAWING: '進入抽籤 (DRAWING)',
  RESULT_PUBLISHED: '公布結果 (RESULT_PUBLISHED)',
  PAYMENT_OPEN: '開放中獎付款 (PAYMENT_OPEN)',
  SOLD_OUT: '標記售罄 (SOLD_OUT)',
  COMPLETED: '活動結束 (COMPLETED)',
  CANCELLED: '取消活動 (CANCELLED)',
};

export default function OrganizerEventManagePage() {
  const params = useParams<{ id: string }>();
  const eventId = params.id;

  const [ev, setEv] = useState<EventDetail | null>(null);
  const [stats, setStats] = useState<EventStats | null>(null);
  const [lottery, setLottery] = useState<LotteryRunState | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  const [secretSeed, setSecretSeed] = useState('');
  const [winnerQuota, setWinnerQuota] = useState(10);
  const [waitlistQuota, setWaitlistQuota] = useState(5);
  const [beaconRound, setBeaconRound] = useState(25000000);
  const [revealSeed, setRevealSeed] = useState('');

  const [qrInput, setQrInput] = useState('');
  const [checkIn, setCheckIn] = useState<{ text: string; ok: boolean } | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [evData, statsData, meData] = await Promise.all([
        apiFetch<EventDetail>(`/api/events/${eventId}`),
        apiFetch<EventStats>(`/api/events/${eventId}/statistics`),
        apiFetch<{ user?: { id: string } }>('/api/auth/me').catch(() => ({ user: undefined })),
      ]);
      setEv(evData);
      setStats(statsData);
      setCurrentUserId(meData.user?.id ?? null);
      const lotteryQ = evData.ticketTypes[0]?.lotteryQuota ?? 10;
      setWinnerQuota(lotteryQ > 0 ? lotteryQ : 1);

      try {
        const lot = await apiFetch<LotteryRunState>(`/api/events/${eventId}/lottery`);
        setLottery(lot);
      } catch {
        setLottery(null);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    refresh();
    // Secret seed never leaves this browser until reveal: generate a fresh one, or restore the one saved at init.
    const saved = window.localStorage.getItem(SEED_STORAGE_PREFIX + eventId);
    setSecretSeed(generateSecretSeed());
    setRevealSeed(saved ?? '');
  }, [eventId]);

  async function loadDemoSeed() {
    setErr('');
    try {
      const res = await apiFetch<{ secretSeed: string }>(`/api/events/${eventId}/lottery/demo-seed`);
      setRevealSeed(res.secretSeed);
      setMsg('已載入示範活動預先承諾的 Secret Seed（僅 Demo 模式提供）。');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  const isOrganizer = Boolean(currentUserId && ev && currentUserId === ev.organizerId);

  async function handleStatusTransition(status: string) {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/events/${eventId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setMsg(`活動狀態已更新為 ${status}，並已寫入稽核紀錄。`);
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleInitLottery(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await apiFetch<{ seedCommitment: string }>(`/api/events/${eventId}/lottery/init`, {
        method: 'POST',
        body: JSON.stringify({
          secretSeed,
          winnerQuota: Number(winnerQuota),
          waitlistQuota: Number(waitlistQuota),
          expectedBeaconRound: Number(beaconRound),
        }),
      });
      window.localStorage.setItem(SEED_STORAGE_PREFIX + eventId, secretSeed);
      setRevealSeed(secretSeed);
      setMsg(`已建立 Seed Commitment：${res.seedCommitment.slice(0, 22)}... Secret Seed 已存在本瀏覽器，請另外備份以便開獎時揭露。`);
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleLockParticipants() {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await apiFetch<{ participantMerkleRoot: string; participantsCount: number }>(
        `/api/events/${eventId}/lottery/lock`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setMsg(`已鎖定 ${res.participantsCount} 位參與者名單，Merkle Root：${res.participantMerkleRoot.slice(0, 22)}...`);
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleExecuteLottery() {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await apiFetch<{ status: string; winnerCount: number; resultMerkleRoot: string }>(
        `/api/events/${eventId}/lottery/execute`,
        {
          method: 'POST',
          body: JSON.stringify({
            revealedSeed: revealSeed,
            useSignedTestBeacon: true,
          }),
        }
      );
      setMsg(
        res.status === 'COMPLETED'
          ? `公平抽籤已執行（中籤數：${res.winnerCount}），結果已不可修改。`
          : `揭露的 Secret Seed 與先前公開的 Commitment 不符，本次抽籤已依規則作廢（${res.status}）。`
      );
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckIn() {
    setCheckIn(null);
    try {
      const qr = JSON.parse(qrInput);
      const res = await apiFetch<{ ok: boolean; result: string }>('/api/check-in/verify', {
        method: 'POST',
        body: JSON.stringify({ qr, scannerEventId: eventId, scannerId: 'organizer-web-gate' }),
      });
      setCheckIn(CHECKIN_RESULT[res.result] ?? { text: `驗票未通過（${res.result}）`, ok: res.ok });
      await refresh();
    } catch (e) {
      setCheckIn({
        text: e instanceof SyntaxError ? 'QR 內容格式不正確' : e instanceof Error ? e.message : String(e),
        ok: false,
      });
    }
  }

  if (!ev) {
    return (
      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6 text-sm text-zinc-300">
        {err ? `載入失敗：${err}` : '載入活動控制台...'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-white">{ev.title} · 控制台</h1>
            <StatusBadge status={ev.allocationMode} />
            <StatusBadge status={ev.status} />
          </div>
          <p className="mt-1 font-mono text-xs text-zinc-400">
            Settings Hash：{ev.settingsHash}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Link
            href="/organizer/dashboard"
            className="rounded-xl border border-white/15 px-3 py-2 text-zinc-200 hover:bg-white/10"
          >
            ← 返回後台列表
          </Link>
          <Link
            href={`/events/${ev.id}`}
            className="rounded-xl border border-white/15 px-3 py-2 text-zinc-200 hover:bg-white/10"
          >
            前往公開購票頁 →
          </Link>
          {(ev.allocationMode === 'HYBRID' || ev.allocationMode === 'LUCKYDRAW') && (
            <Link
              href={`/verify/lottery/${ev.id}`}
              className="rounded-xl bg-emerald-600/80 px-3 py-2 font-medium text-white hover:bg-emerald-500"
            >
              抽籤驗證頁 →
            </Link>
          )}
        </div>
      </div>

      {!currentUserId && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
          目前尚未登入，請先至 <Link href="/my/profile" className="underline">我的帳戶</Link> 登入主辦方身分後再操作。
        </div>
      )}

      {currentUserId && !isOrganizer && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
          您目前登入的帳號（<span className="font-mono">{currentUserId}</span>）並非此活動建立者（
          <span className="font-mono">{ev.organizerId}</span>）。狀態切換與抽籤操作僅限原主辦方帳號（示範活動請切換為「主辦方」示範帳號）。
        </div>
      )}

      {msg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
          操作失敗：{err}
        </div>
      )}

      {/* 即時售票與核銷統計 */}
      {stats && (
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-white/10 bg-[#12121c] p-4">
            <div className="text-xs text-zinc-400">訂單 / 已模擬付款</div>
            <div className="mt-1 text-xl font-bold text-white">
              {stats.ordersTotal} / <span className="text-emerald-300">{stats.paidOrders}</span>
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">
              待付款 {stats.pendingOrders} · 已退款 {stats.refundedOrders}
            </div>
          </div>
          <div className="rounded-2xl border border-white/10 bg-[#12121c] p-4">
            <div className="text-xs text-zinc-400">已核發票券 / 有效中</div>
            <div className="mt-1 text-xl font-bold text-white">
              {stats.ticketsIssued} / <span className="text-violet-300">{stats.validTickets}</span>
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">總容量 {stats.totalCapacity} 張</div>
          </div>
          <div className="rounded-2xl border border-white/10 bg-[#12121c] p-4">
            <div className="text-xs text-zinc-400">現場已核銷入場</div>
            <div className="mt-1 text-xl font-bold text-blue-300">{stats.usedTickets} 張</div>
            <div className="mt-1 text-[11px] text-zinc-500">已撤銷 {stats.revokedTickets} 張</div>
          </div>
          <div className="rounded-2xl border border-white/10 bg-[#12121c] p-4">
            <div className="text-xs text-zinc-400">轉讓與逾時規則</div>
            <div className="mt-1 text-xs font-semibold text-white">
              {ev.allowTransfer ? `官方實名轉讓（上限 ${ev.maxTransfers} 次）` : '禁止轉讓'}
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">逾時策略：{ev.timeoutPolicy}</div>
          </div>
        </div>
      )}

      {/* 活動生命週期狀態切換 */}
      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3">
        <h2 className="text-sm font-semibold text-white">活動生命週期狀態控制（Status Transitions）</h2>
        <p className="text-xs text-zinc-400">
          系統會驗證目前狀態並寫入 Audit Logs。FastPass / Hybrid 售票需為 <code className="text-emerald-300">SALES_OPEN</code>，LuckyDraw 需為{' '}
          <code className="text-violet-300">REGISTRATION_OPEN</code>。
        </p>
        <div className="flex flex-wrap gap-2">
          {(ALLOWED_TRANSITIONS[ev.status] ?? []).length === 0 ? (
            <span className="text-xs text-zinc-500">目前狀態（{ev.status}）已無後續可切換狀態。</span>
          ) : (
            (ALLOWED_TRANSITIONS[ev.status] ?? []).map((nextStatus) => (
              <button
                key={nextStatus}
                disabled={busy || !isOrganizer}
                onClick={() => handleStatusTransition(nextStatus)}
                className="rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-zinc-200 hover:bg-white/10 disabled:opacity-40"
              >
                {STATUS_LABELS[nextStatus] ?? nextStatus}
              </button>
            ))
          )}
        </div>
      </div>

      {/* 現場驗票 */}
      {isOrganizer && (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-white">現場驗票</h2>
          <p className="text-xs text-zinc-400">
            正式環境由入口掃描器讀取觀眾的 QR Code；示範時可在「我的票券」複製 QR 內容貼到這裡。同一張票只能入場一次，轉讓後的舊碼會被拒絕。
          </p>
          <textarea
            rows={3}
            placeholder='貼上 QR 內容（{"ticketId":...}）'
            value={qrInput}
            onChange={(e) => setQrInput(e.target.value)}
            className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 font-mono text-xs text-white"
          />
          <div className="flex flex-wrap items-center gap-3">
            <button
              disabled={!qrInput.trim()}
              onClick={handleCheckIn}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              驗票
            </button>
            {checkIn && (
              <span
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  checkIn.ok
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                }`}
              >
                {checkIn.text}
              </span>
            )}
          </div>
        </div>
      )}

      {/* LuckyDraw Commit-Reveal 抽籤控制台 */}
      {(ev.allocationMode === 'HYBRID' || ev.allocationMode === 'LUCKYDRAW') && (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Commit-Reveal + drand 公平抽籤控制台
              </h2>
              <p className="text-xs text-zinc-400">
                步驟：1. 發布 Seed Commitment → 2. 參與者報名 → 3. 鎖定名單計算 Merkle Root → 4. 揭露 Seed 並驗證 BLS12-381 信標執行抽籤
              </p>
            </div>
            {lottery && <StatusBadge status={lottery.status} />}
          </div>

          {!lottery ? (
            <form onSubmit={handleInitLottery} className="space-y-3 rounded-xl border border-white/10 bg-black/30 p-4 text-xs">
              <div className="font-semibold text-violet-300">步驟 1：初始化抽籤並公開 Seed Commitment</div>
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-zinc-400">Secret Seed（已自動隨機產生，開獎前不會公開）</label>
                  <div className="flex gap-2">
                    <input
                      required
                      minLength={16}
                      value={secretSeed}
                      onChange={(e) => setSecretSeed(e.target.value)}
                      className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setSecretSeed(generateSecretSeed())}
                      className="shrink-0 rounded-lg border border-white/15 px-2.5 text-zinc-300 hover:bg-white/10"
                    >
                      重新產生
                    </button>
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">正取名額</label>
                  <input
                    type="number"
                    min={1}
                    value={winnerQuota}
                    onChange={(e) => setWinnerQuota(Number(e.target.value))}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">候補名額</label>
                  <input
                    type="number"
                    min={0}
                    value={waitlistQuota}
                    onChange={(e) => setWaitlistQuota(Number(e.target.value))}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-white"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-zinc-400">預期 drand Round：</span>
                  <input
                    type="number"
                    min={1}
                    value={beaconRound}
                    onChange={(e) => setBeaconRound(Number(e.target.value))}
                    className="w-32 rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 font-mono text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !isOrganizer}
                  className="rounded-xl bg-violet-600 px-4 py-2 font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  初始化 Seed Commitment
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="grid gap-3 rounded-xl border border-white/10 bg-black/30 p-4 sm:grid-cols-2">
                <div>
                  <div className="text-zinc-400">Seed Commitment (SHA-256)</div>
                  <div className="mt-1 break-all font-mono text-[11px] text-zinc-200">{lottery.seedCommitment}</div>
                </div>
                <div>
                  <div className="text-zinc-400">已報名人數 / 正取 / 候補 / drand Round</div>
                  <div className="mt-1 font-semibold text-white">
                    {lottery.participantsCount} 人報名 · 正取 {lottery.winnerQuota} · 候補 {lottery.waitlistQuota} · Round #{lottery.expectedBeaconRound}
                  </div>
                </div>
                {lottery.participantMerkleRoot && (
                  <div className="sm:col-span-2">
                    <div className="text-zinc-400">參與名單 Merkle Root（已鎖定）</div>
                    <div className="mt-1 break-all font-mono text-[11px] text-emerald-300">
                      {lottery.participantMerkleRoot}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-end gap-3 rounded-xl border border-white/10 bg-black/30 p-4">
                <button
                  disabled={busy || lottery.locked || !isOrganizer}
                  onClick={handleLockParticipants}
                  className="rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2 font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
                >
                  {lottery.locked ? '名單已鎖定 (Locked)' : '步驟 3：鎖定名單並計算 Merkle Root'}
                </button>

                <div className="flex-1 min-w-[240px]">
                  <label className="mb-1 flex items-center justify-between gap-2 text-zinc-400">
                    <span>步驟 4：輸入原 Secret Seed 進行 Reveal 並開獎</span>
                    {!revealSeed && lottery.status !== 'COMPLETED' && (
                      <button type="button" onClick={loadDemoSeed} className="text-violet-300 underline">
                        載入示範 Seed（Demo）
                      </button>
                    )}
                  </label>
                  <input
                    value={revealSeed}
                    placeholder="初始化時產生的 Secret Seed"
                    onChange={(e) => setRevealSeed(e.target.value)}
                    disabled={lottery.status === 'COMPLETED' || lottery.status === 'FAILED'}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-white disabled:opacity-50"
                  />
                </div>

                <button
                  disabled={busy || !isOrganizer || !revealSeed || lottery.status === 'COMPLETED'}
                  onClick={handleExecuteLottery}
                  className="rounded-xl bg-emerald-600 px-4 py-2 font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                >
                  {lottery.status === 'COMPLETED' ? '開獎已完成（不可重抽）' : '執行公平開獎 (drand + BLS)'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
