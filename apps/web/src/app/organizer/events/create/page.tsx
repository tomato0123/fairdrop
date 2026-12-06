'use client';

import type { NoShowPolicy } from '@fairdrop/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ErrorNotice, Notice, PageHeader } from '@/components/ui';
import { apiFetch } from '@/lib/api';

type Mode = 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';

const MODES: Array<{ id: Mode; title: string; body: string }> = [
  { id: 'FASTPASS', title: '先到先得', body: '依排隊順序購票。' },
  { id: 'HYBRID', title: '先到先得＋抽籤', body: '一部分排隊、一部分公開抽籤。' },
  { id: 'LUCKYDRAW', title: '公開抽籤', body: '全部名額用可驗證的抽籤分配。' },
];

export default function CreateEventPage() {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [venue, setVenue] = useState('');
  const [eventDate, setEventDate] = useState('2026-12-31T19:00');
  const [mode, setMode] = useState<Mode>('HYBRID');
  const [price, setPrice] = useState('3800');
  const [total, setTotal] = useState(100);
  const [maxPerUser, setMaxPerUser] = useState(2);
  const [fastPass, setFastPass] = useState(70);
  const [lottery, setLottery] = useState(30);
  const [timeoutPolicy, setTimeoutPolicy] = useState<'FASTPASS_WAITLIST' | 'LOTTERY_POOL'>('LOTTERY_POOL');
  const [allowTransfer, setAllowTransfer] = useState(true);
  const [maxTransfers, setMaxTransfers] = useState(1);
  const [autoOpen, setAutoOpen] = useState(true);
  // Deposit & bond (docs/SPEC_DEPOSIT_BOND.md §1)
  const [depositAmountMec, setDepositAmountMec] = useState('50');
  const [organizerBondMec, setOrganizerBondMec] = useState('500');
  // The form sends no regClosesAt, so the server cannot default the deadline: prefill one day before the show.
  const [revealDeadline, setRevealDeadline] = useState('2026-12-30T19:00');
  const [noShowPolicy, setNoShowPolicy] = useState<NoShowPolicy>('TO_ATTENDEES');
  const [resalePriceCap, setResalePriceCap] = useState(true);
  const [qrRotationSec, setQrRotationSec] = useState(30);

  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [meIdMode, setMeIdMode] = useState<'sdk' | 'demo'>('sdk');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<{ user?: { id: string } }>('/api/auth/me')
        .then((res) => setLoggedIn(Boolean(res.user)))
        .catch(() => setLoggedIn(false)),
      apiFetch<{ meIdMode?: 'sdk' | 'demo' }>('/api/blockchain/network-status')
        .then((ns) => {
          if (ns.meIdMode) setMeIdMode(ns.meIdMode);
        })
        .catch(() => undefined),
    ]);
  }, []);

  function handleModeChange(next: Mode) {
    setMode(next);
    if (next === 'FASTPASS') {
      setFastPass(total);
      setLottery(0);
      setTimeoutPolicy('FASTPASS_WAITLIST');
    } else if (next === 'LUCKYDRAW') {
      setFastPass(0);
      setLottery(total);
      setTimeoutPolicy('LOTTERY_POOL');
    } else {
      const fp = Math.floor(total * 0.7);
      setFastPass(fp);
      setLottery(total - fp);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const effectiveFastPass = mode === 'LUCKYDRAW' ? 0 : mode === 'FASTPASS' ? Number(total) : Number(fastPass);
    const effectiveLottery = mode === 'FASTPASS' ? 0 : mode === 'LUCKYDRAW' ? Number(total) : Number(lottery);

    if (effectiveFastPass + effectiveLottery !== Number(total)) {
      setError(new Error(`先到先得名額（${effectiveFastPass}）加抽籤名額（${effectiveLottery}）必須等於總張數（${total}）。`));
      return;
    }

    setSubmitting(true);
    try {
      const isoDate = new Date(eventDate).toISOString();
      const created = await apiFetch<{ id: string }>('/api/events', {
        method: 'POST',
        body: JSON.stringify({
          title,
          description: description || `${title}，票務規則發布後鎖定，不可事後更改。`,
          venue,
          eventDate: isoDate,
          allocationMode: mode,
          timeoutPolicy,
          allowTransfer,
          maxTransfers: allowTransfer ? Number(maxTransfers) : 0,
          depositAmountMec: String(Number(depositAmountMec) || 0),
          organizerBondMec: mode === 'FASTPASS' ? '0' : String(Number(organizerBondMec) || 0),
          ...(mode !== 'FASTPASS' && revealDeadline ? { revealDeadline: new Date(revealDeadline).toISOString() } : {}),
          noShowPolicy,
          resalePriceCap,
          qrRotationSec: Number(qrRotationSec) || 30,
          ticketTypes: [
            {
              name: '標準票',
              price,
              totalQuantity: Number(total),
              maxPerUser: Number(maxPerUser),
              fastPassQuota: effectiveFastPass,
              lotteryQuota: effectiveLottery,
            },
          ],
        }),
      });

      await apiFetch(`/api/events/${created.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({}),
      });

      if (autoOpen) {
        const targetStatus = mode === 'LUCKYDRAW' ? 'REGISTRATION_OPEN' : 'SALES_OPEN';
        await apiFetch(`/api/events/${created.id}/status`, {
          method: 'POST',
          body: JSON.stringify({ status: targetStatus }),
        });
      }

      router.push(`/organizer/events/${created.id}`);
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <PageHeader
        back={{ href: '/organizer/dashboard', label: '主辦方後台' }}
        title="建立活動"
        lead="發布後，票價、名額、押金與開獎規則會被雜湊鎖定，公開在活動頁，之後不能修改。"
      />

      {loggedIn === false && (
        <Notice
          tone="warn"
          title="還沒有登入"
          action={
            <Link href="/my/profile" className="btn btn-secondary btn-sm">
              前往登入
            </Link>
          }
        >
          {meIdMode === 'demo' ? '請先用 organizer 示範帳號登入。' : '請先連接錢包完成簽章登入。'}
        </Notice>
      )}

      <form onSubmit={handleSubmit} className="space-y-8" data-testid="create-event-form">
        <fieldset className="sheet space-y-5 p-5 sm:p-7">
          <legend className="sr-only">基本資料</legend>
          <h2 className="t-title text-xl">基本資料</h2>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label className="field-label" htmlFor="c-title">
                活動名稱
              </label>
              <input id="c-title" required minLength={2} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：FAIRDROP LIVE 2026" className="field" />
            </div>
            <div>
              <label className="field-label" htmlFor="c-venue">
                地點
              </label>
              <input id="c-venue" required value={venue} onChange={(e) => setVenue(e.target.value)} placeholder="例如：台北小巨蛋" className="field" />
            </div>
          </div>
          <div>
            <label className="field-label" htmlFor="c-desc">
              活動介紹（選填）
            </label>
            <textarea id="c-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} className="field" />
          </div>
          <div className="sm:w-1/2">
            <label className="field-label" htmlFor="c-date">
              演出時間
            </label>
            <input id="c-date" type="datetime-local" required value={eventDate} onChange={(e) => setEventDate(e.target.value)} className="field" />
          </div>
        </fieldset>

        <fieldset className="sheet space-y-5 p-5 sm:p-7">
          <legend className="sr-only">分配方式與票</legend>
          <h2 className="t-title text-xl">分配方式與票</h2>
          <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="分配方式">
            {MODES.map((m) => (
              <label
                key={m.id}
                className={`cursor-pointer rounded-xl border-[1.5px] p-4 transition ${
                  mode === m.id ? 'border-ink bg-ball-soft' : 'border-rule hover:border-ink-soft'
                }`}
              >
                <input
                  type="radio"
                  name="mode"
                  value={m.id}
                  checked={mode === m.id}
                  onChange={() => handleModeChange(m.id)}
                  className="sr-only"
                  data-testid={`create-mode-${m.id}`}
                />
                <span className="block font-semibold">{m.title}</span>
                <span className="block text-[0.875rem] text-ink-soft">{m.body}</span>
              </label>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div>
              <label className="field-label" htmlFor="c-price">
                票價（NT$）
              </label>
              <input id="c-price" required inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} className="field" />
            </div>
            <div>
              <label className="field-label" htmlFor="c-total">
                總張數
              </label>
              <input id="c-total" type="number" min={1} value={total} onChange={(e) => setTotal(Number(e.target.value))} className="field" />
            </div>
            <div>
              <label className="field-label" htmlFor="c-max">
                每人限購
              </label>
              <input id="c-max" type="number" min={1} max={6} value={maxPerUser} onChange={(e) => setMaxPerUser(Number(e.target.value))} className="field" />
            </div>
            {mode === 'HYBRID' && (
              <>
                <div>
                  <label className="field-label" htmlFor="c-fp">
                    先到先得名額
                  </label>
                  <input id="c-fp" type="number" min={0} value={fastPass} onChange={(e) => setFastPass(Number(e.target.value))} className="field" />
                </div>
                <div>
                  <label className="field-label" htmlFor="c-lot">
                    抽籤名額
                  </label>
                  <input id="c-lot" type="number" min={0} value={lottery} onChange={(e) => setLottery(Number(e.target.value))} className="field" />
                </div>
              </>
            )}
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label className="field-label" htmlFor="c-timeout">
                逾時沒付款的名額
              </label>
              <select id="c-timeout" value={timeoutPolicy} onChange={(e) => setTimeoutPolicy(e.target.value as 'FASTPASS_WAITLIST' | 'LOTTERY_POOL')} className="field">
                <option value="LOTTERY_POOL">回到抽籤池</option>
                <option value="FASTPASS_WAITLIST">給排隊的候補者</option>
              </select>
            </div>
            <div>
              <span className="field-label">轉讓</span>
              <div className="flex min-h-[44px] flex-wrap items-center gap-4">
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="check" checked={allowTransfer} onChange={(e) => setAllowTransfer(e.target.checked)} />
                  允許在平台上轉讓
                </label>
                {allowTransfer && (
                  <label className="flex items-center gap-2 text-ink-soft">
                    最多
                    <input type="number" min={1} max={5} value={maxTransfers} onChange={(e) => setMaxTransfers(Number(e.target.value))} className="field !w-16 !min-h-[36px] !px-2" />
                    次
                  </label>
                )}
              </div>
            </div>
          </div>
        </fieldset>

        <fieldset className="sheet space-y-5 p-5 sm:p-7">
          <legend className="sr-only">押金與保證金</legend>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="t-title text-xl">押金與保證金</h2>
            <span className="tag" data-tone="warn">
              Demo 為模擬 MEC
            </span>
          </div>
          <p className="text-[0.925rem] text-ink-soft">
            參加者的押金在入場後退回，沒到場才沒收。主辦方的保證金保證你會準時公開開獎。填 0 表示不收。
          </p>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label className="field-label" htmlFor="c-dep">
                每人押金（MEC）
              </label>
              <input id="c-dep" inputMode="decimal" value={depositAmountMec} onChange={(e) => setDepositAmountMec(e.target.value)} className="field" data-testid="create-deposit" />
            </div>
            <div>
              <label className="field-label" htmlFor="c-noshow">
                沒到場的押金
              </label>
              <select id="c-noshow" value={noShowPolicy} onChange={(e) => setNoShowPolicy(e.target.value as NoShowPolicy)} className="field">
                <option value="TO_ATTENDEES">平分給有到場的人</option>
                <option value="TO_ORGANIZER">歸主辦方</option>
              </select>
            </div>
            {mode !== 'FASTPASS' && (
              <>
                <div>
                  <label className="field-label" htmlFor="c-bond">
                    主辦方保證金（MEC）
                  </label>
                  <input id="c-bond" inputMode="decimal" value={organizerBondMec} onChange={(e) => setOrganizerBondMec(e.target.value)} className="field" data-testid="create-bond" />
                  <p className="mt-1 text-[0.8rem] text-ink-soft">公布抽籤承諾時鎖定，準時開獎就退回。</p>
                </div>
                <div>
                  <label className="field-label" htmlFor="c-reveal">
                    最晚開獎時間
                  </label>
                  <input
                    id="c-reveal"
                    type="datetime-local"
                    value={revealDeadline}
                    onChange={(e) => setRevealDeadline(e.target.value)}
                    required={Number(depositAmountMec) > 0 || Number(organizerBondMec) > 0}
                    className="field"
                    data-testid="create-reveal-deadline"
                  />
                  <p className="mt-1 text-[0.8rem] text-ink-soft">
                    超過這個時間還沒開獎，任何人都能取消抽籤：押金全數退回，保證金平分給報名者。有收押金或保證金時必填。
                  </p>
                </div>
              </>
            )}
            <div>
              <label className="field-label" htmlFor="c-qr">
                QR Code 換新間隔（秒）
              </label>
              <input id="c-qr" type="number" min={10} max={300} value={qrRotationSec} onChange={(e) => setQrRotationSec(Number(e.target.value))} className="field" />
            </div>
            <div>
              <span className="field-label">轉售價格</span>
              <label className="flex min-h-[44px] items-center gap-2">
                <input type="checkbox" className="check" checked={resalePriceCap} onChange={(e) => setResalePriceCap(e.target.checked)} />
                轉讓價格不能高於票面價
              </label>
            </div>
          </div>
        </fieldset>

        <label className="flex items-center gap-3">
          <input type="checkbox" className="check" checked={autoOpen} onChange={(e) => setAutoOpen(e.target.checked)} />
          發布後立刻開放{mode === 'LUCKYDRAW' ? '抽籤報名' : '購票'}
        </label>

        {Boolean(error) && <ErrorNotice error={error} />}

        <button type="submit" disabled={submitting || loggedIn === false} className="btn btn-primary btn-lg w-full sm:w-auto" data-testid="create-submit">
          {submitting ? '正在發布並鎖定規則…' : '發布活動並鎖定規則'}
        </button>
      </form>
    </div>
  );
}
