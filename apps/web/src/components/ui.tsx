'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { describeError, type FriendlyError } from '@/lib/errors';

export type BallColor = 'yellow' | 'blue' | 'red' | 'green' | 'ink' | 'mute';

export function Ball({
  n,
  c = 'yellow',
  size,
  className = '',
  label,
}: {
  n: React.ReactNode;
  c?: BallColor;
  size?: 'sm' | 'lg';
  className?: string;
  label?: string;
}) {
  return (
    <span
      className={`ball ${size ? `ball-${size}` : ''} ${className}`}
      data-c={c === 'yellow' ? undefined : c}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
    >
      {n === '✓' ? (
        <svg viewBox="0 0 16 16" width="55%" height="55%" aria-hidden>
          <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        n
      )}
    </span>
  );
}

export function Stamp({
  children,
  tone = 'red',
  large,
  className = '',
  testId,
}: {
  children: React.ReactNode;
  tone?: 'red' | 'green' | 'ink' | 'blue';
  large?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <span
      className={`stamp ${large ? 'stamp-lg' : ''} ${className}`}
      data-tone={tone === 'red' ? undefined : tone}
      data-testid={testId}
    >
      {children}
    </span>
  );
}

export type Tone = 'ok' | 'warn' | 'err' | 'info' | 'plain';

export function Notice({
  tone = 'plain',
  title,
  children,
  action,
  className = '',
  testId,
}: {
  tone?: Tone;
  title?: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      className={`notice ${className}`}
      data-tone={tone === 'plain' ? undefined : tone}
      role={tone === 'err' ? 'alert' : 'status'}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          {title && <div className="font-semibold text-ink">{title}</div>}
          {children && <div className={`text-ink-soft ${title ? 'mt-0.5' : ''}`}>{children}</div>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    </div>
  );
}

/** Maps an API error code to a plain sentence plus the next thing to do. */
export function ErrorNotice({
  error,
  fallbackNext,
  testId = 'error-notice',
}: {
  error: unknown;
  fallbackNext?: FriendlyError['next'];
  testId?: string;
}) {
  if (!error) return null;
  const f = describeError(error);
  const next = f.next ?? fallbackNext;
  return (
    <div data-error-code={f.code}>
      <Notice
        tone="err"
        title={f.title}
        testId={testId}
        action={
          next ? (
            <Link href={next.href} className="btn btn-secondary btn-sm">
              {next.label}
            </Link>
          ) : undefined
        }
      >
        {f.detail}
      </Notice>
    </div>
  );
}

export function PageHeader({
  title,
  lead,
  actions,
  back,
}: {
  title: React.ReactNode;
  lead?: React.ReactNode;
  actions?: React.ReactNode;
  back?: { href: string; label: string };
}) {
  return (
    <header className="space-y-3">
      {back && (
        <Link href={back.href} className="link-quiet inline-flex items-center gap-1">
          <span aria-hidden>‹</span> {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="t-display text-[1.75rem] text-ink sm:text-[2.1rem]">{title}</h1>
          {lead && <p className="prose-w mt-2 text-ink-soft">{lead}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </header>
  );
}

export function Loading({ children = '載入中…' }: { children?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-8 text-ink-soft" role="status">
      <Ball n="" c="mute" size="sm" className="animate-pulse" />
      {children}
    </div>
  );
}

export function SignInPrompt({ what }: { what: string }) {
  return (
    <div className="sheet flex flex-wrap items-center justify-between gap-4 p-5">
      <div>
        <div className="font-semibold">請先登入，才能{what}</div>
        <div className="text-sm text-ink-soft">示範環境可以用 alice、bob 或 organizer 一鍵登入。</div>
      </div>
      <Link href="/my/profile" className="btn btn-primary">
        前往我的帳戶
      </Link>
    </div>
  );
}

/** Re-renders every `intervalMs` and returns Date.now(); used for countdowns. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function SectionTitle({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="t-title text-xl text-ink">{children}</h2>
      {aside}
    </div>
  );
}
