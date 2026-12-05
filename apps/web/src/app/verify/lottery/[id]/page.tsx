'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch } from '@/lib/api';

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
  const [netInfo, setNetInfo] = useState<ChainNetworkInfo | null>(null);
  const [queryKey, setQueryKey] = useState('');
  const [proofJson, setProofJson] = useState<string | null>(null);
  const [proofSummary, setProofSummary] = useState<{ ok: boolean; text: string } | null>(null);
  const [myKey, setMyKey] = useState<string | null>(null);
  const [copied, setCopied] = useState<string>('');
  const [error, setError] = useState<string>('');

  useEffect(() => {
    apiFetch<LotteryBundle>(`/api/events/${params.id}/lottery/verify-bundle`)
      .then(setBundle)
      .catch((e) => setError(e.message));
    apiFetch<{ myParticipantKey?: string }>(`/api/events/${params.id}/lottery`)
      .then((l) => setMyKey(l.myParticipantKey ?? null))
      .catch(() => setMyKey(null));
    apiFetch<ChainNetworkInfo>('/api/blockchain/network-status')
      .then(setNetInfo)
      .catch(() => setNetInfo(null));
  }, [params.id]);

  function copyVal(label: string, val: string) {
    navigator.clipboard?.writeText(val);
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

  function resultOf(key: string): string {
    const k = key.toLowerCase();
    if (!bundle) return '';
    if (bundle.winners.some((w) => w.toLowerCase() === k)) return '正取（中籤）';
    if (bundle.waitlist?.some((w) => w.toLowerCase() === k)) return '候補';
    return '未中籤';
  }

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
      setProofSummary({
        ok: rootMatches,
        text: rootMatches
          ? `此識別碼確實在已鎖定的報名名單中（Merkle Proof 共 ${res.proof.length} 層，與公開的名單 Root 一致）。抽籤結果：${resultOf(key)}`
          : 'Proof 的 Root 與公開名單 Root 不一致，請下載 Bundle 自行重算。',
      });
      setProofJson(JSON.stringify(res, null, 2));
    } catch (e) {
      setProofSummary({ ok: false, text: '查無此識別碼：它不在本場抽籤的報名名單中。' });
      setProofJson(e instanceof Error ? e.message : String(e));
    }
  }

  if (error) {
    return (
      <div className="space-y-4">
        <Link href={`/events/${params.id}`} className="text-xs text-zinc-400 hover:text-white">
          ← 返回活動頁
        </Link>
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-6 text-sm text-amber-200">
          此活動尚未執行完成公開抽籤（{error}）。主辦方完成「鎖定名單 → 執行抽籤」後，此頁面即會顯示
          Merkle Root、drand 信標證明與可下載的驗證 Bundle。
        </div>
      </div>
    );
  }

  if (!bundle) {
    return <div className="text-sm text-zinc-400">載入抽籤驗證資料中...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">公開抽籤驗證（Verifiable Lottery Proof）</h1>
          <p className="text-xs text-zinc-400">
            所有參與者識別碼皆經活動專屬 HMAC 去識別化，不包含任何真實姓名、電話或原始 DID。
          </p>
        </div>
        <button
          onClick={downloadBundle}
          className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
        >
          下載公開驗證 JSON Bundle
        </button>
      </div>

      <div className="grid gap-4 rounded-2xl border border-white/10 bg-[#12121c] p-6 text-xs sm:grid-cols-2">
        <div>
          <span className="text-zinc-400">演算法版本：</span>
          <span className="font-mono text-white">{bundle.algorithmVersion}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-zinc-400">抽籤狀態：</span>
          <StatusBadge status={bundle.status} />
        </div>
        <div>
          <span className="text-zinc-400">有效報名 / 正取 / 候補：</span>
          <span className="font-semibold text-white">
            {bundle.participantsCount} / {bundle.winnerCount} / {bundle.waitlistCount}
          </span>
        </div>
        <div>
          <span className="text-zinc-400">外部隨機信標（drand）：</span>
          <span className="font-mono text-white">
            {bundle.beacon?.name ?? '-'} · Round #{bundle.beacon?.round ?? '-'}
          </span>
        </div>

        {[
          { label: 'Seed Commitment (SHA-256 Domain Separated)', val: bundle.seedCommitment, color: 'text-violet-300' },
          { label: 'Participant Merkle Root', val: bundle.participantMerkleRoot, color: 'text-blue-300' },
          { label: 'Result Merkle Root', val: bundle.resultMerkleRoot, color: 'text-emerald-300' },
        ].map((item) => (
          <div key={item.label} className="sm:col-span-2">
            <div className="flex items-center justify-between text-zinc-400">
              <span>{item.label}</span>
              <button
                onClick={() => copyVal(item.label, item.val)}
                className="text-[11px] text-zinc-400 hover:text-white"
              >
                {copied === item.label ? '已複製 ✓' : '複製'}
              </button>
            </div>
            <div className={`mt-1 break-all font-mono ${item.color}`}>{item.val}</div>
          </div>
        ))}

        <div className="sm:col-span-2 rounded-xl border border-white/10 bg-black/30 p-3">
          <div className="text-zinc-400">ME Network 鏈上存證狀態：</div>
          {bundle.contractAddress && bundle.transactionHash ? (
            <div className="mt-1 font-mono text-emerald-300">
              合約：{bundle.contractAddress} · 本場開獎存證 Tx：{bundle.transactionHash}
            </div>
          ) : netInfo?.realDeploymentCompleted && netInfo.registryContractAddress ? (
            <div className="mt-1 space-y-1">
              <div className="font-mono text-emerald-300">
                ProofRegistry 合約已部署（Chain {netInfo.evmChainId ?? 400}）：
                {netInfo.registryContractAddress}
              </div>
              {netInfo.registryDeployTxHash && (
                <div className="break-all font-mono text-[11px] text-zinc-400">
                  部署交易 Tx：{netInfo.registryDeployTxHash}（此場次為本地 Demo 種子資料，未單獨發送開獎寫入交易）
                </div>
              )}
            </div>
          ) : (
            <div className="mt-1 text-amber-300">
              尚未完成 ME Network 真實部署（Gate C 待取得 Testnet MEC 後寫入，絕不使用假 Hash 替代）
            </div>
          )}
        </div>
      </div>

      {myKey && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-500/30 bg-violet-500/10 p-5">
          <div>
            <div className="text-xs text-violet-200/80">我的抽籤結果</div>
            <div className="mt-1 text-lg font-bold text-white">{resultOf(myKey)}</div>
          </div>
          <button
            onClick={() => lookupProof(myKey)}
            className="rounded-xl border border-violet-400/40 px-3 py-2 text-xs text-violet-100 hover:bg-violet-500/20"
          >
            驗證我在名單中
          </button>
        </div>
      )}

      <div className="grid gap-5 md:grid-cols-2">
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-white">
            正取名單（前 {Math.min(10, bundle.winners.length)} 筆）
          </h2>
          <div className="max-h-52 space-y-1 overflow-y-auto font-mono text-[11px] text-emerald-300">
            {bundle.winners.map((w, i) => (
              <div key={w} className="flex items-center justify-between gap-2 rounded bg-black/25 px-2 py-1">
                <span className="truncate">
                  #{i + 1} {w}
                </span>
                <button
                  onClick={() => lookupProof(w)}
                  className="shrink-0 text-[10px] text-zinc-400 hover:text-white"
                >
                  查 Proof
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-white">個人 Merkle Proof 查詢</h2>
          <div className="flex gap-2">
            <input
              type="text"
              value={queryKey}
              onChange={(e) => setQueryKey(e.target.value)}
              placeholder="輸入或從正取名單點選「查 Proof」(0x...)"
              className="flex-1 rounded-xl border border-white/15 bg-black/30 px-3 py-2 font-mono text-xs text-white"
            />
            <button
              onClick={() => lookupProof()}
              className="rounded-xl bg-violet-600 px-3 py-2 text-xs font-medium text-white hover:bg-violet-500"
            >
              查詢
            </button>
          </div>
          {proofSummary && (
            <div
              className={`rounded-xl border p-3 text-xs ${
                proofSummary.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              }`}
            >
              {proofSummary.text}
            </div>
          )}
          {proofJson && (
            <pre className="max-h-40 overflow-auto rounded-xl bg-black/40 p-3 font-mono text-[11px] text-zinc-200">
              {proofJson}
            </pre>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6">
        <h2 className="text-sm font-semibold text-white">第三方獨立重算 CLI 指令</h2>
        <pre className="mt-2 overflow-x-auto rounded-xl bg-black/50 p-3 font-mono text-xs text-zinc-300">
          npx tsx cli/fairdrop-verify.ts fairdrop-bundle-{bundle.eventId}.json
        </pre>
      </div>
    </div>
  );
}
