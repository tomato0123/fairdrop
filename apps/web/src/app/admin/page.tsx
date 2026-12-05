'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

interface AuditLogEntry {
  id?: string;
  actorId: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  summaryJson: string;
  createdAt?: string;
}

interface AdminOverview {
  meIdMode: string;
  attesterKeyId: string;
  attesterConfigured: boolean;
  hubChainId: string;
  evmChainId: number;
  gateCDeployed: boolean;
  registryContractAddress?: string;
  ticket721ContractAddress?: string;
  eventCount: number;
  auditLogs: AuditLogEntry[];
}

export default function AdminPage() {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [netStatus, setNetStatus] = useState<Record<string, unknown> | null>(null);
  const [err, setErr] = useState('');

  async function loadAll() {
    setErr('');
    try {
      const [ov, ns] = await Promise.all([
        apiFetch<AdminOverview>('/api/admin/overview'),
        apiFetch<Record<string, unknown>>('/api/blockchain/network-status').catch(() => null),
      ]);
      setOverview(ov);
      setNetStatus(ns);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">平台管理員後台（Admin Console）</h1>
          <p className="mt-1 text-xs text-zinc-400">
            檢視 ME ID 驗證模式、Attester 簽章設定、Gate C 測試網上鏈狀態與平台稽核紀錄（Audit Logs）。
          </p>
        </div>
        <button
          onClick={loadAll}
          className="rounded-xl border border-white/15 px-3 py-2 text-xs text-zinc-200 hover:bg-white/10"
        >
          重新整理狀態
        </button>
      </div>

      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
        管理員權限限制（PRD §20.2）：平台管理員<strong>不得直接修改</strong>已完成抽籤的
        Seed、參與名單 Merkle Root 或中籤結果。所有關鍵操作皆不可逆並寫入下方 Audit Logs。
      </div>

      {err && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
          取得管理資訊失敗：{err}
        </div>
      )}

      {overview && (
        <div className="grid gap-4 sm:grid-cols-4">
          <div className="rounded-2xl border border-white/10 bg-[#12121c] p-4">
            <div className="text-xs text-zinc-400">ME ID 驗證模式</div>
            <div className="mt-1 text-lg font-bold text-white">
              {overview.meIdMode === 'demo' ? '示範模式 (demo)' : '正式 SDK 模式 (sdk)'}
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">
              {overview.meIdMode === 'demo'
                ? '支援展示用示範身分登入'
                : '強制真實 Meta Earth 簽章驗證'}
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#12121c] p-4">
            <div className="text-xs text-zinc-400">Attester 簽章服務</div>
            <div className="mt-1 text-lg font-bold text-emerald-300">
              {overview.attesterConfigured ? '已設定 (secp256k1)' : '待設定私鑰'}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-zinc-500">
              Key ID: {overview.attesterKeyId}
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#12121c] p-4">
            <div className="text-xs text-zinc-400">Gate C 智能合約上鏈</div>
            <div
              className={`mt-1 text-lg font-bold ${
                overview.gateCDeployed ? 'text-emerald-300' : 'text-amber-300'
              }`}
            >
              {overview.gateCDeployed ? '已部署 (PASS)' : 'BLOCKED（待測試代幣）'}
            </div>
            {overview.registryContractAddress && (
              <div className="mt-1 truncate font-mono text-[11px] text-zinc-400">
                Registry: {overview.registryContractAddress}
              </div>
            )}
            <div className="mt-1 text-[11px] text-zinc-500">
              Hub {overview.hubChainId} · EVM {overview.evmChainId}
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#12121c] p-4">
            <div className="text-xs text-zinc-400">平台活動總數 / 稽核紀錄</div>
            <div className="mt-1 text-lg font-bold text-white">
              {overview.eventCount} 場 / {overview.auditLogs.length} 筆
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">資料來源：PostgreSQL + 記憶體狀態</div>
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3">
        <h2 className="text-sm font-semibold text-white">系統稽核紀錄（Audit Logs，最新 30 筆）</h2>
        {!overview || overview.auditLogs.length === 0 ? (
          <div className="py-4 text-xs text-zinc-400">目前尚無稽核紀錄。</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-zinc-400">
                <tr>
                  <th className="py-2 pr-3">時間</th>
                  <th className="py-2 pr-3">動作 Action</th>
                  <th className="py-2 pr-3">目標</th>
                  <th className="py-2 pr-3">操作者 Actor</th>
                  <th className="py-2">摘要 Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-zinc-200">
                {overview.auditLogs.map((log, idx) => (
                  <tr key={log.id ?? `${log.action}-${idx}`}>
                    <td className="py-2 pr-3 whitespace-nowrap text-zinc-400">
                      {log.createdAt ? new Date(log.createdAt).toLocaleString('zh-TW') : '-'}
                    </td>
                    <td className="py-2 pr-3 font-mono text-violet-300">{log.action}</td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-zinc-400">
                      {log.targetType}:{log.targetId.slice(0, 14)}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      {log.actorId.slice(0, 12)} ({log.actorRole})
                    </td>
                    <td className="py-2 font-mono text-[11px] text-zinc-400 break-all">
                      {log.summaryJson}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-5 space-y-3">
        <h2 className="text-sm font-semibold text-white">ME Network 鏈上同步與節點回報明細</h2>
        {netStatus ? (
          <pre className="overflow-x-auto rounded-xl bg-black/40 p-4 font-mono text-xs text-zinc-200">
            {JSON.stringify(netStatus, null, 2)}
          </pre>
        ) : (
          <div className="text-xs text-zinc-400">無法取得後端網路狀態</div>
        )}
      </div>
    </div>
  );
}
