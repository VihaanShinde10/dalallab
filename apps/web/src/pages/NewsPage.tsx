import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useMarketNews, useMyNews } from '../lib/queries';
import { NewsList } from '../components/NewsList';
import { Button, Card, Tabs } from '../components/ui';

export default function NewsPage() {
  const [tab, setTab] = useState<'market' | 'mine'>('market');
  const market = useMarketNews();
  const mine = useMyNews(tab === 'mine');
  const qc = useQueryClient();
  const active = tab === 'market' ? market : mine;
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight">News</h1>
        <Button size="sm" variant="ghost" onClick={() => qc.invalidateQueries({ queryKey: ['news'] })} loading={active.isFetching}>
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'market', label: 'Market' },
          { id: 'mine', label: `My stocks${mine.data ? ` (${mine.data.symbols.length})` : ''}` },
        ]}
      />
      <Card className="px-5">
        {tab === 'market' ? (
          <NewsList items={market.data} loading={market.isLoading} error={market.error} />
        ) : (
          <NewsList
            items={mine.data?.items}
            loading={mine.isLoading}
            error={mine.error}
            showSymbols
            emptyText="No recent news for your holdings and watchlists."
          />
        )}
      </Card>
      <p className="text-center text-[11.5px] text-ink-3">
        Headlines link to the original publishers (Economic Times, Mint, and outlets indexed by Google News). “My stocks” covers your holdings and every watchlist.
      </p>
    </div>
  );
}
