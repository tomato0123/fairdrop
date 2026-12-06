'use client';

import { useEffect, useState } from 'react';
import { Loading, PageHeader, SignInPrompt } from '@/components/ui';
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
  const [state, setState] = useState<'loading' | 'ready' | 'signedOut'>('loading');

  async function load() {
    try {
      const res = await apiFetch<{ items: NotificationItem[] }>('/api/notifications');
      setItems(res.items);
      setState('ready');
    } catch {
      setState('signedOut');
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

  const unread = items.filter((n) => !n.isRead).length;

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <PageHeader
        title="通知"
        lead="排隊結果、開獎、遞補、轉讓與押金退回都會通知你。"
        actions={
          unread > 0 ? (
            <button onClick={markAll} className="btn btn-ghost btn-sm">
              全部標為已讀
            </button>
          ) : undefined
        }
      />

      {state === 'loading' && <Loading />}
      {state === 'signedOut' && <SignInPrompt what="查看通知" />}
      {state === 'ready' && items.length === 0 && (
        <div className="sheet p-8 text-center text-ink-soft">目前沒有通知。</div>
      )}
      {items.length > 0 && (
        <ul className="sheet divide-y divide-rule-soft">
          {items.map((n) => (
            <li key={n.id} className="flex gap-4 p-5">
              <span
                className={`mt-2 h-2.5 w-2.5 flex-none rounded-full ${n.isRead ? 'bg-rule' : 'bg-ball ring-2 ring-ball-soft'}`}
                aria-label={n.isRead ? '已讀' : '未讀'}
                role="img"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <span className={n.isRead ? 'text-ink-soft' : 'font-semibold'}>{n.title}</span>
                  <span className="text-[0.8rem] text-ink-soft">{new Date(n.createdAt).toLocaleString('zh-TW')}</span>
                </div>
                <p className="mt-0.5 text-[0.925rem] text-ink-soft">{n.body}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
