'use client';

type Tone = 'ok' | 'warn' | 'err' | 'info' | 'ink' | undefined;

const LABELS: Record<string, { text: string; tone: Tone }> = {
  DRAFT: { text: '草稿', tone: undefined },
  PUBLISHED: { text: '已發布', tone: 'info' },
  UPCOMING: { text: '即將開始', tone: 'info' },
  REGISTRATION_OPEN: { text: '抽籤報名中', tone: 'ok' },
  SALES_OPEN: { text: '售票中', tone: 'ok' },
  REGISTRATION_CLOSED: { text: '報名已截止', tone: 'warn' },
  PARTICIPANTS_LOCKED: { text: '名單已鎖定', tone: 'warn' },
  DRAWING: { text: '開獎中', tone: 'warn' },
  RESULT_PUBLISHED: { text: '已開獎', tone: 'ok' },
  PAYMENT_OPEN: { text: '中籤者付款中', tone: 'ok' },
  SOLD_OUT: { text: '已售完', tone: undefined },
  COMPLETED: { text: '已完成', tone: 'ok' },
  CANCELLED: { text: '已取消', tone: 'err' },
  CANCELLED_MISSING_REVEAL: { text: '逾時未開獎，已取消', tone: 'err' },
  FAILED: { text: '開獎作廢', tone: 'err' },
  DEMO: { text: '示範模式', tone: 'warn' },
  SDK: { text: 'ME SDK 正式模式', tone: 'info' },
  WAITING: { text: '排隊中', tone: 'info' },
  PROCESSING: { text: '安排資格中', tone: 'info' },
  PURCHASE_AVAILABLE: { text: '可以選位', tone: 'ok' },
  RESERVED: { text: '已保留待付款', tone: 'ok' },
  WAITLISTED: { text: '候補中', tone: 'warn' },
  ABANDONED: { text: '排隊已中斷', tone: 'err' },
  EXPIRED: { text: '已逾期', tone: 'warn' },
  PENDING: { text: '待處理', tone: 'warn' },
  SUCCESS: { text: '已付款', tone: 'ok' },
  REFUNDED: { text: '已退款', tone: undefined },
  VALID: { text: '可使用', tone: 'ok' },
  USED: { text: '已入場', tone: 'info' },
  REVOKED: { text: '已撤銷', tone: 'err' },
  ACCEPTED: { text: '轉讓完成', tone: 'ok' },
  FASTPASS: { text: '先到先得', tone: 'ink' },
  HYBRID: { text: '先到先得＋抽籤', tone: 'ink' },
  LUCKYDRAW: { text: '公開抽籤', tone: 'ink' },
};

export function statusText(status: string): string {
  return LABELS[status]?.text ?? status;
}

export function StatusBadge({ status }: { status: string }) {
  const cfg = LABELS[status] ?? { text: status, tone: undefined };
  return (
    <span className="tag" data-tone={cfg.tone}>
      {cfg.text}
    </span>
  );
}
