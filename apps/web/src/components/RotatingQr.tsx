'use client';

import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorNotice } from '@/components/ui';
import { apiFetch } from '@/lib/api';

interface QrToken {
  ticketId: string;
  nonce: string;
  tokenVersion: number;
  signature: string;
  issuedAtMs?: number;
  expiresAtMs?: number;
  [k: string]: unknown;
}

/**
 * Entry QR that refreshes itself every `rotationSec` seconds (spec §6). A screenshot stops working
 * once its window passes, so we show a countdown to make the behaviour obvious to the holder.
 */
export function RotatingQr({
  ticketId,
  rotationSec,
  showCopy,
}: {
  ticketId: string;
  rotationSec: number;
  showCopy: boolean;
}) {
  const [token, setToken] = useState<QrToken | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const nextAt = useRef(0);
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const t = await apiFetch<QrToken>(`/api/tickets/${ticketId}/qr`);
      setToken(t);
      setError(null);
      // Refresh when the server says this token expires; otherwise every rotationSec.
      const fetched = Date.now();
      const serverWindow =
        typeof t.expiresAtMs === 'number' && typeof t.issuedAtMs === 'number' ? t.expiresAtMs - t.issuedAtMs : 0;
      const windowMs = serverWindow > 0 ? serverWindow : rotationSec * 1000;
      nextAt.current = fetched + windowMs;
    } catch (e) {
      setError(e);
      nextAt.current = Date.now() + 5000;
    } finally {
      loading.current = false;
    }
  }, [ticketId, rotationSec]);

  useEffect(() => {
    load();
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= nextAt.current) load();
    }, 1000);
    return () => clearInterval(t);
  }, [load]);

  const value = token ? JSON.stringify(token) : '';
  const total =
    token && typeof token.expiresAtMs === 'number' && typeof token.issuedAtMs === 'number'
      ? Math.max(1, (token.expiresAtMs - token.issuedAtMs) / 1000)
      : rotationSec;
  const left = Math.min(Math.round(total), Math.max(0, Math.ceil((nextAt.current - now) / 1000)));

  function copy() {
    navigator.clipboard?.writeText(value).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="flex flex-col items-center gap-3" data-testid="ticket-qr" data-qr-payload={value} data-ticket-id={ticketId}>
      {error ? <ErrorNotice error={error} /> : null}
      <div className="rounded-xl border border-rule-soft bg-white p-3">
        {token ? (
          <QRCodeSVG value={value} size={184} level="M" title="入場 QR Code" />
        ) : (
          <div className="h-[184px] w-[184px] animate-pulse rounded bg-paper" aria-label="QR Code 產生中" />
        )}
      </div>
      <div className="w-full max-w-[210px] space-y-1.5" aria-live="off">
        <div className="qr-bar" aria-hidden>
          <span style={{ width: `${Math.min(100, (left / total) * 100)}%` }} />
        </div>
        <div className="text-center text-[0.85rem] text-ink-soft" data-testid="qr-countdown" data-seconds-left={left}>
          <span className="num text-[1.05rem] font-semibold text-ink">{left}</span> 秒後自動換新
        </div>
      </div>
      <p className="max-w-[16rem] text-center text-[0.8rem] text-ink-soft">截圖或轉傳的舊碼無法入場。QR Code 不含任何個人資料。</p>
      {showCopy && (
        <button onClick={copy} className="btn btn-ghost btn-sm" data-testid="qr-copy" disabled={!token}>
          {copied ? '已複製' : '複製 QR 內容（示範用）'}
        </button>
      )}
    </div>
  );
}
