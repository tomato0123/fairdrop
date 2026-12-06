import type { DepositErrorCode } from '@fairdrop/shared';
import { ApiError } from './api';

export interface FriendlyError {
  code: string;
  title: string;
  detail?: string;
  next?: { label: string; href: string };
}

type Copy = Omit<FriendlyError, 'code'>;

/** Every refusal the deposit/qualification spec adds must have plain wording and a next step. */
const DEPOSIT_COPY: Record<DepositErrorCode, Copy> = {
  ME_ID_REQUIRED: {
    title: '這場活動需要先完成 ME ID 驗證',
    detail: '每個真人只能參加一次，所以要先確認你的 ME ID。驗證只需要一次。',
    next: { label: '去完成 ME ID 驗證', href: '/my/profile' },
  },
  NOT_QUALIFIED: {
    title: '你現在還沒有購票資格',
    detail: '先到購票頁排隊；抽籤場次要等開獎，中籤或候補遞補後才能付款。',
  },
  MAX_PER_USER_EXCEEDED: {
    title: '超過這個票區的每人限購張數',
    detail: '你在這個票區已經有訂單或待付款的票。少選幾張，或先到「我的訂單」看看。',
    next: { label: '查看我的訂單', href: '/my/orders' },
  },
  INSUFFICIENT_DEMO_BALANCE: {
    title: '模擬餘額不夠鎖定押金',
    detail: '押金會在你入場後退回。先等其他場次的押金退回，或改買不收押金的場次。',
    next: { label: '查看我的押金', href: '/my/deposits' },
  },
  PRICE_CAP_EXCEEDED: {
    title: '轉讓價格高於票面價',
    detail: '這場活動規定轉售不能加價。請把金額調到票面價以下，或填 0 直接贈送。',
  },
  QR_EXPIRED: {
    title: '這個 QR Code 已經過期',
    detail: 'QR Code 每隔幾十秒會自動換新，截圖或轉傳的舊碼不能入場。請票主打開「我的票券」出示最新的 QR Code。',
  },
  REVEAL_NOT_OVERDUE: {
    title: '還沒到開獎期限',
    detail: '主辦方在期限內仍可以開獎。期限過了還沒開獎，才可以取消抽籤並發放保證金。',
  },
  EVENT_NOT_ENDED: {
    title: '活動還沒結束',
    detail: '活動結束後才能結算沒到場的押金。',
  },
  ALREADY_SETTLED: {
    title: '這一步已經處理過了',
    detail: '結果不會重複計算，下方顯示的就是目前的結果。',
  },
};

const GENERAL_COPY: Record<string, Copy> = {
  UNAUTHORIZED: {
    title: '請先登入',
    next: { label: '前往我的帳戶登入', href: '/my/profile' },
  },
  SESSION_EXPIRED: {
    title: '登入已過期，請重新登入',
    next: { label: '前往我的帳戶登入', href: '/my/profile' },
  },
  FORBIDDEN: {
    title: '這個帳號不能做這件事',
    detail: '只有活動的主辦方帳號可以操作。示範活動請用 organizer 登入。',
    next: { label: '切換帳號', href: '/my/profile' },
  },
  DEMO_MODE_DISABLED: {
    title: '伺服器沒有開啟示範模式',
    detail: '請把 ME_ID_MODE 設為 demo 後重新啟動 API，或改用錢包登入。',
  },
  LOTTERY_NOT_FOUND: {
    title: '主辦方還沒開放這場抽籤',
  },
  NOT_BOUND: {
    title: '這個錢包還沒有綁定 ME ID',
    detail: '請先在 ME 錢包完成綁定，再回來驗證。',
  },
  INSUFFICIENT_KYC: {
    title: 'ME ID 的驗證等級不足',
  },
};

export function describeError(e: unknown): FriendlyError {
  if (e instanceof ApiError) {
    const copy = (DEPOSIT_COPY as Record<string, Copy>)[e.code] ?? GENERAL_COPY[e.code];
    if (copy) return { code: e.code, ...copy };
    if (e.status === 0 || e.code === 'HTTP_502' || e.code === 'HTTP_503') {
      return { code: e.code, title: '伺服器暫時沒有回應，請稍後再試' };
    }
    return { code: e.code, title: e.message && e.message !== e.code ? e.message : `操作沒有完成（${e.code}）` };
  }
  if (e instanceof TypeError) {
    return {
      code: 'NETWORK',
      title: '連不到伺服器',
      detail: '請確認後端 API（port 4000）已經啟動，再重新整理頁面。',
    };
  }
  return { code: 'UNKNOWN', title: e instanceof Error ? e.message : String(e) };
}

/** For check-in results that come back as 200 with `ok: false` and a result code. */
export function describeCode(code: string): FriendlyError | null {
  const copy = (DEPOSIT_COPY as Record<string, Copy>)[code] ?? GENERAL_COPY[code];
  return copy ? { code, ...copy } : null;
}
