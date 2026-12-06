'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EventStub, type EventListItem } from '@/components/EventStub';
import { Ball, ErrorNotice, Loading, SectionTitle, type BallColor } from '@/components/ui';
import { apiFetch } from '@/lib/api';

const HOW: Array<{ c: BallColor; title: string; body: string }> = [
  { c: 'yellow', title: '確認是真人', body: '用 ME ID 驗證，一個人在一場活動只有一次機會，開再多帳號也沒用。' },
  { c: 'blue', title: '排隊或報名抽籤', body: '同時鎖一筆小押金（示範為模擬 MEC），黃牛囤票就要押一大筆錢。' },
  { c: 'red', title: '公開開獎', body: '主辦方事先封存秘密值，再混入公開的 drand 亂數。任何人都能自己重算結果。' },
  { c: 'green', title: '入場退押金', body: '現場掃 QR Code 入場，押金就退回。沒到場的押金會沒收。' },
];

// Balls piled at the bottom of the draw box: [number, color, left%, top%] (relative to the glass)
const RESTING: Array<[string, BallColor, number, number]> = [
  ['12', 'blue', 3, 78],
  ['03', 'red', 21, 79],
  ['28', 'green', 39, 78],
  ['19', 'yellow', 57, 79],
  ['44', 'ink', 75, 78],
  ['41', 'ink', 12, 62],
  ['06', 'yellow', 30, 61],
  ['33', 'blue', 48, 62],
  ['15', 'red', 66, 61],
  ['21', 'green', 22, 45],
  ['38', 'yellow', 56, 46],
];

export default function HomePage() {
  const [events, setEvents] = useState<EventListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    apiFetch<{ items: EventListItem[] }>('/api/events')
      .then((res) => setEvents(res.items))
      .catch(setError)
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-16">
      <section className="grid items-center gap-10 pt-2 md:grid-cols-[1.25fr_1fr]">
        <div className="space-y-6">
          <h1 className="t-display text-[2.3rem] leading-[1.18] text-ink sm:text-[3.1rem]">
            一人一張籤，
            <br />
            開獎過程人人都能查。
          </h1>
          <p className="prose-w text-[1.05rem] text-ink-soft">
            FairDrop 是防黃牛的抽籤與售票平台。每個真人只能參加一次，抽籤結果公開、可以自己重算；報名時鎖一筆押金，入場就退。囤票的人沒辦法用人頭帳號，也押不起那麼多押金。
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/events" className="btn btn-primary btn-lg" data-testid="home-browse">
              看看有哪些活動
            </Link>
            <Link href="/organizer/events/create" className="link-quiet">
              我是主辦方，想辦一場活動
            </Link>
          </div>
        </div>

        <div className="drawbox" aria-hidden>
          <div className="drawbox-glass">
            {RESTING.map(([n, c, left, top]) => (
              <span key={n} className="ball ball-lg" data-c={c === 'yellow' ? undefined : c} style={{ left: `${left}%`, top: `${top}%` }}>
                {n}
              </span>
            ))}
          </div>
          <div className="drawbox-slot" />
          <div className="drawbox-base" />
          <div className="drawbox-label">公開抽籤箱</div>
          <span className="ball drawn" style={{ left: 'calc(50% - 2.6rem)', top: '-6%', width: '5.2rem', height: '5.2rem', fontSize: '2.4rem' }}>
            07
          </span>
        </div>
      </section>

      <section aria-labelledby="how" className="space-y-6">
        <SectionTitle>
          <span id="how">從報名到入場</span>
        </SectionTitle>
        <ol className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {HOW.map((s, i) => (
            <li key={s.title} className="relative flex gap-4 lg:flex-col lg:gap-3">
              {i < HOW.length - 1 && (
                <span className="absolute left-[3.5rem] right-0 top-[1.1rem] hidden border-t-2 border-dashed border-rule lg:block" aria-hidden />
              )}
              <Ball n={i + 1} c={s.c} className="relative" />
              <div>
                <div className="font-semibold text-ink">{s.title}</div>
                <p className="mt-1 text-[0.925rem] text-ink-soft">{s.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="now" className="space-y-5">
        <SectionTitle aside={<Link href="/events" className="link">全部活動</Link>}>
          <span id="now">現在可以參加</span>
        </SectionTitle>
        {loading && <Loading>正在載入活動…</Loading>}
        {Boolean(error) && <ErrorNotice error={error} />}
        <div className="space-y-5">
          {events.map((ev, i) => (
            <EventStub key={ev.id} ev={ev} serial={i + 1} />
          ))}
        </div>
      </section>
    </div>
  );
}
