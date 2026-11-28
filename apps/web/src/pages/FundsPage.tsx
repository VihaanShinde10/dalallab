import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { formatINR, STARTING_CAPITAL } from '@dl/shared';
import { api } from '../lib/api';
import { invalidatePortfolio, useFunds, useLedger } from '../lib/queries';
import { useUi } from '../stores/ui';
import { Badge, Button, Card, Confirm, cx, Spinner, Table, td, tdr, th, thr, toneOf } from '../components/ui';

export default function FundsPage() {
  const funds = useFunds();
  const ledger = useLedger();
  const [params, setParams] = useSearchParams();
  const [reset, setReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  useEffect(() => {
    if (params.get('reset')) {
      setReset(true);
      setParams({}, { replace: true });
    }
  }, [params, setParams]);
  const f = funds.data;

  const Row = ({ label, value, strong, tone }: { label: string; value: number | undefined; strong?: boolean; tone?: boolean }) => (
    <div className={cx('flex items-center justify-between py-2.5 text-sm', strong && 'font-semibold')}>
      <span className={strong ? 'text-ink' : 'text-ink-2'}>{label}</span>
      <span className={cx('num', tone && value !== undefined && toneOf(value))}>{value === undefined ? '—' : `₹${formatINR(value)}`}</span>
    </div>
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight">Funds</h1>
        <Button variant="outline" onClick={() => setReset(true)}>
          <RotateCcw className="size-4" /> Reset to ₹10L
        </Button>
      </div>
      {!f ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Equity">
            <div className="px-5 pb-2 pt-4">
              <div className="text-xs text-ink-3">Available margin</div>
              <div className="num mt-1 text-[34px] font-semibold tracking-tight">₹{formatINR(f.available)}</div>
              <div className="mt-4 divide-y divide-line">
                <Row label="Used margin" value={f.usedMargin} />
                <Row label="Available cash" value={f.cash} />
                <Row label="Opening balance" value={f.openingBalance} />
              </div>
            </div>
          </Card>
          <Card title="Margin breakdown">
            <div className="divide-y divide-line px-5 pb-2 pt-2">
              <Row label="Blocked for open orders" value={f.blockedForOrders} />
              <Row label="Intraday (MIS) margin" value={f.intradayMargin} />
              <Row label="Intraday MTM" value={f.intradayMtm} tone />
              <Row label="Realised P&L today" value={f.realizedToday} tone />
              <Row label="Charges today" value={f.chargesToday ? -f.chargesToday : 0} tone />
              <Row label="Holdings value" value={f.holdingsValue} />
              <Row label="Net worth (cash + holdings)" value={f.cash + f.holdingsValue + f.intradayMtm} strong />
            </div>
          </Card>
        </div>
      )}

      <Card title="Statement">
        {ledger.isLoading ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : (
          <Table className="mt-2">
            <thead>
              <tr>
                <th className={th}>Date</th>
                <th className={th}>Description</th>
                <th className={th}>Type</th>
                <th className={thr}>Amount</th>
                <th className={thr}>Balance</th>
              </tr>
            </thead>
            <tbody>
              {(ledger.data ?? []).map((e) => (
                <tr key={e.id} className="hover:bg-panel-2">
                  <td className={td + ' num text-ink-3'}>{new Date(e.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                  <td className={td + ' max-w-[420px] truncate'}>{e.description}</td>
                  <td className={td}>
                    <Badge tone={e.kind === 'CHARGES' ? 'warn' : e.kind === 'PNL' ? (e.amount >= 0 ? 'up' : 'down') : 'neutral'}>{e.kind}</Badge>
                  </td>
                  <td className={cx(tdr, toneOf(e.amount))}>{e.amount >= 0 ? '+' : ''}{formatINR(e.amount)}</td>
                  <td className={tdr}>{formatINR(e.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Confirm
        open={reset}
        onClose={() => setReset(false)}
        title="Reset paper account?"
        body={
          <>
            This permanently deletes all your orders, trades, positions, holdings and GTTs, and resets your balance to <b>₹{formatINR(STARTING_CAPITAL)}</b>. Watchlists are kept. This can't be undone.
          </>
        }
        confirmLabel="Reset account"
        danger
        loading={busy}
        onConfirm={async () => {
          setBusy(true);
          try {
            await api('/api/account/reset', { method: 'POST' });
            invalidatePortfolio(qc);
            void qc.invalidateQueries({ queryKey: ['gtts'] });
            toast({ kind: 'success', title: 'Account reset', body: '₹10,00,000 credited. Fresh start!' });
          } catch (e) {
            toast({ kind: 'error', title: 'Reset failed', body: (e as Error).message });
          } finally {
            setBusy(false);
            setReset(false);
          }
        }}
      />
    </div>
  );
}
