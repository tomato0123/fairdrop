'use client';

import type { MyDepositsResponse } from '@fairdrop/shared';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ErrorNotice, Loading, Notice, PageHeader, SignInPrompt, Stamp } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { DEPOSIT_SOURCE, DEPOSIT_STATUS, SETTLE_REASON, mec } from '@/lib/deposits';

function fmt(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export default function MyDepositsPage() {
  const [state, setState] = useState<'loading' | 'signedOut' | 'ready' | 'unavailable'>('loading');
  const [data, setData] = useState<MyDepositsResponse | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);

  useEffect(() => {
    (async () => {
      try {
        await apiFetch('/api/auth/me');
      } catch {
        setState('signedOut');
        return;
      }
      try {
        const res = await apiFetch<MyDepositsResponse>('/api/me/deposits');
        setData(res);
        setState('ready');
        const evs = await apiFetch<{ items: Array<{ id: string; title: string }> }>('/api/events?limit=100').catch(() => ({
          items: [],
        }));
        setTitles(Object.fromEntries(evs.items.map((e) => [e.id, e.title])));
      } catch (e) {
        // 404 = API build without deposits yet: explain instead of showing an error.
        if (e && typeof e === 'object' && 'status' in e && (e as { status: number }).status === 404) setState('unavailable');
        else {
          setErr(e);
          setState('ready');
        }
      }
    })();
  }, []);

  const deposits = data?.deposits ?? [];
  const locked = deposits.filter((d) => d.status === 'LOCKED');
  const lockedSum = locked.reduce((s, d) => s + Number(d.amountMec), 0);
  const bonusSum = deposits.reduce((s, d) => s + Number(d.bonusMec ?? 0), 0);

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <PageHeader
        title="我的押金"
        lead="報名抽籤或購票時鎖定的押金都在這裡。入場、沒中籤、取消訂單都會退回；活動結束仍沒入場才會沒收。"
      />

      {state === 'loading' && <Loading />}
      {state === 'signedOut' && <SignInPrompt what="查看押金" />}
      {state === 'unavailable' && (
        <Notice tone="info" title="押金功能還沒有開啟">
          目前連線的伺服器版本還沒有押金服務。更新 API 後重新整理這頁即可。
        </Notice>
      )}
      {Boolean(err) && <ErrorNotice error={err} />}

      {state === 'ready' && data && (
        <>
          <section className="stub grid overflow-hidden md:grid-cols-[1fr_1fr]" aria-label="餘額">
            <div className="space-y-1 p-6 sm:p-7">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ink-soft">可用模擬餘額</span>
                {data.isDemoMoney && (
                  <span className="tag" data-tone="warn">
                    Demo 模擬押金
                  </span>
                )}
              </div>
              <div className="num text-[3rem] font-bold leading-none" data-testid="deposit-balance">
                {mec(data.demoBalanceMec)}
              </div>
              <p className="pt-2 text-[0.875rem] text-ink-soft">
                {data.isDemoMoney ? '示範用的模擬 MEC，每位使用者一開始有 1,000 MEC，不是真的錢。' : '鏈上 MEC 餘額。'}
              </p>
            </div>
            <dl className="perf perf-md-v grid grid-cols-2 gap-4 p-6 sm:p-7">
              <div>
                <dt className="text-[0.85rem] text-ink-soft">鎖定中</dt>
                <dd className="num text-[1.6rem] font-bold">{mec(lockedSum)}</dd>
                <dd className="text-[0.85rem] text-ink-soft">{locked.length} 筆</dd>
              </div>
              <div>
                <dt className="text-[0.85rem] text-ink-soft">額外分到</dt>
                <dd className="num text-[1.6rem] font-bold text-refund">{mec(bonusSum)}</dd>
                <dd className="text-[0.85rem] text-ink-soft">沒收押金或保證金分配</dd>
              </div>
            </dl>
          </section>

          <section className="space-y-4" aria-labelledby="records">
            <h2 id="records" className="t-title text-xl">
              押金紀錄
            </h2>
            {deposits.length === 0 ? (
              <div className="sheet p-8 text-center">
                <p className="font-semibold">還沒有押金紀錄</p>
                <p className="mt-1 text-ink-soft">報名抽籤或購票後，押金會出現在這裡。</p>
                <Link href="/events" className="btn btn-primary mt-4">
                  去看看活動
                </Link>
              </div>
            ) : (
              <ul className="sheet divide-y divide-rule-soft" data-testid="deposit-records">
                {deposits.map((d) => {
                  const st = DEPOSIT_STATUS[d.status];
                  return (
                    <li key={d.id} className="grid gap-3 p-5 sm:grid-cols-[1fr_auto] sm:items-center" data-testid="deposit-record" data-status={d.status}>
                      <div className="min-w-0 space-y-1">
                        <Link href={`/events/${d.eventId}`} className="font-semibold hover:underline">
                          {(d as { eventTitle?: string }).eventTitle ?? titles[d.eventId] ?? '活動'}
                        </Link>
                        <div className="text-[0.9rem] text-ink-soft">
                          {DEPOSIT_SOURCE[d.source]}時鎖定，{fmt(d.lockedAtIso)}
                          {d.settledAtIso ? `；${fmt(d.settledAtIso)} 結算` : ''}
                        </div>
                        {d.settleReason && <div className="text-[0.925rem]">{SETTLE_REASON[d.settleReason]}</div>}
                        {Number(d.bonusMec ?? 0) > 0 && (
                          <div className="text-[0.925rem] font-semibold text-refund">另外分到 {mec(d.bonusMec)}</div>
                        )}
                        {d.chainTxHash && <div className="hash">鏈上交易 {d.chainTxHash}</div>}
                      </div>
                      <div className="flex items-center gap-4 sm:flex-col sm:items-end sm:gap-2">
                        <span className={`num text-[1.5rem] font-bold ${d.status === 'FORFEITED' ? 'text-stamp line-through decoration-2' : ''}`}>
                          {mec(d.amountMec)}
                        </span>
                        {d.status === 'LOCKED' ? (
                          <span className="tag" data-tone="ink">
                            {st.text}
                          </span>
                        ) : (
                          <Stamp tone={st.tone}>{st.text}</Stamp>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
