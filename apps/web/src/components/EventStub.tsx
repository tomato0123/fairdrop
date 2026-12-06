import Link from 'next/link';
import { StatusBadge } from '@/components/StatusBadge';
import { mec } from '@/lib/deposits';
import { formatEventDate, summarizeTicketTypes, type TicketTypeLike } from '@/lib/ticket-summary';

export interface EventListItem {
  id: string;
  title: string;
  description?: string;
  venue: string;
  eventDate: string;
  allocationMode: 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';
  status: string;
  depositAmountMec?: string;
  ticketTypes: TicketTypeLike[];
}

/** One event printed as a ticket: body on the left, tear-off stub with price on the right. */
export function EventStub({ ev, serial }: { ev: EventListItem; serial?: number }) {
  const sum = summarizeTicketTypes(ev.ticketTypes);
  const deposit = Number(ev.depositAmountMec ?? 0);
  return (
    <Link
      href={`/events/${ev.id}`}
      data-testid="event-card"
      className="stub group grid overflow-hidden transition hover:-translate-y-0.5 md:grid-cols-[1fr_15rem]"
    >
      <div className="min-w-0 space-y-2.5 p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={ev.allocationMode} />
          <StatusBadge status={ev.status} />
        </div>
        <h3 className="t-title text-[1.3rem] text-ink group-hover:underline group-hover:decoration-ball group-hover:decoration-[3px] group-hover:underline-offset-4">
          {ev.title}
        </h3>
        {ev.description && <p className="line-clamp-2 text-[0.925rem] text-ink-soft">{ev.description}</p>}
        <div className="flex flex-wrap gap-x-5 gap-y-1 pt-1 text-[0.925rem] text-ink">
          <span>{formatEventDate(ev.eventDate)}</span>
          <span className="text-ink-soft">{ev.venue}</span>
        </div>
      </div>
      <div className="perf perf-md-v flex flex-row items-end justify-between gap-4 bg-stub px-5 py-4 md:flex-col md:items-start md:justify-center md:px-6">
        <div>
          <div className="text-[0.8rem] text-ink-soft">票價</div>
          <div className="num text-[1.6rem] font-bold leading-tight text-ink">{sum.priceText}</div>
        </div>
        <div className="text-right text-[0.85rem] text-ink-soft md:text-left">
          <div>
            {sum.zones} 個票區，共 <span className="num text-[1rem] font-semibold text-ink">{sum.total}</span> 張
          </div>
          {deposit > 0 && <div>押金 {mec(ev.depositAmountMec)}，入場退回</div>}
          {serial !== undefined && (
            <div className="num mt-1 hidden text-[0.85rem] tracking-[0.18em] text-ink-faint md:block">
              No. {String(serial).padStart(4, '0')}
            </div>
          )}
        </div>
      </div>
    </Link>
  );
}
