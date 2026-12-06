'use client';

import { useEffect, useState } from 'react';
import { ErrorNotice, Loading, Notice, PageHeader } from '@/components/ui';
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
  const [err, setErr] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  async function loadAll() {
    setErr(null);
    setLoading(true);
    try {
      const [ov, ns] = await Promise.all([
        apiFetch<AdminOverview>('/api/admin/overview'),
        apiFetch<Record<string, unknown>>('/api/blockchain/network-status').catch(() => null),
      ]);
      setOverview(ov);
      setNetStatus(ns);
    } catch (e) {
      setErr(e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  return (
    <div className="space-y-8">
      <PageHeader
        title="平台管理"
        lead="檢視身分驗證模式、資格簽章服務、合約部署狀態與稽核紀錄。"
        actions={
          <button onClick={loadAll} className="btn btn-ghost btn-sm">
            重新整理
          </button>
        }
      />

      <Notice tone="info" title="管理員也不能改開獎">
        已完成抽籤的秘密值、報名名單 Root 與中籤結果，平台管理員都無法修改。所有關鍵操作都寫入下方稽核紀錄。
      </Notice>

      {loading && <Loading />}
      {Boolean(err) && <ErrorNotice error={err} />}

      {overview && (
        <dl className="sheet grid divide-y divide-rule-soft sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
          <div className="space-y-1 p-5">
            <dt className="text-[0.85rem] text-ink-soft">ME ID 驗證模式</dt>
            <dd className="text-lg font-bold">{overview.meIdMode === 'demo' ? '示範模式' : '正式 SDK 模式'}</dd>
            <dd className="text-[0.85rem] text-ink-soft">{overview.meIdMode === 'demo' ? '可用示範身分登入' : '需要真實 Meta Earth 簽章'}</dd>
          </div>
          <div className="space-y-1 p-5">
            <dt className="text-[0.85rem] text-ink-soft">資格簽章服務</dt>
            <dd className={`text-lg font-bold ${overview.attesterConfigured ? 'text-refund' : 'text-ball-ink'}`}>
              {overview.attesterConfigured ? '已設定' : '尚未設定私鑰'}
            </dd>
            <dd className="hash truncate">{overview.attesterKeyId}</dd>
          </div>
          <div className="space-y-1 p-5">
            <dt className="text-[0.85rem] text-ink-soft">測試網合約</dt>
            <dd className={`text-lg font-bold ${overview.gateCDeployed ? 'text-refund' : 'text-ball-ink'}`}>
              {overview.gateCDeployed ? '已部署' : '尚未部署'}
            </dd>
            {overview.registryContractAddress && <dd className="hash truncate">{overview.registryContractAddress}</dd>}
            <dd className="text-[0.85rem] text-ink-soft">
              Hub {overview.hubChainId}，EVM {overview.evmChainId}
            </dd>
          </div>
          <div className="space-y-1 p-5">
            <dt className="text-[0.85rem] text-ink-soft">活動與紀錄</dt>
            <dd className="num text-[1.9rem] font-bold leading-tight">
              {overview.eventCount} 場 / {overview.auditLogs.length} 筆
            </dd>
            <dd className="text-[0.85rem] text-ink-soft">存在 API 記憶體，重啟後重置</dd>
          </div>
        </dl>
      )}

      <section className="sheet overflow-hidden" aria-labelledby="audit">
        <h2 id="audit" className="t-title px-5 pt-5 text-xl sm:px-6">
          稽核紀錄（最新 30 筆）
        </h2>
        {!overview || overview.auditLogs.length === 0 ? (
          <p className="p-5 text-ink-soft sm:px-6">目前沒有稽核紀錄。</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-[0.875rem]">
              <thead className="text-ink-soft">
                <tr className="border-b border-rule-soft">
                  <th scope="col" className="px-5 py-2 font-semibold sm:px-6">時間</th>
                  <th scope="col" className="px-3 py-2 font-semibold">動作</th>
                  <th scope="col" className="px-3 py-2 font-semibold">對象</th>
                  <th scope="col" className="px-3 py-2 font-semibold">操作者</th>
                  <th scope="col" className="px-5 py-2 font-semibold sm:px-6">內容</th>
                </tr>
              </thead>
              <tbody>
                {overview.auditLogs.map((log, idx) => (
                  <tr key={log.id ?? `${log.action}-${idx}`} className="border-b border-rule-soft align-top last:border-0">
                    <td className="whitespace-nowrap px-5 py-2 text-ink-soft sm:px-6">
                      {log.createdAt ? new Date(log.createdAt).toLocaleString('zh-TW') : '-'}
                    </td>
                    <td className="px-3 py-2 font-semibold">{log.action}</td>
                    <td className="hash px-3 py-2">
                      {log.targetType}:{log.targetId.slice(0, 14)}
                    </td>
                    <td className="hash px-3 py-2">
                      {log.actorId.slice(0, 12)}（{log.actorRole}）
                    </td>
                    <td className="hash px-5 py-2 sm:px-6">{log.summaryJson}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <details className="sheet p-5 sm:p-6">
        <summary className="cursor-pointer font-semibold">ME Network 連線細節</summary>
        {netStatus ? (
          <pre className="hash mt-3 overflow-x-auto whitespace-pre-wrap rounded-lg bg-paper p-4">{JSON.stringify(netStatus, null, 2)}</pre>
        ) : (
          <p className="mt-2 text-ink-soft">取不到後端網路狀態。</p>
        )}
      </details>
    </div>
  );
}
