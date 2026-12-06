'use client';

import { useEffect, useState } from 'react';
import { Ball, ErrorNotice, Notice, PageHeader, type BallColor } from '@/components/ui';
import { apiFetch, notifyAuthChanged } from '@/lib/api';

declare global {
  interface Window {
    ethereum?: {
      request(args: { method: string; params?: unknown[] }): Promise<unknown>;
    };
  }
}

type Persona = 'alice' | 'bob' | 'organizer';

const PERSONAS: Array<{ id: Persona; name: string; role: string; addr: string; c: BallColor }> = [
  { id: 'alice', name: 'Alice', role: '參加者', addr: '0x1111…1111', c: 'yellow' },
  { id: 'bob', name: 'Bob', role: '參加者', addr: '0x2222…2222', c: 'blue' },
  { id: 'organizer', name: 'Organizer', role: '主辦方（示範活動都屬於這個帳號）', addr: '0x3333…3333', c: 'red' },
];

interface User {
  id: string;
  address: string;
  role: string;
  displayName?: string;
}

export default function MyProfilePage() {
  const [user, setUser] = useState<User | null>(null);
  const [meIdMode, setMeIdMode] = useState<'sdk' | 'demo'>('sdk');
  const [meIdStatus, setMeIdStatus] = useState<Record<string, unknown> | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState('');

  async function refresh() {
    try {
      const net = await apiFetch<{ meIdMode: 'sdk' | 'demo' }>('/api/blockchain/network-status');
      setMeIdMode(net.meIdMode);
    } catch {
      // ignore
    }
    try {
      const r = await apiFetch<{ user: User }>('/api/auth/me');
      setUser(r.user);
    } catch {
      setUser(null);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function connectEip1193Wallet() {
    setError(null);
    setStatusMsg('');
    if (!window.ethereum) {
      setError(new Error('找不到瀏覽器錢包（例如 MetaMask）。請先安裝錢包擴充功能再試一次。'));
      return;
    }
    setBusy('wallet');
    try {
      const accounts = (await window.ethereum.request({
        method: 'eth_requestAccounts',
      })) as string[];
      const address = accounts[0];
      const { nonce, message } = await apiFetch<{ nonce: string; message: string }>('/api/auth/nonce', {
        method: 'POST',
        body: JSON.stringify({ address }),
      });
      const signature = (await window.ethereum.request({
        method: 'personal_sign',
        params: [message, address],
      })) as string;

      const verified = await apiFetch<{ user: User }>('/api/auth/verify-signature', {
        method: 'POST',
        body: JSON.stringify({ address, nonce, signature, addressType: 'eth' }),
      });
      setUser(verified.user);
      setMeIdStatus(null);
      notifyAuthChanged();
      setStatusMsg('錢包簽章登入成功。');
    } catch (e) {
      setError(e);
    } finally {
      setBusy('');
    }
  }

  async function demoLogin(persona: Persona) {
    setError(null);
    setStatusMsg('');
    setBusy(persona);
    try {
      const res = await apiFetch<{ isDemo: boolean; user: User }>('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ persona }),
      });
      setUser(res.user);
      setMeIdStatus(null);
      notifyAuthChanged();
      setStatusMsg(`已登入示範帳號 ${PERSONAS.find((p) => p.id === persona)?.name}。這是本機示範身分，不是真實 ME ID。`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy('');
    }
  }

  async function logout() {
    await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    setUser(null);
    setMeIdStatus(null);
    notifyAuthChanged();
    setStatusMsg('已登出。');
  }

  async function verifyMeId() {
    if (!user) return;
    setError(null);
    setStatusMsg('');
    setBusy('verify');
    try {
      const res = await apiFetch<Record<string, unknown>>('/api/identity/me-id/verify', {
        method: 'POST',
        body: JSON.stringify({ address: user.address, addressType: 'eth' }),
      });
      setMeIdStatus(res);
      setStatusMsg(res.eligible ? 'ME ID 驗證通過，可以參加需要 ME ID 的活動。' : 'ME ID 尚未通過驗證。');
    } catch (e) {
      setError(e);
    } finally {
      setBusy('');
    }
  }

  async function checkMeId() {
    setError(null);
    try {
      const res = await apiFetch<Record<string, unknown>>('/api/identity/status');
      setMeIdStatus(res);
    } catch (e) {
      setError(e);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <PageHeader
        title="我的帳戶"
        lead="登入後就能購票、報名抽籤、查看押金。每個 ME ID 在每場活動只能參加一次。"
        actions={
          <span className="tag" data-tone={meIdMode === 'demo' ? 'warn' : 'info'}>
            {meIdMode === 'demo' ? '示範模式' : 'ME SDK 正式模式'}
          </span>
        }
      />

      {statusMsg && (
        <Notice tone="ok" testId="login-status">
          {statusMsg}
        </Notice>
      )}
      {Boolean(error) && <ErrorNotice error={error} />}

      {user && (
        <section className="stub grid overflow-hidden md:grid-cols-[1fr_auto]" aria-label="目前登入的帳號" data-testid="account-card">
          <div className="min-w-0 space-y-1 p-5 sm:p-6">
            <div className="text-[0.85rem] text-ink-soft">目前登入</div>
            <div className="t-title text-xl">{user.displayName ?? '錢包帳號'}</div>
            <div className="hash">{user.address}</div>
          </div>
          <div className="perf perf-md-v flex flex-wrap items-center gap-2 p-5 sm:p-6 md:flex-col md:items-stretch">
            <button onClick={verifyMeId} disabled={busy === 'verify'} className="btn btn-primary" data-testid="meid-verify">
              {busy === 'verify' ? '驗證中…' : '完成 ME ID 驗證'}
            </button>
            <button onClick={checkMeId} className="btn btn-ghost btn-sm">
              查詢 ME ID 狀態
            </button>
            <button onClick={logout} className="btn btn-ghost btn-sm" data-testid="logout">
              登出
            </button>
          </div>
        </section>
      )}

      {meIdStatus && (
        <details className="sheet p-5" open>
          <summary className="cursor-pointer font-semibold">ME ID 查詢結果</summary>
          <pre className="hash mt-3 overflow-x-auto whitespace-pre-wrap rounded-lg bg-paper p-4">{JSON.stringify(meIdStatus, null, 2)}</pre>
        </details>
      )}

      {meIdMode === 'demo' ? (
        <section className="space-y-4" aria-labelledby="demo-login">
          <div>
            <h2 id="demo-login" className="t-title text-xl">
              Demo 快速登入
            </h2>
            <p className="mt-1 text-ink-soft">不用安裝錢包，選一個示範身分就能體驗完整流程。Alice 和 Bob 可以互相轉讓票。</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            {PERSONAS.map((p) => {
              const current = user?.address?.toLowerCase().startsWith(p.addr.slice(0, 6).toLowerCase());
              return (
                <button
                  key={p.id}
                  onClick={() => demoLogin(p.id)}
                  disabled={Boolean(busy)}
                  data-testid={`login-${p.id}`}
                  aria-pressed={Boolean(current)}
                  className={`stub flex items-center gap-4 p-4 text-left transition hover:-translate-y-0.5 disabled:opacity-60 ${
                    current ? 'outline outline-[3px] outline-ball' : ''
                  }`}
                >
                  <Ball n={p.name[0]} c={p.c} size="lg" />
                  <span className="min-w-0">
                    <span className="block text-[1.1rem] font-bold">{busy === p.id ? '登入中…' : p.name}</span>
                    <span className="block text-[0.85rem] text-ink-soft">{p.role}</span>
                    <span className="num block text-[0.95rem] tracking-wider text-ink-soft">{p.addr}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <Notice tone="info">
          目前是真實 ME SDK 模式（ME_ID_MODE=sdk），所有查詢都直接連到 Meta Earth 測試網，不使用示範資料。
        </Notice>
      )}

      <section className="sheet flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6" aria-labelledby="wallet-login">
        <div>
          <h2 id="wallet-login" className="font-semibold">
            用錢包登入
          </h2>
          <p className="text-[0.925rem] text-ink-soft">支援 MetaMask 等 EIP-1193 錢包，用簽章證明地址是你的，不會花費任何費用。</p>
        </div>
        <button onClick={connectEip1193Wallet} disabled={busy === 'wallet'} className="btn btn-secondary" data-testid="login-wallet">
          {busy === 'wallet' ? '等待錢包簽章…' : '連接錢包'}
        </button>
      </section>
    </div>
  );
}
