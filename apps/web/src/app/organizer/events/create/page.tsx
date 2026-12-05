'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

export default function CreateEventPage() {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('由主辦方後台建立之 FairDrop 活動，票務規則經 SHA-256 不可篡改雜湊鎖定。');
  const [venue, setVenue] = useState('');
  const [eventDate, setEventDate] = useState('2026-12-31T19:00');
  const [mode, setMode] = useState<'FASTPASS' | 'HYBRID' | 'LUCKYDRAW'>('HYBRID');
  const [price, setPrice] = useState('3800');
  const [total, setTotal] = useState(100);
  const [maxPerUser, setMaxPerUser] = useState(2);
  const [fastPass, setFastPass] = useState(70);
  const [lottery, setLottery] = useState(30);
  const [timeoutPolicy, setTimeoutPolicy] = useState<'FASTPASS_WAITLIST' | 'LOTTERY_POOL'>('LOTTERY_POOL');
  const [allowTransfer, setAllowTransfer] = useState(true);
  const [maxTransfers, setMaxTransfers] = useState(1);
  const [autoOpen, setAutoOpen] = useState(true);
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [meIdMode, setMeIdMode] = useState<'sdk' | 'demo'>('sdk');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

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

  function handleModeChange(next: 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW') {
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
    setError('');

    const effectiveFastPass = mode === 'LUCKYDRAW' ? 0 : mode === 'FASTPASS' ? Number(total) : Number(fastPass);
    const effectiveLottery = mode === 'FASTPASS' ? 0 : mode === 'LUCKYDRAW' ? Number(total) : Number(lottery);

    if (effectiveFastPass + effectiveLottery !== Number(total)) {
      setError(`FastPass 名額 (${effectiveFastPass}) + 抽籤名額 (${effectiveLottery}) 必須等於總票數 (${total})。`);
      return;
    }

    setSubmitting(true);
    try {
      const isoDate = new Date(eventDate).toISOString();
      const created = await apiFetch<{ id: string }>('/api/events', {
        method: 'POST',
        body: JSON.stringify({
          title,
          description,
          venue,
          eventDate: isoDate,
          allocationMode: mode,
          timeoutPolicy,
          allowTransfer,
          maxTransfers: allowTransfer ? Number(maxTransfers) : 0,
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">建立活動（並鎖定 Settings Hash）</h1>
          <p className="mt-1 text-xs text-zinc-400">
            依據 PRD F-003，活動發布後所有票價、配額與模式將寫入 SHA-256 <code className="text-violet-300">settingsHash</code> 鎖定，不可事後篡改。
          </p>
        </div>
        <Link href="/organizer/dashboard" className="text-xs text-zinc-400 hover:text-white">
          ← 返回後台
        </Link>
      </div>

      {loggedIn === false && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-200">
          <span>
            尚未登入錢包身分，送出將被後端拒絕（HTTP 401）。
            {meIdMode === 'demo'
              ? '請先登入主辦方或測試帳號。'
              : '請先連接 MetaMask / EIP-1193 錢包完成簽章登入。'}
          </span>
          <Link href="/my/profile" className="rounded-lg bg-red-500/20 px-3 py-1 font-medium text-white hover:bg-red-500/30">
            前往登入 →
          </Link>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-2xl border border-white/10 bg-[#12121c] p-6 text-sm"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">活動名稱 *</label>
            <input
              required
              minLength={2}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：FAIRDROP LIVE 2026"
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">活動地點 *</label>
            <input
              required
              value={venue}
              onChange={(e) => setVenue(e.target.value)}
              placeholder="台北小巨蛋"
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs text-zinc-400">活動介紹 *</label>
          <textarea
            required
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">演出日期時間 *</label>
            <input
              type="datetime-local"
              required
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">分配模式</label>
            <select
              value={mode}
              onChange={(e) => handleModeChange(e.target.value as 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW')}
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
            >
              <option value="HYBRID">Hybrid 混合分配（先到先得＋抽籤）</option>
              <option value="FASTPASS">FastPass 先到先得</option>
              <option value="LUCKYDRAW">LuckyDraw 純公平抽籤</option>
            </select>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">票價 (NT$)</label>
            <input
              required
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">總票數</label>
            <input
              type="number"
              min={1}
              value={total}
              onChange={(e) => setTotal(Number(e.target.value))}
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">每人限購</label>
            <input
              type="number"
              min={1}
              max={6}
              value={maxPerUser}
              onChange={(e) => setMaxPerUser(Number(e.target.value))}
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">FastPass 名額</label>
            <input
              type="number"
              min={0}
              disabled={mode !== 'HYBRID'}
              value={mode === 'LUCKYDRAW' ? 0 : mode === 'FASTPASS' ? total : fastPass}
              onChange={(e) => setFastPass(Number(e.target.value))}
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white disabled:opacity-50"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Lottery 名額</label>
            <input
              type="number"
              min={0}
              disabled={mode !== 'HYBRID'}
              value={mode === 'FASTPASS' ? 0 : mode === 'LUCKYDRAW' ? total : lottery}
              onChange={(e) => setLottery(Number(e.target.value))}
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white disabled:opacity-50"
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">逾時未付款名額流向（Timeout Policy）</label>
            <select
              value={timeoutPolicy}
              onChange={(e) => setTimeoutPolicy(e.target.value as 'FASTPASS_WAITLIST' | 'LOTTERY_POOL')}
              className="w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-white"
            >
              <option value="LOTTERY_POOL">回流至 LuckyDraw 抽籤池</option>
              <option value="FASTPASS_WAITLIST">釋出給 FastPass 候補遞補</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">實名轉讓規則</label>
            <div className="flex items-center gap-3 rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs">
              <label className="flex items-center gap-1.5 text-zinc-200">
                <input
                  type="checkbox"
                  checked={allowTransfer}
                  onChange={(e) => setAllowTransfer(e.target.checked)}
                />
                允許官方實名轉讓
              </label>
              {allowTransfer && (
                <label className="flex items-center gap-1 text-zinc-400">
                  上限
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={maxTransfers}
                    onChange={(e) => setMaxTransfers(Number(e.target.value))}
                    className="w-12 rounded border border-white/15 bg-black/40 px-1.5 py-0.5 text-white"
                  />
                  次
                </label>
              )}
            </div>
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-zinc-300">
          <input
            type="checkbox"
            checked={autoOpen}
            onChange={(e) => setAutoOpen(e.target.checked)}
          />
          建立並發布後立即切換為「開放購票 / 開放抽籤報名」狀態
        </label>

        {error && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
            建立失敗：{error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || loggedIn === false}
          className="w-full rounded-xl bg-violet-600 py-2.5 font-medium text-white hover:bg-violet-500 disabled:opacity-50"
        >
          {submitting ? '建立與鎖定 Settings Hash 中...' : '建立活動並發布鎖定規則'}
        </button>
      </form>
    </div>
  );
}
