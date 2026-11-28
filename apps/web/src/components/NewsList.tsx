import { Link } from 'react-router';
import { ExternalLink, Newspaper } from 'lucide-react';
import type { NewsItem } from '@dl/shared';
import { cx, Empty, Spinner } from './ui';
import { timeAgo } from '../lib/time';

export function NewsList({
  items,
  loading,
  error,
  showSymbols,
  dense,
  emptyText = 'No recent news.',
}: {
  items?: NewsItem[];
  loading?: boolean;
  error?: Error | null;
  showSymbols?: boolean;
  dense?: boolean;
  emptyText?: string;
}) {
  if (loading)
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  if (error) return <Empty icon={<Newspaper className="size-7" />} title="News is unavailable right now" body={error.message} />;
  if (!items?.length) return <Empty icon={<Newspaper className="size-7" />} title={emptyText} />;
  return (
    <ul className="divide-y divide-line">
      {items.map((n) => (
        <li key={n.id} className={cx('group', dense ? 'py-2.5' : 'py-3.5')}>
          <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-ink-3">
            <span className="font-semibold text-ink-2">{n.source}</span>
            <span>·</span>
            <time dateTime={n.publishedAt} title={new Date(n.publishedAt).toLocaleString('en-IN')}>
              {timeAgo(n.publishedAt)}
            </time>
            {showSymbols &&
              n.symbols?.map((s) => (
                <Link key={s} to={`/stock/NSE/${encodeURIComponent(s)}`} className="rounded bg-accent-soft px-1.5 py-0.5 text-[10.5px] font-semibold text-accent hover:underline">
                  {s}
                </Link>
              ))}
          </div>
          <a
            href={n.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className={cx('flex items-start gap-1.5 font-medium leading-snug text-ink hover:text-accent', dense ? 'text-[13.5px]' : 'text-[14.5px]')}
          >
            <span>{n.title}</span>
            <ExternalLink className="mt-1 size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" aria-hidden />
          </a>
          {!dense && n.summary && <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink-2">{n.summary}</p>}
        </li>
      ))}
    </ul>
  );
}
