import { useEffect, useState } from 'react';

/** Every page has its own address, so the owner can bookmark it and the back button works. */
export const HISTORY_TABS = ['summaries', 'decisions', 'ideas', 'releases', 'changes', 'shifts'] as const;
export type HistoryTab = (typeof HISTORY_TABS)[number];

export type Route =
  | { page: 'overview' }
  | { page: 'item'; id: number }
  | { page: 'employee'; id: string }
  | { page: 'history'; tab: HistoryTab }
  | { page: 'company' }
  | { page: 'missing'; hash: string };

/** "#/item/12" → { page: 'item', id: 12 }. Anything unknown is 'missing', never a guess. */
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, '').replace(/\/+$/, '');
  const [head, arg, ...rest] = path.split('/');
  if (rest.length) return { page: 'missing', hash };
  if (!head) return { page: 'overview' };
  if (head === 'item' && arg && /^\d{1,9}$/.test(arg)) return { page: 'item', id: Number(arg) };
  if (head === 'employee' && arg && /^[a-z][a-z0-9-]{0,60}$/.test(arg)) return { page: 'employee', id: arg };
  if (head === 'history') {
    if (!arg) return { page: 'history', tab: 'summaries' };
    if ((HISTORY_TABS as readonly string[]).includes(arg)) return { page: 'history', tab: arg as HistoryTab };
  }
  if (head === 'company' && !arg) return { page: 'company' };
  return { page: 'missing', hash };
}

export const href = {
  overview: () => '#/',
  item: (id: number) => `#/item/${id}`,
  employee: (id: string) => `#/employee/${encodeURIComponent(id)}`,
  history: (tab?: HistoryTab) => (tab && tab !== 'summaries' ? `#/history/${tab}` : '#/history'),
  company: () => '#/company',
};

/** The page's title in the browser tab. */
export function routeTitle(r: Route, name: (id: string) => string): string {
  const what = r.page === 'item' ? `Work item #${r.id}` : r.page === 'employee' ? name(r.id) : r.page === 'history' ? 'History'
    : r.page === 'company' ? 'The company' : r.page === 'missing' ? 'Page not found' : '';
  return what ? `${what} · Quad Co. control room` : 'Quad Co. control room';
}

/** The current route, following the address bar. A new page starts at the top. */
export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parseRoute(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
