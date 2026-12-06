'use client';

import type { DepositRecord, DepositSettings, EventDepositSummary, NoShowPolicy, OrganizerBondRecord } from '@fairdrop/shared';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StatusBadge, statusText } from '@/components/StatusBadge';
import { Ball, ErrorNotice, Loading, Notice, PageHeader, Stamp, useNow } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import {
  BOND_STATUS,
  NO_SHOW_POLICY_TEXT,
  fetchDepositSummary,
  formatRemaining,
  hasBond,
  hasDeposit,
  mec,
  resolveDepositSettings,
} from '@/lib/deposits';
import { describeCode } from '@/lib/errors';
import { formatEventDate } from '@/lib/ticket-summary';

interface EventDetail extends Partial<DepositSettings> {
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

interface SettleResult {
  forfeitedCount: number;
  forfeitedMec: string;
  perAttendeeBonusMec: string;
  policy: NoShowPolicy;
}

const CHECKIN_RESULT: Record<string, { title: string; detail?: string; ok: boolean }> = {
  CHECKED_IN: { title: '驗票成功，可以入場', ok: true },
  ALREADY_CHECKED_IN: { title: '這張票已經入場過', detail: '請不要重複放行。', ok: false },
  STALE_TRANSFERRED_TOKEN: { title: '這是轉讓前的舊 QR Code', detail: '請新的票主出示自己的 QR Code。', ok: false },
  INVALID_SIGNATURE: { title: 'QR Code 簽章不正確', detail: '疑似偽造，不能入場。', ok: false },
  WRONG_EVENT_SCANNER: { title: '這不是本場活動的票', ok: false },
  TICKET_REVOKED: { title: '這張票已撤銷', ok: false },
  TICKET_EXPIRED: { title: '這張票已過期', ok: false },
  TICKET_NOT_FOUND: { title: '查無此票', ok: false },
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

const TRANSITION_LABELS: Record<string, string> = {
  PUBLISHED: '發布',
  UPCOMING: '標為即將開始',
  REGISTRATION_OPEN: '開放抽籤報名',
  SALES_OPEN: '開放售票',
  REGISTRATION_CLOSED: '截止報名',
  DRAWING: '進入開獎',
  RESULT_PUBLISHED: '公布結果',
  PAYMENT_OPEN: '開放中籤者付款',
  SOLD_OUT: '標為售完',
  COMPLETED: '活動結束',
  CANCELLED: '取消活動',
};

export default function OrganizerEventManagePage() {
  const params = useParams<{ id: string }>();
  const eventId = params.id;
  const now = useNow(1000);

  const [ev, setEv] = useState<EventDetail | null>(null);
  const [stats, setStats] = useState<EventStats | null>(null);
  const [lottery, setLottery] = useState<LotteryRunState | null>(null);
  const [summary, setSummary] = useState<EventDepositSummary | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [demoMode, setDemoMode] = useState(false);

  const [secretSeed, setSecretSeed] = useState('');
  const [winnerQuota, setWinnerQuota] = useState(10);
  const [waitlistQuota, setWaitlistQuota] = useState(5);
  const [beaconRound, setBeaconRound] = useState(25000000);
  const [revealSeed, setRevealSeed] = useState('');

  const [qrInput, setQrInput] = useState('');
  const [checkIn, setCheckIn] = useState<{ title: string; detail?: string; ok: boolean; deposit?: DepositRecord } | null>(null);
  const [settleResult, setSettleResult] = useState<SettleResult | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [busy, setBusy] = useState('');

  async function refresh() {
    try {
      const [evData, statsData, meData] = await Promise.all([
        apiFetch<EventDetail>(`/api/events/${eventId}`),
        apiFetch<EventStats>(`/api/events/${eventId}/statistics`).catch(() => null),
        apiFetch<{ user?: { id: string } }>('/api/auth/me').catch(() => ({ user: undefined })),
      ]);
      setEv(evData);
      setStats(statsData);
      setCurrentUserId(meData.user?.id ?? null);
      const lotteryQ = evData.ticketTypes[0]?.lotteryQuota ?? 10;
      setWinnerQuota(lotteryQ > 0 ? lotteryQ : 1);
      fetchDepositSummary(eventId).then(setSummary);

      try {
        const lot = await apiFetch<LotteryRunState>(`/api/events/${eventId}/lottery`);
        setLottery(lot);
      } catch {
        setLottery(null);
      }
    } catch (e) {
      setLoadErr(e);
    }
  }

  useEffect(() => {
    refresh();
    apiFetch<{ meIdMode?: string }>('/api/blockchain/network-status')
      .then((n) => setDemoMode(n.meIdMode === 'demo'))
      .catch(() => setDemoMode(false));
    // Secret seed never leaves this browser until reveal: generate a fresh one, or restore the one saved at init.
    const saved = window.localStorage.getItem(SEED_STORAGE_PREFIX + eventId);
    setSecretSeed(generateSecretSeed());
    setRevealSeed(saved ?? '');
  }, [eventId]);

  const isOrganizer = Boolean(currentUserId && ev && currentUserId === ev.organizerId);

  async function act(label: string, fn: () => Promise<string | void>) {
    setBusy(label);
    setErr(null);
    setMsg('');
    try {
      const m = await fn();
      if (m) setMsg(m);
      await refresh();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy('');
    }
  }

  const loadDemoSeed = () =>
    act('seed', async () => {
      const res = await apiFetch<{ secretSeed: string }>(`/api/events/${eventId}/lottery/demo-seed`);
      setRevealSeed(res.secretSeed);
      return '已載入示範活動預先封存的秘密值（只有示範模式提供）。';
    });

  const handleStatusTransition = (status: string) =>
    act('status', async () => {
      await apiFetch(`/api/events/${eventId}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      return `活動狀態已改為「${statusText(status)}」，並寫入稽核紀錄。`;
    });

  const handleInitLottery = (e: React.FormEvent) => {
    e.preventDefault();
    return act('init', async () => {
      const res = await apiFetch<{ seedCommitment: string; bond?: OrganizerBondRecord }>(`/api/events/${eventId}/lottery/init`, {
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
      return `已公布抽籤承諾${res.bond ? `，並鎖定 ${mec(res.bond.amountMec)} 保證金` : ''}。秘密值存在這個瀏覽器，請另外備份，開獎時要用。`;
    });
  };

  const handleLockParticipants = () =>
    act('lock', async () => {
      const res = await apiFetch<{ participantMerkleRoot: string; participantsCount: number }>(
        `/api/events/${eventId}/lottery/lock`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      return `已鎖定 ${res.participantsCount} 位報名者的名單，之後不能再加人或刪人。`;
    });

  const handleExecuteLottery = () =>
    act('execute', async () => {
      const res = await apiFetch<{ status: string; winnerCount: number; resultMerkleRoot: string; refundedCount?: number }>(
        `/api/events/${eventId}/lottery/execute`,
        { method: 'POST', body: JSON.stringify({ revealedSeed: revealSeed, useSignedTestBeacon: true }) }
      );
      return res.status === 'COMPLETED'
        ? `開獎完成，${res.winnerCount} 人中籤。${typeof res.refundedCount === 'number' ? `沒中籤的 ${res.refundedCount} 人押金已退回。` : ''}結果已不能修改。`
        : `揭露的秘密值和先前公布的承諾不符，這次抽籤依規則作廢（${res.status}）。`;
    });

  const handleCancelMissingReveal = () =>
    act('cancel-reveal', async () => {
      await apiFetch(`/api/events/${eventId}/lottery/cancel-missing-reveal`, { method: 'POST', body: JSON.stringify({}) });
      return '已取消逾時未開獎的抽籤：所有押金退回，保證金平分給報名者。';
    });

  const handleSettleNoShows = () =>
    act('settle', async () => {
      const res = await apiFetch<SettleResult>(`/api/events/${eventId}/settle-no-shows`, { method: 'POST', body: JSON.stringify({}) });
      setSettleResult(res);
      return `結算完成：${res.forfeitedCount} 人沒到場，沒收 ${mec(res.forfeitedMec)}。`;
    });

  const timeTravel = (to: 'AFTER_REVEAL_DEADLINE' | 'AFTER_EVENT') =>
    act(`tt-${to}`, async () => {
      await apiFetch('/api/demo/time-travel', { method: 'POST', body: JSON.stringify({ eventId, to }) });
      return to === 'AFTER_REVEAL_DEADLINE' ? '已快轉到開獎期限之後（示範）。' : '已快轉到活動結束之後（示範）。';
    });

  async function handleCheckIn() {
    setCheckIn(null);
    try {
      const qr = JSON.parse(qrInput);
      const res = await apiFetch<{ ok: boolean; result: string; deposit?: DepositRecord }>('/api/check-in/verify', {
        method: 'POST',
        body: JSON.stringify({ qr, scannerEventId: eventId, scannerId: 'organizer-web-gate' }),
      });
      const known = CHECKIN_RESULT[res.result];
      const coded = describeCode(res.result);
      setCheckIn({
        title: known?.title ?? coded?.title ?? `驗票沒有通過（${res.result}）`,
        detail: known?.detail ?? coded?.detail,
        ok: res.ok,
        deposit: res.deposit,
      });
      await refresh();
    } catch (e) {
      if (e instanceof SyntaxError) {
        setCheckIn({ title: 'QR 內容格式不正確', detail: '請貼上「我的票券」複製的完整內容。', ok: false });
        return;
      }
      const code = e && typeof e === 'object' && 'code' in e ? String((e as { code: string }).code) : '';
      const coded = describeCode(code);
      setCheckIn({ title: coded?.title ?? (e instanceof Error ? e.message : String(e)), detail: coded?.detail, ok: false });
    }
  }

  if (!ev) {
    return loadErr ? <ErrorNotice error={loadErr} /> : <Loading>正在載入活動…</Loading>;
  }

  const settings = resolveDepositSettings(ev, summary);
  const lotteryMode = ev.allocationMode !== 'FASTPASS';
  const bond = summary?.bond;
  const deadlineIso = bond?.revealDeadline ?? settings?.revealDeadline;
  const deadlineMs = deadlineIso ? new Date(deadlineIso).getTime() : NaN;
  const revealOverdue = Boolean(summary?.revealOverdue);
  const lotteryDone = lottery?.status === 'COMPLETED' || lottery?.status === 'FAILED';
  const lotteryCancelled = lottery?.status === 'CANCELLED_MISSING_REVEAL';
  // Lottery steps: 0 = commit, 1 = lock, 2 = reveal, 3 = done
  const lotteryStep = !lottery ? 0 : !lottery.locked ? 1 : lotteryDone || lotteryCancelled ? 3 : 2;

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: '/organizer/dashboard', label: '主辦方後台' }}
        title={ev.title}
        lead={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={ev.allocationMode} />
            <StatusBadge status={ev.status} />
            <span>{formatEventDate(ev.eventDate)}</span>
          </span>
        }
        actions={
          <>
            <Link href={`/events/${ev.id}`} className="btn btn-ghost btn-sm">
              公開頁
            </Link>
            {lotteryMode && (
              <Link href={`/verify/lottery/${ev.id}`} className="btn btn-ghost btn-sm">
                開獎驗證頁
              </Link>
            )}
          </>
        }
      />

      {!currentUserId && (
        <Notice
          tone="warn"
          title="還沒有登入"
          action={
            <Link href="/my/profile" className="btn btn-secondary btn-sm">
              前往登入
            </Link>
          }
        >
          請用這場活動的主辦方帳號登入後再操作。
        </Notice>
      )}
      {currentUserId && !isOrganizer && (
        <Notice tone="warn" title="這不是你建立的活動">
          開獎、驗票與狀態切換只有原主辦方可以操作。示範活動請切換成 organizer 帳號。
        </Notice>
      )}

      {msg && (
        <Notice tone="ok" testId="organizer-msg">
          {msg}
        </Notice>
      )}
      {Boolean(err) && <ErrorNotice error={err} />}

      {stats && (
        <dl className="sheet grid grid-cols-2 divide-rule-soft md:grid-cols-4 md:divide-x">
          <Stat label="已付款訂單" value={stats.paidOrders} sub={`共 ${stats.ordersTotal} 筆，待付款 ${stats.pendingOrders}`} />
          <Stat label="已發出的票" value={stats.ticketsIssued} sub={`容量 ${stats.totalCapacity} 張`} />
          <Stat label="已入場" value={stats.usedTickets} sub={`有效未入場 ${stats.validTickets}`} />
          <Stat label="轉讓規則" value={ev.allowTransfer ? `${ev.maxTransfers} 次` : '不可'} sub={settings?.resalePriceCap ? '不可高於票面價' : '價格不限'} />
        </dl>
      )}

      {/* Bond & reveal deadline */}
      {lotteryMode && settings && hasBond(settings) && (
        <section className="stub grid overflow-hidden md:grid-cols-[1fr_18rem]" aria-labelledby="bond" data-testid="bond-panel">
          <div className="space-y-3 p-5 sm:p-6">
            <h2 id="bond" className="t-title text-xl">
              保證金與開獎期限
            </h2>
            <p className="text-ink-soft">
              公布抽籤承諾時鎖定 <strong className="text-ink">{mec(settings.organizerBondMec)}</strong>。在期限前開獎就退回；
              逾時沒開獎，任何人都能取消抽籤，押金全退，保證金平分給報名者。
            </p>
            {bond ? (
              <Stamp tone={BOND_STATUS[bond.status].tone} testId="bond-status">
                {BOND_STATUS[bond.status].text}
              </Stamp>
            ) : (
              <span className="tag">{lottery ? '保證金狀態讀取中' : '公布抽籤承諾後鎖定'}</span>
            )}
          </div>
          <div className="perf perf-md-v flex flex-col justify-center gap-1 p-5 sm:p-6">
            <div className="text-[0.85rem] text-ink-soft">最晚開獎時間</div>
            <div className="font-semibold">{deadlineIso ? formatEventDate(deadlineIso) : '未設定'}</div>
            {!lotteryDone && !lotteryCancelled && bond?.status !== 'RETURNED' && (
              <div
                className={`num text-[1.8rem] font-bold leading-tight ${revealOverdue ? 'text-stamp' : ''}`}
                data-testid="reveal-countdown"
                role="timer"
              >
                {revealOverdue ? '已超過期限' : Number.isFinite(deadlineMs) ? `剩 ${formatRemaining(deadlineMs - now)}` : ''}
              </div>
            )}
          </div>
        </section>
      )}

      {lotteryMode && revealOverdue && !lotteryCancelled && !lotteryDone && (
        <Notice
          tone="err"
          title="已超過開獎期限，抽籤還沒開獎"
          action={
            <button
              onClick={handleCancelMissingReveal}
              disabled={Boolean(busy) || !currentUserId}
              className="btn btn-danger"
              data-testid="cancel-missing-reveal"
            >
              {busy === 'cancel-reveal' ? '處理中…' : '取消抽籤並發放保證金'}
            </button>
          }
        >
          依規則，任何登入者都可以取消這場抽籤：所有押金退回，主辦方保證金平分給報名者。
        </Notice>
      )}

      {/* Lottery steps */}
      {lotteryMode && (
        <section className="sheet space-y-5 p-5 sm:p-7" aria-labelledby="draw">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="draw" className="t-title text-xl">
              公開抽籤
            </h2>
            {lottery && <StatusBadge status={lottery.status} />}
          </div>

          <ol className="space-y-5">
            <DrawStep n={1} state={stepState(0, lotteryStep)} title="公布抽籤承諾" body="先封存一個秘密值，只公開它的雜湊。之後不能換。">
              {!lottery ? (
                <form onSubmit={handleInitLottery} className="space-y-4">
                  <div>
                    <label className="field-label" htmlFor="seed">
                      秘密值（已隨機產生，開獎前不會公開）
                    </label>
                    <div className="flex gap-2">
                      <input id="seed" required minLength={16} value={secretSeed} onChange={(e) => setSecretSeed(e.target.value)} className="field hash !text-ink" />
                      <button type="button" onClick={() => setSecretSeed(generateSecretSeed())} className="btn btn-ghost shrink-0">
                        重新產生
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                    <div>
                      <label className="field-label" htmlFor="wq">
                        正取名額
                      </label>
                      <input id="wq" type="number" min={1} value={winnerQuota} onChange={(e) => setWinnerQuota(Number(e.target.value))} className="field" />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="wl">
                        候補名額
                      </label>
                      <input id="wl" type="number" min={0} value={waitlistQuota} onChange={(e) => setWaitlistQuota(Number(e.target.value))} className="field" />
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <label className="field-label" htmlFor="round">
                        drand 回合
                      </label>
                      <input id="round" type="number" min={1} value={beaconRound} onChange={(e) => setBeaconRound(Number(e.target.value))} className="field num" />
                    </div>
                  </div>
                  {settings && hasBond(settings) && (
                    <p className="text-[0.9rem] text-ink-soft">公布時會鎖定 {mec(settings.organizerBondMec)} 保證金（Demo 模擬）。</p>
                  )}
                  <button type="submit" disabled={Boolean(busy) || !isOrganizer} className="btn btn-primary" data-testid="lottery-init">
                    {busy === 'init' ? '公布中…' : '公布抽籤承諾'}
                  </button>
                </form>
              ) : (
                <div className="text-[0.9rem]">
                  <span className="text-ink-soft">承諾雜湊 </span>
                  <span className="hash">{lottery.seedCommitment}</span>
                </div>
              )}
            </DrawStep>

            <DrawStep
              n={2}
              state={stepState(1, lotteryStep)}
              title="鎖定報名名單"
              body={lottery ? `目前 ${lottery.participantsCount} 人報名。鎖定後名單的 Merkle Root 會公開，任何人都能查自己在不在名單裡。` : '公布承諾後才能鎖定。'}
            >
              {lottery?.participantMerkleRoot ? (
                <div className="text-[0.9rem]">
                  <span className="text-ink-soft">名單 Root </span>
                  <span className="hash">{lottery.participantMerkleRoot}</span>
                </div>
              ) : (
                <button
                  disabled={Boolean(busy) || !lottery || lottery.locked || !isOrganizer}
                  onClick={handleLockParticipants}
                  className={`btn ${lotteryStep === 1 ? 'btn-primary' : 'btn-ghost'}`}
                  data-testid="lottery-lock"
                >
                  {busy === 'lock' ? '鎖定中…' : '鎖定名單'}
                </button>
              )}
            </DrawStep>

            <DrawStep
              n={3}
              state={stepState(2, lotteryStep)}
              title="揭露秘密值並開獎"
              body={`正取 ${lottery?.winnerQuota ?? winnerQuota} 人、候補 ${lottery?.waitlistQuota ?? waitlistQuota} 人。秘密值和公開的 drand 亂數混合後決定結果。`}
            >
              {lotteryDone ? (
                <Stamp tone={lottery?.status === 'COMPLETED' ? 'green' : 'red'} testId="lottery-done-stamp">
                  {lottery?.status === 'COMPLETED' ? '已開獎' : '開獎作廢'}
                </Stamp>
              ) : lotteryCancelled ? (
                <Stamp>逾時取消</Stamp>
              ) : (
                <div className="space-y-3">
                  <div>
                    <label className="field-label flex flex-wrap items-center justify-between gap-2" htmlFor="reveal">
                      <span>原本的秘密值</span>
                      {!revealSeed && (
                        <button type="button" onClick={loadDemoSeed} className="link text-[0.875rem] font-normal" data-testid="lottery-load-demo-seed">
                          載入示範秘密值
                        </button>
                      )}
                    </label>
                    <input
                      id="reveal"
                      value={revealSeed}
                      placeholder="公布承諾時產生的秘密值"
                      onChange={(e) => setRevealSeed(e.target.value)}
                      className="field hash !text-ink"
                      data-testid="lottery-reveal-seed"
                    />
                  </div>
                  <button
                    disabled={Boolean(busy) || !isOrganizer || !revealSeed || !lottery?.locked || revealOverdue}
                    onClick={handleExecuteLottery}
                    className={`btn ${lotteryStep === 2 ? 'btn-primary' : 'btn-ghost'}`}
                    data-testid="lottery-execute"
                  >
                    {busy === 'execute' ? '開獎中…' : '開獎'}
                  </button>
                </div>
              )}
            </DrawStep>
          </ol>
        </section>
      )}

      {/* Check-in */}
      {isOrganizer && (
        <section className="sheet space-y-4 p-5 sm:p-7" aria-labelledby="gate">
          <h2 id="gate" className="t-title text-xl">
            現場驗票
          </h2>
          <p className="prose-w text-ink-soft">
            正式環境由入口掃描器讀取 QR Code。示範時，在「我的票券」複製 QR 內容貼到這裡。每張票只能入場一次；轉讓前的舊碼和過期的 QR Code 都會被拒絕。
          </p>
          <label className="field-label" htmlFor="qr-in">
            QR 內容
          </label>
          <textarea
            id="qr-in"
            rows={3}
            placeholder='{"ticketId": …}'
            value={qrInput}
            onChange={(e) => setQrInput(e.target.value)}
            className="field hash !text-ink"
            data-testid="checkin-input"
          />
          <div className="flex flex-wrap items-center gap-4">
            <button disabled={!qrInput.trim()} onClick={handleCheckIn} className="btn btn-primary" data-testid="checkin-submit">
              驗票
            </button>
            {qrInput && (
              <button onClick={() => { setQrInput(''); setCheckIn(null); }} className="link-quiet">
                清除
              </button>
            )}
          </div>
          {checkIn && (
            <div
              className={`flex flex-wrap items-center gap-4 rounded-xl p-4 ${checkIn.ok ? 'bg-refund-soft' : 'bg-stamp-soft'}`}
              role="status"
              data-testid="checkin-result"
              data-ok={checkIn.ok}
            >
              <Stamp tone={checkIn.ok ? 'green' : 'red'} large>
                {checkIn.ok ? '已核銷' : '不能入場'}
              </Stamp>
              <div>
                <div className="font-semibold">{checkIn.title}</div>
                {checkIn.detail && <div className="text-[0.925rem] text-ink-soft">{checkIn.detail}</div>}
                {checkIn.deposit && checkIn.deposit.status === 'REFUNDED' && (
                  <div className="text-[0.925rem] text-refund">押金 {mec(checkIn.deposit.amountMec)} 已退回給票主。</div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Deposit settlement */}
      {settings && hasDeposit(settings) && (
        <section className="sheet space-y-5 p-5 sm:p-7" aria-labelledby="settle" data-testid="deposit-panel">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="settle" className="t-title text-xl">
              押金
            </h2>
            <span className="tag" data-tone="warn">
              Demo 模擬押金
            </span>
          </div>
          {summary && (
            <dl className="grid grid-cols-3 gap-4">
              <Stat label="鎖定中" value={summary.lockedCount} sub={mec(summary.lockedMec)} plain />
              <Stat label="已退回" value={summary.refundedCount} plain />
              <Stat label="已沒收" value={summary.forfeitedCount} sub={mec(summary.forfeitedMec)} plain />
            </dl>
          )}
          <p className="prose-w text-ink-soft">
            活動結束後，把還沒入場的票的押金沒收，{NO_SHOW_POLICY_TEXT[settings.noShowPolicy]}。活動結束 24 小時後任何人都能執行。
          </p>
          {summary?.noShowSettled || settleResult ? (
            <div className="flex flex-wrap items-center gap-4" data-testid="settle-result">
              <Stamp tone="ink">已結算</Stamp>
              {settleResult && (
                <span>
                  {settleResult.forfeitedCount} 人沒到場，沒收 {mec(settleResult.forfeitedMec)}
                  {Number(settleResult.perAttendeeBonusMec) > 0 && `，每位到場者分到 ${mec(settleResult.perAttendeeBonusMec)}`}。
                </span>
              )}
            </div>
          ) : (
            <button onClick={handleSettleNoShows} disabled={Boolean(busy) || !currentUserId} className="btn btn-secondary" data-testid="settle-no-shows">
              {busy === 'settle' ? '結算中…' : '結算未出席'}
            </button>
          )}
        </section>
      )}

      {/* Status transitions */}
      <section className="sheet space-y-4 p-5 sm:p-7" aria-labelledby="lifecycle">
        <h2 id="lifecycle" className="t-title text-xl">
          活動狀態
        </h2>
        <p className="text-ink-soft">
          目前是「{statusText(ev.status)}」。售票需要「售票中」，公開抽籤報名需要「抽籤報名中」。每次切換都會寫入稽核紀錄。
        </p>
        <div className="flex flex-wrap gap-2">
          {(ALLOWED_TRANSITIONS[ev.status] ?? []).length === 0 ? (
            <span className="text-ink-soft">這個狀態之後沒有可以切換的狀態。</span>
          ) : (
            (ALLOWED_TRANSITIONS[ev.status] ?? []).map((nextStatus) => (
              <button
                key={nextStatus}
                disabled={Boolean(busy) || !isOrganizer}
                onClick={() => {
                  if (nextStatus === 'CANCELLED' && !window.confirm('確定要取消這場活動嗎？取消後無法復原。')) return;
                  handleStatusTransition(nextStatus);
                }}
                className={`btn btn-sm ${nextStatus === 'CANCELLED' ? 'btn-danger' : 'btn-ghost'}`}
                data-testid={`status-${nextStatus}`}
              >
                {TRANSITION_LABELS[nextStatus] ?? nextStatus}
              </button>
            ))
          )}
        </div>
        <p className="text-[0.85rem] text-ink-soft">
          規則指紋 <span className="hash">{ev.settingsHash}</span>
        </p>
      </section>

      {/* Demo-only time travel */}
      {demoMode && isOrganizer && (
        <section className="rounded-[var(--radius-stub)] border-2 border-dashed border-ball p-5 sm:p-6" aria-labelledby="tt" data-testid="time-travel-panel">
          <h2 id="tt" className="font-semibold">
            Demo 時間快轉
          </h2>
          <p className="mt-1 text-[0.925rem] text-ink-soft">只在示範模式出現，一般使用者看不到。用來展示逾時沒開獎與活動結束後的押金結算。</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {lotteryMode && (
              <button onClick={() => timeTravel('AFTER_REVEAL_DEADLINE')} disabled={Boolean(busy)} className="btn btn-ghost btn-sm" data-testid="time-travel-reveal">
                快轉到開獎期限之後
              </button>
            )}
            <button onClick={() => timeTravel('AFTER_EVENT')} disabled={Boolean(busy)} className="btn btn-ghost btn-sm" data-testid="time-travel-event">
              快轉到活動結束之後
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function stepState(index: number, current: number): 'done' | 'current' | 'todo' {
  return index < current ? 'done' : index === current ? 'current' : 'todo';
}

function DrawStep({
  n,
  state,
  title,
  body,
  children,
}: {
  n: number;
  state: 'done' | 'current' | 'todo';
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="flex gap-4" aria-current={state === 'current' ? 'step' : undefined}>
      <Ball n={state === 'done' ? '✓' : n} c={state === 'current' ? 'yellow' : state === 'done' ? 'ink' : 'mute'} />
      <div className={`min-w-0 flex-1 space-y-3 ${state === 'todo' ? 'opacity-70' : ''}`}>
        <div>
          <div className="font-semibold">{title}</div>
          <p className="text-[0.925rem] text-ink-soft">{body}</p>
        </div>
        {children}
      </div>
    </li>
  );
}

function Stat({ label, value, sub, plain }: { label: string; value: React.ReactNode; sub?: string; plain?: boolean }) {
  return (
    <div className={plain ? '' : 'p-5'}>
      <dt className="text-[0.85rem] text-ink-soft">{label}</dt>
      <dd className="num text-[1.9rem] font-bold leading-tight">{value}</dd>
      {sub && <dd className="text-[0.85rem] text-ink-soft">{sub}</dd>}
    </div>
  );
}
