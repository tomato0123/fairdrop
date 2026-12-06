'use client';

import type { EventDepositSummary } from '@fairdrop/shared';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { Ball, Loading, Notice, PageHeader, Stamp } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { BOND_STATUS, fetchDepositSummary, hasDeposit, mec } from '@/lib/deposits';
import { formatEventDate } from '@/lib/ticket-summary';

interface LotteryBundle {
  eventId: string;
  algorithmVersion: string;
  participantsCount: number;
  winnerCount: number;
  waitlistCount: number;
  participantMerkleRoot: string;
  seedCommitment: string;
  revealedSeed?: string;
  beacon?: {
    name: string;
    round: number;
    randomness: string;
    signature: string;
  };
  status: string;
  resultMerkleRoot: string;
  winners: string[];
  waitlist: string[];
  contractAddress?: string;
  transactionHash?: string;
}

interface ChainNetworkInfo {
  realDeploymentCompleted?: boolean;
  registryContractAddress?: string;
  registryDeployTxHash?: string;
  evmChainId?: number;
}

export default function VerifyLotteryPage() {
  const params = useParams<{ id: string }>();
  const [bundle, setBundle] = useState<LotteryBundle | null>(null);
  const [eventTitle, setEventTitle] = useState('');
  const [netInfo, setNetInfo] = useState<ChainNetworkInfo | null>(null);
  const [summary, setSummary] = useState<EventDepositSummary | null>(null);
  const [queryKey, setQueryKey] = useState('');
  const [proofJson, setProofJson] = useState<string | null>(null);
  const [proofSummary, setProofSummary] = useState<{ ok: boolean; text: string } | null>(null);
  const [myKey, setMyKey] = useState<string | null>(null);
  const [copied, setCopied] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    apiFetch<LotteryBundle>(`/api/events/${params.id}/lottery/verify-bundle`)
      .then(setBundle)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    apiFetch<{ myParticipantKey?: string }>(`/api/events/${params.id}/lottery`)
      .then((l) => setMyKey(l.myParticipantKey ?? null))
      .catch(() => setMyKey(null));
    apiFetch<{ title: string }>(`/api/events/${params.id}`)
      .then((e) => setEventTitle(e.title))
      .catch(() => undefined);
    apiFetch<ChainNetworkInfo>('/api/blockchain/network-status')
      .then(setNetInfo)
      .catch(() => setNetInfo(null));
    fetchDepositSummary(params.id).then(setSummary);
  }, [params.id]);

  function copyVal(label: string, val: string) {
    navigator.clipboard?.writeText(val).catch(() => undefined);
    setCopied(label);
    setTimeout(() => setCopied(''), 1500);
  }

  function downloadBundle() {
    if (!bundle) return;
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fairdrop-bundle-${bundle.eventId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function resultOf(key: string): 'WIN' | 'WAIT' | 'LOSE' | null {
    const k = key.toLowerCase();
    if (!bundle) return null;
    if (bundle.winners.some((w) => w.toLowerCase() === k)) return 'WIN';
    if (bundle.waitlist?.some((w) => w.toLowerCase() === k)) return 'WAIT';
    return 'LOSE';
  }
  const RESULT_TEXT = { WIN: '正取（中籤）', WAIT: '候補', LOSE: '未中籤' } as const;

  async function lookupProof(keyArg?: string) {
    const key = (keyArg ?? queryKey).trim();
    if (!key) return;
    setQueryKey(key);
    setProofSummary(null);
    setProofJson(null);
    try {
      const res = await apiFetch<{ root: string; proof: unknown[] }>(
        `/api/events/${params.id}/lottery/proof/${encodeURIComponent(key)}`
      );
      const rootMatches = bundle ? res.root.toLowerCase() === bundle.participantMerkleRoot.toLowerCase() : false;
      const r = resultOf(key);
      setProofSummary({
        ok: rootMatches,
        text: rootMatches
          ? `這個編號確實在鎖定的報名名單裡（證明共 ${res.proof.length} 層，和公開的名單 Root 一致）。抽籤結果：${r ? RESULT_TEXT[r] : '—'}。`
          : '證明的 Root 和公開的名單 Root 不一致，請下載公開資料自行重算。',
      });
      setProofJson(JSON.stringify(res, null, 2));
    } catch (e) {
      setProofSummary({ ok: false, text: '查不到這個編號：它不在這場抽籤的報名名單裡。' });
      setProofJson(e instanceof Error ? e.message : String(e));
    }
  }

  const bondAndDeposits = summary && (summary.bond || hasDeposit(summary.settings)) && (
    <section className="sheet grid gap-6 p-5 sm:p-7 md:grid-cols-2" aria-labelledby="fairness" data-testid="verify-deposit-summary">
      <div className="space-y-3">
        <h2 id="fairness" className="t-title text-xl">
          主辦方保證金
        </h2>
        {summary.bond ? (
          <>
            <p className="text-ink-soft">
              主辦方押了 <strong className="text-ink">{mec(summary.bond.amountMec)}</strong>，承諾在{' '}
              {formatEventDate(summary.bond.revealDeadline)} 前開獎。
            </p>
            <Stamp tone={BOND_STATUS[summary.bond.status].tone} large testId="verify-bond-status">
              {BOND_STATUS[summary.bond.status].text}
            </Stamp>
          </>
        ) : (
          <p className="text-ink-soft">這場活動沒有收主辦方保證金。</p>
        )}
        {summary.revealOverdue && summary.bond?.status === 'LOCKED' && (
          <Notice tone="err" title="已超過開獎期限">
            任何登入者都可以到活動管理頁取消抽籤，押金全退、保證金平分給報名者。
          </Notice>
        )}
      </div>
      <div className="space-y-3">
        <h2 className="t-title text-xl">押金統計</h2>
        <dl className="grid grid-cols-3 gap-3">
          <div>
            <dt className="text-[0.85rem] text-ink-soft">鎖定中</dt>
            <dd className="num text-[1.7rem] font-bold leading-tight">{summary.lockedCount}</dd>
            <dd className="text-[0.8rem] text-ink-soft">{mec(summary.lockedMec)}</dd>
          </div>
          <div>
            <dt className="text-[0.85rem] text-ink-soft">已退回</dt>
            <dd className="num text-[1.7rem] font-bold leading-tight text-refund">{summary.refundedCount}</dd>
          </div>
          <div>
            <dt className="text-[0.85rem] text-ink-soft">已沒收</dt>
            <dd className="num text-[1.7rem] font-bold leading-tight text-stamp">{summary.forfeitedCount}</dd>
            <dd className="text-[0.8rem] text-ink-soft">{mec(summary.forfeitedMec)}</dd>
          </div>
        </dl>
        <p className="text-[0.85rem] text-ink-soft">
          {summary.noShowSettled ? '未出席押金已結算。' : '活動結束後才會結算未出席押金。'}Demo 環境為模擬 MEC。
        </p>
      </div>
    </section>
  );

  if (error) {
    return (
      <div className="space-y-8">
        <PageHeader back={{ href: `/events/${params.id}`, label: '回活動頁' }} title="開獎結果" lead={eventTitle} />
        <Notice tone="info" title="這場抽籤還沒開獎">
          主辦方鎖定名單並開獎後，這裡會公開名單 Root、drand 亂數證明和可以下載的驗證資料。
        </Notice>
        {bondAndDeposits}
      </div>
    );
  }

  if (!bundle) {
    return <Loading>正在載入開獎資料…</Loading>;
  }

  const myResult = myKey ? resultOf(myKey) : null;
  const winners = showAll ? bundle.winners : bundle.winners.slice(0, 10);

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: `/events/${params.id}`, label: '回活動頁' }}
        title="開獎結果"
        lead={
          <>
            {eventTitle && <span className="block font-semibold text-ink">{eventTitle}</span>}
            報名者都用活動專屬的匿名編號表示，不含姓名、電話或原始身分。任何人都能下載資料自己重算。
          </>
        }
        actions={
          <button onClick={downloadBundle} className="btn btn-secondary" data-testid="verify-download">
            下載公開資料
          </button>
        }
      />

      {/* Result board */}
      <section className="stub grid overflow-hidden md:grid-cols-[1fr_20rem]">
        <div className="space-y-5 p-5 sm:p-7">
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge status={bundle.status} />
            <span className="text-[0.9rem] text-ink-soft">演算法 {bundle.algorithmVersion}</span>
          </div>
          <dl className="grid grid-cols-3 gap-4">
            <div>
              <dt className="text-[0.85rem] text-ink-soft">報名</dt>
              <dd className="num text-[2.4rem] font-bold leading-none">{bundle.participantsCount}</dd>
            </div>
            <div>
              <dt className="text-[0.85rem] text-ink-soft">正取</dt>
              <dd className="num text-[2.4rem] font-bold leading-none">{bundle.winnerCount}</dd>
            </div>
            <div>
              <dt className="text-[0.85rem] text-ink-soft">候補</dt>
              <dd className="num text-[2.4rem] font-bold leading-none">{bundle.waitlistCount}</dd>
            </div>
          </dl>
          <p className="text-[0.9rem] text-ink-soft">
            亂數來源 drand {bundle.beacon?.name ?? '—'}，第 <span className="num text-[1rem] text-ink">{bundle.beacon?.round ?? '—'}</span> 回合
          </p>
        </div>
        <div className="perf perf-md-v flex flex-col justify-center gap-3 p-5 sm:p-7" data-testid="verify-my-result">
          {myKey && myResult ? (
            <>
              <div className="text-[0.85rem] text-ink-soft">我的抽籤結果</div>
              <div className="flex items-center gap-3">
                <Ball n={myResult === 'WIN' ? '中' : myResult === 'WAIT' ? '候' : '–'} c={myResult === 'WIN' ? 'yellow' : myResult === 'WAIT' ? 'blue' : 'mute'} size="lg" />
                <span className="t-title text-2xl">{RESULT_TEXT[myResult]}</span>
              </div>
              <button onClick={() => lookupProof(myKey)} className="btn btn-primary" data-testid="verify-my-proof">
                驗證我在名單中
              </button>
            </>
          ) : (
            <>
              <div className="text-[0.85rem] text-ink-soft">我的抽籤結果</div>
              <p className="text-ink-soft">登入並報名這場抽籤後，這裡會直接顯示你的結果。</p>
            </>
          )}
        </div>
      </section>

      {bondAndDeposits}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="sheet space-y-3 p-5 sm:p-6" aria-labelledby="winners">
          <h2 id="winners" className="t-title text-xl">
            正取名單
          </h2>
          <ol className="space-y-1.5">
            {winners.map((w, i) => (
              <li key={w} className="flex items-center gap-3 rounded-lg bg-paper px-3 py-1.5">
                <span className="num w-8 flex-none text-[1.05rem] font-semibold text-ink-soft">{String(i + 1).padStart(2, '0')}</span>
                <span className={`hash min-w-0 flex-1 truncate ${myKey && w.toLowerCase() === myKey.toLowerCase() ? '!text-ink font-bold' : ''}`}>{w}</span>
                <button onClick={() => lookupProof(w)} className="link shrink-0 text-[0.85rem]" data-testid="verify-proof-row">
                  查證明
                </button>
              </li>
            ))}
          </ol>
          {bundle.winners.length > 10 && (
            <button onClick={() => setShowAll(!showAll)} className="link-quiet">
              {showAll ? '只顯示前 10 筆' : `顯示全部 ${bundle.winners.length} 筆`}
            </button>
          )}
        </section>

        <section className="sheet space-y-3 p-5 sm:p-6" aria-labelledby="lookup">
          <h2 id="lookup" className="t-title text-xl">
            查任何一個編號
          </h2>
          <p className="text-[0.925rem] text-ink-soft">
            從正取名單點「查證明」，或貼上任何匿名編號，確認它有沒有在鎖定的報名名單裡，以及抽籤結果。
          </p>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              lookupProof();
            }}
          >
            <label htmlFor="pk" className="sr-only">
              匿名編號
            </label>
            <input
              id="pk"
              type="text"
              value={queryKey}
              onChange={(e) => setQueryKey(e.target.value)}
              placeholder="貼上匿名編號 0x…"
              className="field hash !text-ink"
              data-testid="verify-query"
            />
            <button type="submit" className="btn btn-primary shrink-0">
              查詢
            </button>
          </form>
          {proofSummary && (
            <Notice tone={proofSummary.ok ? 'ok' : 'warn'} testId="verify-proof-result">
              {proofSummary.text}
            </Notice>
          )}
          {proofJson && (
            <details>
              <summary className="cursor-pointer text-[0.9rem] text-ink-soft">看原始證明資料</summary>
              <pre className="hash mt-2 max-h-48 overflow-auto rounded-lg bg-paper p-3">{proofJson}</pre>
            </details>
          )}
        </section>
      </div>

      <section className="sheet space-y-4 p-5 sm:p-7" aria-labelledby="public-data">
        <h2 id="public-data" className="t-title text-xl">
          公開的證明資料
        </h2>
        {[
          { label: '抽籤承諾（開獎前就公開的秘密值雜湊）', val: bundle.seedCommitment },
          { label: '報名名單 Merkle Root', val: bundle.participantMerkleRoot },
          { label: '結果 Merkle Root', val: bundle.resultMerkleRoot },
        ].map((item) => (
          <div key={item.label}>
            <div className="flex items-center justify-between gap-2 text-[0.9rem] text-ink-soft">
              <span>{item.label}</span>
              <button onClick={() => copyVal(item.label, item.val)} className="link text-[0.85rem]">
                {copied === item.label ? '已複製' : '複製'}
              </button>
            </div>
            <div className="hash mt-0.5 !text-ink">{item.val}</div>
          </div>
        ))}
        <div className="rounded-lg bg-paper p-4 text-[0.9rem]">
          <div className="font-semibold">ME Network 鏈上存證</div>
          {bundle.contractAddress && bundle.transactionHash ? (
            <div className="hash mt-1">
              合約 {bundle.contractAddress}，開獎存證交易 {bundle.transactionHash}
            </div>
          ) : netInfo?.realDeploymentCompleted && netInfo.registryContractAddress ? (
            <div className="mt-1 space-y-1">
              <div className="hash">
                ProofRegistry 合約已部署（Chain {netInfo.evmChainId ?? 400}）：{netInfo.registryContractAddress}
              </div>
              {netInfo.registryDeployTxHash && (
                <div className="hash">部署交易 {netInfo.registryDeployTxHash}（這場是本機示範資料，沒有另外送出開獎交易）</div>
              )}
            </div>
          ) : (
            <div className="mt-1 text-ink-soft">尚未完成 ME Network 部署。</div>
          )}
        </div>
        <div>
          <div className="text-[0.9rem] text-ink-soft">用命令列自己重算</div>
          <pre className="hash mt-1 overflow-x-auto rounded-lg bg-ink p-3 !text-white">
            npx tsx cli/fairdrop-verify.ts fairdrop-bundle-{bundle.eventId}.json
          </pre>
        </div>
      </section>

      <p className="text-center">
        <Link href={`/events/${params.id}`} className="link-quiet">
          回活動頁
        </Link>
      </p>
    </div>
  );
}
