import { useState } from 'react';
import { CalendarDays, Rocket } from 'lucide-react';
import { formatINR, type Ipo } from '@dl/shared';
import { useIpos } from '../lib/queries';
import { Badge, Card, Empty, Spinner, Tabs } from '../components/ui';

const fmt = (d: string) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'TBA');

export default function IpoPage() {
  const [status, setStatus] = useState<Ipo['status']>('open');
  const ipos = useIpos(status);
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight">IPOs</h1>
      <Tabs
        value={status}
        onChange={setStatus}
        tabs={[
          { id: 'open', label: 'Ongoing' },
          { id: 'upcoming', label: 'Upcoming' },
          { id: 'closed', label: 'Closed' },
          { id: 'listed', label: 'Recently listed' },
        ]}
      />
      {ipos.isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : ipos.isError ? (
        <Card>
          <Empty icon={<Rocket className="size-8" />} title="IPO data is temporarily unavailable" body={(ipos.error as Error).message} />
        </Card>
      ) : !ipos.data?.configured ? (
        <Card>
          <Empty
            icon={<Rocket className="size-8" />}
            title="IPO calendar not connected yet"
            body="The live IPO calendar comes from a licensed broker data API. An administrator needs to add an IPO data token on the server to switch this on."
          />
        </Card>
      ) : ipos.data.ipos.length === 0 ? (
        <Card>
          <Empty icon={<CalendarDays className="size-8" />} title={`No ${status === 'open' ? 'ongoing' : status} IPOs right now`} />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {ipos.data.ipos.map((i) => (
            <Card key={i.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-[15px] font-semibold">{i.name}</div>
                  <div className="mt-0.5 text-xs text-ink-3">{i.symbol} · {i.industry || '—'}</div>
                </div>
                <Badge tone={i.issueType === 'sme' ? 'warn' : 'accent'}>{i.issueType === 'sme' ? 'SME' : 'Mainboard'}</Badge>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
                <div>
                  <div className="text-xs text-ink-3">Price band</div>
                  <div className="num font-medium">{i.maxPrice ? `₹${formatINR(i.minPrice, 0)}–${formatINR(i.maxPrice, 0)}` : 'TBA'}</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Issue size</div>
                  <div className="num font-medium">{i.issueSizeCr ? `₹${formatINR(i.issueSizeCr, 0)} Cr` : '—'}</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Bidding</div>
                  <div className="font-medium">{fmt(i.biddingStart)}</div>
                  <div className="text-xs text-ink-3">to {fmt(i.biddingEnd)}</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Subscription</div>
                  <div className="num font-medium">{i.subscription ? `${i.subscription.toFixed(2)}×` : '—'}</div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
