import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { BarChart3, ShieldCheck, Wallet, Zap } from 'lucide-react';
import { HEADER_INDICES, loginSchema, signupSchema, type User } from '@dl/shared';
import { api } from '../lib/api';
import { qk, useMe } from '../lib/queries';
import { socket } from '../lib/ws';
import { useQuote } from '../hooks/useQuote';
import { Button, Change, Price } from '../components/ui';
import { Logo } from '../components/TopBar';

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const loc = useLocation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (me.data) return <Navigate to={(loc.state as any)?.from ?? '/'} replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const schema = mode === 'login' ? loginSchema : signupSchema;
    const parsed = schema.safeParse(mode === 'login' ? { email, password } : { name, email, password });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check your details');
    setBusy(true);
    try {
      const { user } = await api<{ user: User }>(`/api/auth/${mode}`, { method: 'POST', json: parsed.data });
      qc.setQueryData(qk.me, user);
      socket.reconnect();
      nav((loc.state as any)?.from ?? '/', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const inp = 'h-11 w-full rounded-xl border border-line bg-panel px-3.5 text-[15px] outline-none transition placeholder:text-ink-3 focus:border-accent focus:ring-4 focus:ring-accent/15';
  return (
    <div className="grid min-h-full lg:grid-cols-[1.1fr_1fr]">
      <div className="relative hidden overflow-hidden bg-[#0d0f1a] p-12 text-white lg:flex lg:flex-col">
        <div className="pointer-events-none absolute -right-40 -top-40 size-[520px] rounded-full bg-indigo-600/30 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-48 -left-24 size-[460px] rounded-full bg-cyan-500/20 blur-3xl" />
        <Logo className="relative text-white" />
        <div className="relative mt-auto max-w-lg">
          <h1 className="text-[40px] font-semibold leading-[1.1] tracking-tight">
            Trade NSE &amp; BSE with <span className="text-cyan-300">₹10 lakh</span> of virtual money.
          </h1>
          <p className="mt-4 text-[15px] leading-relaxed text-white/70">
            Live prices, a real order book with market, limit and stop-loss orders, intraday leverage, GTTs and every charge a broker would take — without risking a rupee.
          </p>
          <ul className="mt-8 grid grid-cols-2 gap-4 text-sm text-white/80">
            <li className="flex gap-2.5"><Zap className="size-4 text-cyan-300" /> Live NSE/BSE quotes</li>
            <li className="flex gap-2.5"><BarChart3 className="size-4 text-cyan-300" /> Charts &amp; indicators</li>
            <li className="flex gap-2.5"><Wallet className="size-4 text-cyan-300" /> CNC &amp; MIS, real charges</li>
            <li className="flex gap-2.5"><ShieldCheck className="size-4 text-cyan-300" /> Zero real-money risk</li>
          </ul>
          <div className="mt-10 flex gap-6 rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
            {HEADER_INDICES.map((k) => (
              <IndexBlock key={k} k={k} />
            ))}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm" noValidate>
          <Logo className="mb-10 lg:hidden" />
          <h2 className="text-2xl font-semibold tracking-tight">{mode === 'login' ? 'Welcome back' : 'Open your paper account'}</h2>
          <p className="mt-1.5 text-sm text-ink-2">{mode === 'login' ? 'Log in to continue trading.' : 'Every new account starts with ₹10,00,000 of virtual capital.'}</p>
          <div className="mt-8 space-y-3.5">
            {mode === 'signup' && (
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Full name</span>
                <input className={inp} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Asha Rao" />
              </label>
            )}
            <label className="block">
              <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Email</span>
              <input className={inp} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="you@example.com" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Password</span>
              <input
                className={inp}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                placeholder={mode === 'signup' ? 'At least 8 characters' : '••••••••'}
              />
            </label>
          </div>
          {error && <div className="mt-4 rounded-xl bg-down-soft px-3.5 py-2.5 text-[13px] text-down" role="alert">{error}</div>}
          <Button type="submit" variant="primary" size="lg" className="mt-6 w-full" loading={busy}>
            {mode === 'login' ? 'Log in' : 'Create account & get ₹10L'}
          </Button>
          <p className="mt-6 text-center text-sm text-ink-2">
            {mode === 'login' ? (
              <>New here? <Link to="/signup" className="font-medium text-accent hover:underline">Create a free account</Link></>
            ) : (
              <>Already have an account? <Link to="/login" className="font-medium text-accent hover:underline">Log in</Link></>
            )}
          </p>
          <p className="mt-10 text-center text-[11.5px] leading-relaxed text-ink-3">
            DalalLab is a simulator for learning. No real money, orders or securities are involved. Not investment advice.
          </p>
        </form>
      </div>
    </div>
  );
}

function IndexBlock({ k }: { k: string }) {
  const q = useQuote(k);
  return (
    <div>
      <div className="text-xs text-white/60">{k.slice(6)}</div>
      <div className="mt-0.5 text-lg font-semibold">
        <Price value={q?.ltp} />
      </div>
      {q && <Change value={q.change} pct={q.changePct} className="text-xs" />}
    </div>
  );
}
