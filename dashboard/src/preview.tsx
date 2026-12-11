/**
 * Dev only: `npm run dev`, then /preview.html. The dashboard on test fixture data, with controls that change it in
 * the page. `?paused` and `?releases` start with those banners; `?offline` makes every GitHub fetch fail, to see the
 * fallbacks. Every page works: #/item/12, #/employee/engineer-1, #/history, #/company. vite build builds index.html
 * only, so this file (and the role files it reads) never ships.
 */
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles.css';
import { Dashboard } from './Dashboard';
import type { Actions } from './actions';
import type { Settings, Snapshot } from './types';
import { routeTitle, useRoute } from './route';
import { nameOf } from './derive';
import { links } from './story';
import { ROLES } from './roles';
import { EVENTS, NOW, SNAP } from '../test/fixture';
import { DECISIONS, fixtureSource } from '../test/fixture-detail';

const q = new URLSearchParams(location.search);
// The real roster (from company/roles at build time): everyone the fixture leaves out is off shift.
const ids = [...ROLES].flatMap(([id, r]) => ((r.headcount ?? 1) > 1 ? Array.from({ length: r.headcount! }, (_, i) => `${id}-${i + 1}`) : [id]));
const START: Snapshot = {
  ...SNAP,
  employees: [...SNAP.employees, ...ids.filter(id => !SNAP.employees.some(e => e.id === id))
    .map(id => ({ id, role: id.replace(/-\d+$/, ''), state: 'off' as const, work_item: null, status_line: '', shift_started: null }))],
  decisions: [...DECISIONS].reverse(),
  settings: {
    ...SNAP.settings,
    ...(q.has('paused') ? { paused: true, paused_reason: 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)' } : {}),
    ...(q.has('releases') ? { releases_paused: true, releases_paused_reason: 'Production deploys are not reported to GitHub.' } : {}),
  },
};

// The real role files and handbook, read by the dev server, stand in for GitHub (the repository may still be private).
const files = import.meta.glob<string>('../../company/{roles/*.md,HANDBOOK.md}', { query: '?raw', import: 'default', eager: true });
const texts: Record<string, string> = {};
if (!q.has('offline')) {
  for (const [path, text] of Object.entries(files)) {
    const role = /roles\/([\w-]+)\.md$/.exec(path)?.[1];
    texts[role ? links.roleRaw(role) : links.handbookRaw] = text;
  }
}
const source = fixtureSource(texts, 250);

function Preview() {
  const [snap, setSnap] = useState(START);
  const route = useRoute();
  useEffect(() => { document.title = `${routeTitle(route, id => nameOf(id, snap, ROLES))} (preview)`; }, [route, snap]);
  const set = (s: Partial<Settings>) => setSnap(v => ({ ...v, settings: { ...v.settings, ...s } }));
  const actions: Actions = {
    setPaused: async p => set({ paused: p, paused_reason: null }),
    boost: async percent => {
      const until = '2026-12-17T18:00:00Z';
      set({ boost_cap: percent / 100, boost_until: until });
      return new Date(until);
    },
    endBoost: async () => set({ boost_cap: null, boost_until: null }),
    setCap: async percent => set({ usage_cap: percent / 100 }),
  };
  return (
    <Dashboard snap={snap} roles={ROLES} now={NOW} actions={actions} route={route} source={source}
      events={route.page === 'employee' && route.id === 'engineer-1' ? EVENTS : []} onSignOut={() => window.alert('Sign out (preview)')} />
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>);
