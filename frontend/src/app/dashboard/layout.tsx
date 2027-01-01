'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  Bot,
  CalendarDays,
  LayoutDashboard,
  LogOut,
  Plug,
  Radio,
  Shield,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useRealtimeEvents } from '@/hooks/useRealtimeEvents';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Overview', icon: LayoutDashboard },
  { href: '/dashboard/bookings', label: 'Bookings & Slots', icon: CalendarDays },
  { href: '/dashboard/logs', label: 'Execution Logs', icon: Activity },
  { href: '/dashboard/agents', label: 'AI Agents', icon: Bot },
  { href: '/dashboard/integrations', label: 'Integrations', icon: Plug },
];

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, token, loading, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const { connected, lastEventAt } = useRealtimeEvents(token);

  useEffect(() => {
    if (!loading && !user) {
      router.replace('/login');
    }
  }, [loading, user, router]);

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-sm text-zinc-400">
        Verifying session...
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-zinc-950 text-zinc-100 md:flex-row">
      <aside className="flex w-full shrink-0 flex-col border-b border-zinc-800/80 bg-zinc-950 md:w-64 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <Bot className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight text-zinc-100">AgentOps</div>
              <div className="max-w-[140px] truncate text-[11px] text-zinc-400">
                {user.tenantName}
              </div>
            </div>
          </div>
          <span
            title={connected ? `Live SSE connected (${lastEventAt ?? 'ready'})` : 'Reconnecting'}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
              connected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
            }`}
          >
            <Radio className="h-2.5 w-2.5" />
            {connected ? 'Live' : 'Sync'}
          </span>
        </div>

        <nav className="flex gap-1 overflow-x-auto p-3 md:flex-1 md:flex-col">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/dashboard'
                ? pathname === '/dashboard'
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  active
                    ? 'bg-zinc-800/90 text-zinc-100'
                    : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-emerald-400' : 'text-zinc-500'}`} />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="hidden border-t border-zinc-800/80 p-4 md:block">
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-2 text-[11px] text-zinc-400">
            <Shield className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span className="truncate">RLS Tenant: {user.tenantSlug}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-zinc-200">{user.fullName}</div>
              <div className="truncate text-[11px] text-zinc-500">{user.email}</div>
            </div>
            <button
              type="button"
              onClick={() => void logout().then(() => router.push('/login'))}
              title="Sign out"
              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">{children}</main>
    </div>
  );
}
