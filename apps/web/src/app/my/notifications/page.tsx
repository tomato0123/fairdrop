'use client';

import { useEffect, useState } from 'react';
import { apiFetch, notifyAuthChanged } from '@/lib/api';

interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
}

export default function MyNotificationsPage() {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [err, setErr] = useState('');

  async function load() {
    try {
      const res = await apiFetch<{ items: NotificationItem[] }>('/api/notifications');
      setItems(res.items);
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function markAll() {
    await apiFetch('/api/notifications/read-all', { method: 'POST', body: JSON.stringify({}) });
    notifyAuthChanged();
    load();
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-white">站內通知中心</h1>
        {items.length > 0 && (
          <button
            onClick={markAll}
            className="rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/10"
          >
            全部標記已讀
          </button>
        )}
      </div>

      {err ? (
        <div className="rounded-2xl border border-violet-500/30 bg-violet-500/10 p-5 text-sm text-violet-200">
          請先登入錢包以查看個人通知紀錄。
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-[#12121c] p-6 text-sm text-zinc-400">
          目前尚無通知。
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((n) => (
            <div
              key={n.id}
              className={`rounded-2xl border p-4 text-xs ${
                n.isRead
                  ? 'border-white/5 bg-[#12121c]/60 text-zinc-400'
                  : 'border-violet-500/30 bg-[#151526] text-zinc-100'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">{n.title}</span>
                <span className="text-[11px] text-zinc-500">
                  {new Date(n.createdAt).toLocaleString()}
                </span>
              </div>
              <p className="mt-1">{n.body}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
