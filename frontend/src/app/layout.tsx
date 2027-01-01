import type { Metadata } from 'next';
import { AuthProvider } from '@/hooks/useAuth';
import './globals.css';

export const metadata: Metadata = {
  title: 'AgentOps Platform — AI Agent, WhatsApp & Calendar Orchestration',
  description:
    'Multi-tenant AI agent management platform with PostgreSQL RLS, double-booking prevention, WhatsApp webhooks, OpenAI tool orchestration, and Google Calendar sync.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
