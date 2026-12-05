'use client';

import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, notifyAuthChanged } from '@/lib/api';

declare global {
  interface Window {
    ethereum?: {
      request(args: { method: string; params?: unknown[] }): Promise<unknown>;
    };
  }
}

export default function MyProfilePage() {
  const [user, setUser] = useState<{ id: string; address: string; role: string } | null>(null);
  const [meIdMode, setMeIdMode] = useState<'sdk' | 'demo'>('sdk');
  const [meIdStatus, setMeIdStatus] = useState<Record<string, unknown> | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [error, setError] = useState<string>('');

  async function refresh() {
    try {
      const net = await apiFetch<{ meIdMode: 'sdk' | 'demo' }>('/api/blockchain/network-status');
      setMeIdMode(net.meIdMode);
    } catch {
      // ignore
    }
    try {
      const r = await apiFetch<{ user: { id: string; address: string; role: string } }>('/api/auth/me');
      setUser(r.user);
    } catch {
      setUser(null);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function connectEip1193Wallet() {
    setError('');
    setStatusMsg('');
    if (!window.ethereum) {
      setError('未偵測到瀏覽器錢包（如 MetaMask）。請安裝錢包擴充套件後重試。');
      return;
    }
    try {
      const accounts = (await window.ethereum.request({
        method: 'eth_requestAccounts',
      })) as string[];
      const address = accounts[0];
      const { nonce, message } = await apiFetch<{ nonce: string; message: string }>(
        '/api/auth/nonce',
        { method: 'POST', body: JSON.stringify({ address }) }
      );
      const signature = (await window.ethereum.request({
        method: 'personal_sign',
        params: [message, address],
      })) as string;

      const verified = await apiFetch<{ user: { id: string; address: string; role: string } }>(
        '/api/auth/verify-signature',
        {
          method: 'POST',
          body: JSON.stringify({ address, nonce, signature, addressType: 'eth' }),
        }
      );
      setUser(verified.user);
      setMeIdStatus(null);
      notifyAuthChanged();
      setStatusMsg('EIP-1193 錢包簽章登入成功！');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function demoLogin(persona: 'alice' | 'bob' | 'organizer') {
    setError('');
    setStatusMsg('');
    try {
      const res = await apiFetch<{
        isDemo: boolean;
        user: { id: string; address: string; role: string };
      }>('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ persona }),
      });
      setUser(res.user);
      setMeIdStatus(null);
      notifyAuthChanged();
      setStatusMsg(`已切換為 DEMO 測試身分（${persona.toUpperCase()}）— 僅供本地功能展示，非真實 ME ID。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function logout() {
    await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    setUser(null);
    setMeIdStatus(null);
    notifyAuthChanged();
    setStatusMsg('已登出目前錢包 Session。');
  }

  async function checkMeId() {
    setError('');
    try {
      const res = await apiFetch<Record<string, unknown>>('/api/identity/status');
      setMeIdStatus(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-white">個人中心 & ME ID 資格驗證</h1>
        <StatusBadge status={meIdMode === 'demo' ? 'DEMO' : 'SDK'} />
      </div>

      <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-white">錢包連線狀態</div>
            <div className="mt-1 font-mono text-xs text-zinc-400">
              {user ? `已登入：${user.address}（User ID: ${user.id.slice(0, 8)}...）` : '尚未連接錢包'}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={connectEip1193Wallet}
              className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
            >
              連接 MetaMask / EIP-1193 錢包
            </button>
            {user && (
              <>
                <button
                  onClick={checkMeId}
                  className="rounded-xl border border-blue-500/30 bg-blue-500/10 px-4 py-2 text-sm font-medium text-blue-300 hover:bg-blue-500/20"
                >
                  查詢 ME ID 狀態
                </button>
                <button
                  onClick={logout}
                  className="rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-zinc-300 hover:bg-white/10"
                >
                  登出
                </button>
              </>
            )}
          </div>
        </div>

        {meIdMode === 'demo' ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
            <div className="text-xs font-semibold text-amber-200">
              DEMO 測試帳號快速切換（ME_ID_MODE=demo，非真實鏈上 ME ID）
            </div>
            <p className="text-[11px] text-amber-100/80">
              供無安裝錢包擴充套件或測試「Alice → Bob 兩步驟官方票券轉讓」時使用：
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                onClick={() => demoLogin('alice')}
                className="rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/30"
              >
                切換為 Alice (0x1111...1111)
              </button>
              <button
                onClick={() => demoLogin('bob')}
                className="rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/30"
              >
                切換為 Bob (0x2222...2222)
              </button>
              <button
                onClick={() => demoLogin('organizer')}
                className="rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/30"
              >
                切換為 Organizer (0x3333...3333)
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 p-3 text-xs text-blue-200">
            目前為真實 ME SDK 模式（<code>ME_ID_MODE=sdk</code>），所有查詢均直連 Meta Earth Hub
            Testnet，不使用任何假資料。
          </div>
        )}

        {statusMsg && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
            {statusMsg}
          </div>
        )}
        {error && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
            {error}
          </div>
        )}
        {meIdStatus && (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-zinc-300">ME ID 查詢結果</div>
            <pre className="overflow-x-auto rounded-xl bg-black/40 p-4 font-mono text-xs text-zinc-200">
              {JSON.stringify(meIdStatus, null, 2)}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
