export interface TicketTypeLike {
  price: string;
  totalQuantity: number;
  fastPassQuota: number;
  lotteryQuota: number;
}

/** Aggregate all ticket zones of an event (cards must not show only the first zone). */
export function summarizeTicketTypes(types: TicketTypeLike[]) {
  const prices = types.map((t) => Number(t.price)).filter((n) => Number.isFinite(n));
  const minPrice = prices.length ? Math.min(...prices) : 0;
  const maxPrice = prices.length ? Math.max(...prices) : 0;
  return {
    zones: types.length,
    priceText:
      prices.length === 0
        ? '-'
        : minPrice === maxPrice
          ? `NT$ ${minPrice.toLocaleString()}`
          : `NT$ ${minPrice.toLocaleString()} ~ ${maxPrice.toLocaleString()}`,
    total: types.reduce((s, t) => s + t.totalQuantity, 0),
    fastPass: types.reduce((s, t) => s + t.fastPassQuota, 0),
    lottery: types.reduce((s, t) => s + t.lotteryQuota, 0),
  };
}

export function formatEventDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-TW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
