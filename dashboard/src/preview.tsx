/**
 * Dev only: `npm run dev`, then /preview.html. The dashboard on test/fixture.ts data, with controls that change it in
 * the page. `?paused` and `?releases` start with those banners. vite build builds index.html only, so this never ships.
 */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles.css';
import { Dashboard } from './Dashboard';
import type { Actions } from './actions';
import type { Settings, Snapshot } from './types';
import { EVENTS, NOW, ROLES, SNAP } from '../test/fixture';

const q = new URLSearchParams(location.search);
const START: Snapshot = {
  ...SNAP,
  settings: {
    ...SNAP.settings,
    ...(q.has('paused') ? { paused: true, paused_reason: 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)' } : {}),
    ...(q.has('releases') ? { releases_paused: true, releases_paused_reason: 'Production deploys are not reported to GitHub.' } : {}),
  },
};

function Preview() {
  const [snap, setSnap] = useState(START);
  const [who, setWho] = useState<string | null>(null);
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
    <Dashboard snap={snap} roles={ROLES} now={NOW} actions={actions} timeline={who ? { employee: who, events: EVENTS } : null}
      onTimeline={setWho} onSignOut={() => window.alert('Sign out (preview)')} />
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>);
