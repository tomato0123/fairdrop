'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

interface AuthUser {
  id: string;
  address: string;
  role: string;
  displayName: string;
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

  const navLinks = [
    { href: '/events', label: '探索活動' },
    { href: '/my/tickets', label: '我的票券' },
    { href: '/my/orders', label: '我的訂單' },
    { href: '/my/notifications', label: unread > 0 ? `通知 (${unread})` : '通知' },
    ...(caps.organizer ? [{ href: '/organizer/dashboard', label: '主辦方後台' }] : []),
    ...(caps.admin ? [{ href: '/admin', label: '管理員' }] : []),
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#09090f]/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-bold tracking-tight">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-blue-500 text-xs font-bold text-white shadow-lg shadow-violet-500/20">
            FD
          </span>
          <span className="text-lg text-white">FairDrop</span>
          <span className="hidden rounded-md border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300 sm:inline">
            ME Network PoC
          </span>
        </Link>

        <nav className="flex flex-wrap items-center gap-1.5 text-xs sm:gap-2 sm:text-sm">
          {navLinks.map((item) => {
            const active = pathname === item.href || pathname?.startsWith(item.href + '/');
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`rounded-lg px-2.5 py-1.5 transition ${
                  active
                    ? 'bg-white/15 font-medium text-white'
                    : 'text-zinc-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                {item.label}
              </Link>
            );
          })}

          <Link
            href="/my/profile"
            className={`ml-1 rounded-xl px-3 py-1.5 text-xs font-medium transition ${
              user
                ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                : 'bg-violet-600 text-white hover:bg-violet-500'
            }`}
          >
            {user
              ? `${user.address.slice(0, 6)}...${user.address.slice(-4)}`
              : '連接錢包 / ME ID'}
          </Link>
        </nav>
      </div>
      <div className="border-t border-emerald-500/20 bg-emerald-500/10 px-4 py-1 text-center text-[11px] text-emerald-200">
        Demo 模擬付款，不會產生真實金錢交易。｜ ME EVM Testnet (Chain 400) 合約已部署：Registry 0x1cAEFe...66AB · Ticket721 0xbac5DE...30E2
      </div>
    </header>
  );
}
