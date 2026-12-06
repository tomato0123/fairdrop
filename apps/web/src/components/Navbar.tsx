'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

interface AuthUser {
  id: string;
  address: string;
  role: string;
  displayName?: string;
}

export function Navbar() {
  const pathname = usePathname();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [unread, setUnread] = useState(0);
  const [caps, setCaps] = useState<{ organizer: boolean; admin: boolean }>({ organizer: false, admin: false });

  async function refreshState() {
    try {
      const me = await apiFetch<{ user: AuthUser }>('/api/auth/me');
      setUser(me.user);
      const notifs = await apiFetch<{ unreadCount: number }>('/api/notifications');
      setUnread(notifs.unreadCount);
      const c = await apiFetch<{ organizer: boolean; admin: boolean }>('/api/me/capabilities').catch(() => ({
        organizer: false,
        admin: false,
      }));
      setCaps(c);
    } catch {
      setUser(null);
      setUnread(0);
      setCaps({ organizer: false, admin: false });
    }
  }

  useEffect(() => {
    refreshState();
    const handler = () => {
      refreshState();
    };
    window.addEventListener('fairdrop-auth-changed', handler);
    return () => window.removeEventListener('fairdrop-auth-changed', handler);
  }, [pathname]);

  const navLinks: Array<{ href: string; label: string; badge?: number }> = [
    { href: '/events', label: '活動' },
    { href: '/my/tickets', label: '我的票券' },
    { href: '/my/orders', label: '訂單' },
    { href: '/my/deposits', label: '押金' },
    { href: '/my/notifications', label: '通知', badge: unread },
    ...(caps.organizer ? [{ href: '/organizer/dashboard', label: '主辦方' }] : []),
    ...(caps.admin ? [{ href: '/admin', label: '管理' }] : []),
  ];

  const accountActive = pathname?.startsWith('/my/profile');
  const name = user?.displayName || (user ? `${user.address.slice(0, 6)}…${user.address.slice(-4)}` : '');

  return (
    <header className="sticky top-0 z-40 border-b border-rule bg-paper/95 backdrop-blur supports-[backdrop-filter]:bg-paper/85">
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5 sm:px-6">
        <Link href="/" className="flex shrink-0 items-center gap-2.5 rounded-lg py-1" aria-label="FairDrop 首頁">
          <span className="ball ball-sm" aria-hidden>
            F
          </span>
          <span className="t-display text-[1.3rem] leading-none text-ink">FairDrop</span>
        </Link>

        <nav aria-label="主要選單" className="scroll-x ml-2 hidden min-w-0 flex-1 md:block">
          <ul className="flex items-center gap-1">
            {navLinks.map((item) => (
              <NavItem key={item.href} {...item} active={isActive(pathname, item.href)} />
            ))}
          </ul>
        </nav>

        <Link
          href="/my/profile"
          data-testid="nav-account"
          aria-current={accountActive ? 'page' : undefined}
          className={`ml-auto inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-full px-3.5 text-sm font-semibold transition ${
            user ? 'border border-rule bg-stub text-ink hover:border-ink' : 'bg-ink text-white hover:bg-ink-2'
          }`}
        >
          {user ? (
            <>
              <span className="h-2 w-2 rounded-full bg-refund" aria-hidden />
              <span className="max-w-[9rem] truncate">{name}</span>
            </>
          ) : (
            '我的帳戶'
          )}
        </Link>
      </div>

      {/* Small screens: the same links on their own scrollable row (scrolls inside itself, never the page). */}
      <nav aria-label="主要選單（行動版）" className="scroll-x border-t border-rule-soft md:hidden">
        <ul className="flex w-max items-center gap-1 px-3 py-1.5">
          {navLinks.map((item) => (
            <NavItem key={item.href} {...item} active={isActive(pathname, item.href)} />
          ))}
        </ul>
      </nav>

      <div className="border-t border-rule-soft bg-ball-soft px-4 py-1 text-center text-[0.78rem] text-ball-ink">
        示範環境：付款與押金都是模擬的，不會動到真的錢。
      </div>
    </header>
  );
}

function isActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  if (href === '/events') return pathname === '/events' || pathname.startsWith('/events/');
  if (href === '/organizer/dashboard') return pathname.startsWith('/organizer');
  return pathname === href || pathname.startsWith(href + '/');
}

function NavItem({ href, label, badge, active }: { href: string; label: string; badge?: number; active: boolean }) {
  return (
    <li>
      <Link
        href={href}
        aria-current={active ? 'page' : undefined}
        className={`relative inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[0.95rem] transition ${
          active ? 'font-semibold text-ink' : 'text-ink-soft hover:bg-stub hover:text-ink'
        }`}
      >
        {label}
        {badge ? (
          <span className="num inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-stamp px-1 text-[0.8rem] leading-5 text-white">
            {badge}
            <span className="sr-only">則未讀</span>
          </span>
        ) : null}
        {active && <span className="absolute inset-x-3 -bottom-[3px] h-[3px] rounded-full bg-ball" aria-hidden />}
      </Link>
    </li>
  );
}
