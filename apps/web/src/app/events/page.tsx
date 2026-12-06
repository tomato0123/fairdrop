'use client';

import { useEffect, useState } from 'react';
import { EventStub, type EventListItem } from '@/components/EventStub';
import { ErrorNotice, Loading, PageHeader } from '@/components/ui';
import { apiFetch } from '@/lib/api';

export default function EventsPage() {
  const [events, setEvents] = useState<EventListItem[]>([]);
  const [mode, setMode] = useState<string>('');
  const [status, setStatus] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (mode) params.set('allocationMode', mode);
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    apiFetch<{ items: EventListItem[] }>(`/api/events?${params.toString()}`)
      .then((r) => {
        setEvents(r.items);
        setError(null);
      })
      .catch((e) => {
        setEvents([]);
        setError(e);
      })
      .finally(() => setLoading(false));
  }, [mode, status, search]);

  const filtered = Boolean(mode || status || search);

  return (
    <div className="space-y-8">
      <PageHeader title="活動" lead="每場活動的票區、名額、押金與開獎規則都在購買前公開，發布後不能更改。" />

      <form role="search" className="grid gap-3 sm:grid-cols-[1fr_auto_auto]" onSubmit={(e) => e.preventDefault()}>
        <label className="sr-only" htmlFor="ev-search">
          搜尋活動
        </label>
        <input
          id="ev-search"
          type="search"
          placeholder="搜尋活動名稱或場地"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="field"
        />
        <label className="sr-only" htmlFor="ev-mode">
          分配方式
        </label>
        <select id="ev-mode" value={mode} onChange={(e) => setMode(e.target.value)} className="field sm:w-48">
          <option value="">全部分配方式</option>
          <option value="FASTPASS">先到先得</option>
          <option value="HYBRID">先到先得＋抽籤</option>
          <option value="LUCKYDRAW">公開抽籤</option>
        </select>
        <label className="sr-only" htmlFor="ev-status">
          狀態
        </label>
        <select id="ev-status" value={status} onChange={(e) => setStatus(e.target.value)} className="field sm:w-44">
          <option value="">全部狀態</option>
          <option value="SALES_OPEN">售票中</option>
          <option value="REGISTRATION_OPEN">抽籤報名中</option>
          <option value="RESULT_PUBLISHED">已開獎</option>
          <option value="PUBLISHED">已發布</option>
        </select>
      </form>

      {Boolean(error) && <ErrorNotice error={error} />}

      {loading ? (
        <Loading>正在找活動…</Loading>
      ) : events.length === 0 && !error ? (
        <div className="sheet p-8 text-center">
          <p className="font-semibold">{filtered ? '沒有符合條件的活動' : '目前還沒有活動'}</p>
          {filtered && (
            <button
              className="btn btn-ghost mt-4"
              onClick={() => {
                setMode('');
                setStatus('');
                setSearch('');
              }}
            >
              清除篩選
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {events.map((ev, i) => (
            <EventStub key={ev.id} ev={ev} serial={i + 1} />
          ))}
        </div>
      )}
    </div>
  );
}
