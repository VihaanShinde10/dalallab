import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import clsx from 'clsx';
import { X, CheckCircle2, AlertTriangle, Info, XCircle, Loader2 } from 'lucide-react';
import { formatINR, formatPct, formatSigned } from '@dl/shared';
import { useUi } from '../stores/ui';

export const cx = clsx;

type Variant = 'primary' | 'buy' | 'sell' | 'ghost' | 'outline' | 'danger';
export function Button({
  variant = 'outline',
  size = 'md',
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors select-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 disabled:cursor-not-allowed',
        size === 'sm' && 'h-7 px-2.5 text-xs',
        size === 'md' && 'h-9 px-3.5 text-sm',
        size === 'lg' && 'h-11 px-5 text-[15px]',
        variant === 'primary' && 'bg-accent text-white hover:brightness-110',
        variant === 'buy' && 'bg-buy text-white hover:brightness-110',
        variant === 'sell' && 'bg-sell text-white hover:brightness-110',
        variant === 'danger' && 'bg-down text-white hover:brightness-110',
        variant === 'ghost' && 'text-ink-2 hover:bg-panel-2 hover:text-ink',
        variant === 'outline' && 'border border-line bg-panel text-ink hover:bg-panel-2',
        className,
      )}
    >
      {loading && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

export function Badge({ children, tone = 'neutral', className }: { children: ReactNode; tone?: 'neutral' | 'up' | 'down' | 'buy' | 'sell' | 'accent' | 'warn'; className?: string }) {
  return (
    <span
      className={cx(
        'inline-flex items-center rounded px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide',
        tone === 'neutral' && 'bg-panel-2 text-ink-2 ring-1 ring-line',
        tone === 'up' && 'bg-up-soft text-up',
        tone === 'down' && 'bg-down-soft text-down',
        tone === 'buy' && 'bg-buy-soft text-buy',
        tone === 'sell' && 'bg-sell-soft text-sell',
        tone === 'accent' && 'bg-accent-soft text-accent',
        tone === 'warn' && 'bg-[color-mix(in_srgb,var(--color-warn)_15%,transparent)] text-warn',
        className,
      )}
    >
      {children}
    </span>
  );
}

export const toneOf = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : 'text-ink-2');

export function Change({ value, pct, className }: { value?: number; pct?: number; className?: string }) {
  const n = pct ?? value ?? 0;
  return (
    <span className={cx('num', toneOf(n), className)}>
      {value !== undefined && formatSigned(value)}
      {value !== undefined && pct !== undefined && ' '}
      {pct !== undefined && (value !== undefined ? `(${formatPct(pct)})` : formatPct(pct))}
    </span>
  );
}

/** A price that briefly flashes green/red when it ticks. */
export function Price({ value, className, colorBy }: { value: number | undefined; className?: string; colorBy?: number }) {
  const prev = useRef(value);
  const [flash, setFlash] = useState<'' | 'flash-up' | 'flash-down'>('');
  useEffect(() => {
    if (value !== undefined && prev.current !== undefined && value !== prev.current) {
      setFlash(value > prev.current ? 'flash-up' : 'flash-down');
      const t = setTimeout(() => setFlash(''), 900);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
  }, [value]);
  return (
    <span className={cx('num rounded px-0.5 -mx-0.5', flash, colorBy !== undefined && toneOf(colorBy), className)}>
      {value === undefined ? '—' : formatINR(value)}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('size-5 animate-spin text-ink-3', className)} />;
}

export function Empty({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
      {icon && <div className="mb-2 text-ink-3">{icon}</div>}
      <div className="text-[15px] font-semibold text-ink">{title}</div>
      {body && <div className="max-w-sm text-sm text-ink-2">{body}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cx('flex gap-1 border-b border-line', className)}>
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cx(
            '-mb-px border-b-2 px-3 pb-2.5 pt-1 text-sm font-medium transition-colors',
            value === t.id ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink-2',
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ options, value, onChange, size = 'md' }: { options: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; size?: 'sm' | 'md' }) {
  return (
    <div className="inline-flex rounded-lg bg-panel-2 p-0.5 ring-1 ring-line">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => onChange(o.id)}
          aria-pressed={value === o.id}
          className={cx(
            'rounded-md font-medium transition-colors',
            size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-3 py-1 text-[13px]',
            value === o.id ? 'bg-panel text-ink shadow-sm ring-1 ring-line' : 'text-ink-3 hover:text-ink-2',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({ open, onClose, title, children, width = 440 }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; width?: number }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className="pop-in w-full rounded-2xl bg-panel shadow-pop ring-1 ring-line"
        style={{ maxWidth: width }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="text-[15px] font-semibold">{title}</div>
          <button onClick={onClose} className="rounded-md p-1 text-ink-3 hover:bg-panel-2 hover:text-ink" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function Confirm({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger,
  loading,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  loading?: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} width={400}>
      <div className="text-sm text-ink-2">{body}</div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {cancelLabel}
        </Button>
        <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={loading} autoFocus>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

export function Card({ children, className, title, action }: { children: ReactNode; className?: string; title?: ReactNode; action?: ReactNode }) {
  return (
    <section className={cx('rounded-2xl bg-panel ring-1 ring-line', className)}>
      {title && (
        <header className="flex items-center justify-between px-5 pt-4">
          <h2 className="text-[13px] font-semibold uppercase tracking-wider text-ink-3">{title}</h2>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <div className="text-xs text-ink-3">{label}</div>
      <div className="num mt-1 text-xl font-semibold tracking-tight">{value}</div>
      {sub && <div className="mt-0.5 text-xs">{sub}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-panel-2 px-1 font-sans text-[10px] font-medium text-ink-3">{children}</kbd>;
}

const icons = { success: CheckCircle2, error: XCircle, warn: AlertTriangle, info: Info };
export function Toaster() {
  const { toasts, dismiss } = useUi();
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
      {toasts.map((t) => {
        const Icon = icons[t.kind];
        return (
          <div key={t.id} className="pop-in pointer-events-auto flex gap-3 rounded-xl bg-panel p-3.5 shadow-pop ring-1 ring-line">
            <Icon
              className={cx(
                'mt-0.5 size-[18px] shrink-0',
                t.kind === 'success' && 'text-up',
                t.kind === 'error' && 'text-down',
                t.kind === 'warn' && 'text-warn',
                t.kind === 'info' && 'text-accent',
              )}
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">{t.title}</div>
              {t.body && <div className="mt-0.5 text-[13px] text-ink-2">{t.body}</div>}
            </div>
            <button onClick={() => dismiss(t.id)} className="self-start rounded p-0.5 text-ink-3 hover:text-ink" aria-label="Dismiss">
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx('overflow-x-auto', className)}>
      <table className="w-full min-w-[640px] text-sm">{children}</table>
    </div>
  );
}
export const th = 'px-3 py-2.5 first:pl-5 last:pr-5 text-left text-[11.5px] font-semibold uppercase tracking-wider text-ink-3 border-b border-line whitespace-nowrap';
export const thr = th + ' text-right';
export const td = 'px-3 py-3 border-b border-line whitespace-nowrap first:pl-5 last:pr-5';
export const tdr = td + ' text-right num';
