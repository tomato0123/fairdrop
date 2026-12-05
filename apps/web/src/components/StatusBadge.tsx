'use client';

const LABELS: Record<string, { text: string; cls: string }> = {
  DRAFT: { text: '草稿 DRAFT', cls: 'border-zinc-500/30 bg-zinc-500/15 text-zinc-300' },
  PUBLISHED: { text: '已發布 PUBLISHED', cls: 'border-sky-500/30 bg-sky-500/15 text-sky-300' },
  UPCOMING: { text: '即將開始', cls: 'border-indigo-500/30 bg-indigo-500/15 text-indigo-300' },
  REGISTRATION_OPEN: { text: '報名中', cls: 'border-violet-500/30 bg-violet-500/15 text-violet-300' },
  SALES_OPEN: { text: '售票中 SALES_OPEN', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  REGISTRATION_CLOSED: { text: '報名已截止', cls: 'border-amber-500/30 bg-amber-500/15 text-amber-300' },
  PARTICIPANTS_LOCKED: { text: '名單已鎖定', cls: 'border-amber-500/30 bg-amber-500/15 text-amber-300' },
  DRAWING: { text: '抽籤中', cls: 'border-violet-500/30 bg-violet-500/15 text-violet-300' },
  RESULT_PUBLISHED: { text: '結果已公布', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  PAYMENT_OPEN: { text: '開放中獎付款', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  SOLD_OUT: { text: '已售罄', cls: 'border-zinc-500/30 bg-zinc-500/15 text-zinc-300' },
  COMPLETED: { text: '已完成 COMPLETED', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  CANCELLED: { text: '已取消', cls: 'border-red-500/30 bg-red-500/15 text-red-300' },
  DEMO: { text: 'DEMO 展示模式', cls: 'border-amber-500/30 bg-amber-500/15 text-amber-300' },
  SDK: { text: 'ME SDK 真實查詢模式', cls: 'border-blue-500/30 bg-blue-500/15 text-blue-300' },
  WAITING: { text: '排隊等候中 WAITING', cls: 'border-sky-500/30 bg-sky-500/15 text-sky-300' },
  PROCESSING: { text: '正在安排購票資格', cls: 'border-indigo-500/30 bg-indigo-500/15 text-indigo-300' },
  PURCHASE_AVAILABLE: { text: '可選位購票', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  RESERVED: { text: '已保留待付款', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  WAITLISTED: { text: '候補中', cls: 'border-amber-500/30 bg-amber-500/15 text-amber-300' },
  ABANDONED: { text: '失聯已離開排隊 ABANDONED', cls: 'border-rose-500/30 bg-rose-500/15 text-rose-300' },
  EXPIRED: { text: '已逾期釋出 EXPIRED', cls: 'border-orange-500/30 bg-orange-500/15 text-orange-300' },
  PENDING: { text: '待處理 PENDING', cls: 'border-amber-500/30 bg-amber-500/15 text-amber-300' },
  SUCCESS: { text: '模擬付款成功', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  FAILED: { text: '模擬付款失敗', cls: 'border-red-500/30 bg-red-500/15 text-red-300' },
  REFUNDED: { text: '已模擬退款', cls: 'border-zinc-500/30 bg-zinc-500/15 text-zinc-300' },
  VALID: { text: '有效票券 VALID', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  USED: { text: '已入場核銷 USED', cls: 'border-blue-500/30 bg-blue-500/15 text-blue-300' },
  REVOKED: { text: '已撤銷 REVOKED', cls: 'border-red-500/30 bg-red-500/15 text-red-300' },
  ACCEPTED: { text: '轉讓已完成', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
  FASTPASS: { text: 'FastPass 先到先得', cls: 'border-blue-500/30 bg-blue-500/15 text-blue-300' },
  HYBRID: { text: 'Hybrid 混合分配', cls: 'border-violet-500/30 bg-violet-500/15 text-violet-300' },
  LUCKYDRAW: { text: 'LuckyDraw 公平抽籤', cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' },
};

export function StatusBadge({ status }: { status: string }) {
  const cfg = LABELS[status] ?? {
    text: status,
    cls: 'border-white/15 bg-white/10 text-zinc-200',
  };
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${cfg.cls}`}
    >
      {cfg.text}
    </span>
  );
}
