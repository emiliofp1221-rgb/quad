/**
 * Dev only: `npm run dev`, then /preview.html. The dashboard on test fixture data, with every owner action working
 * in the page (nothing is sent anywhere). `?paused`, `?releases`, `?credits`, `?held` and `?stale` start in those
 * states; `?empty` shows an empty company; `?nocost` drops the cost report; `?offline` makes every GitHub fetch fail.
 * Every page works: #/item/12, #/employee/engineer-1, #/history, #/company. vite build builds index.html only, so this
 * file (and the role files it reads) never ships.
 */
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import { Dashboard } from './Dashboard';
import { checkFile, checkFocus, checkNote, fileBody, type Actions } from './actions';
import type { EventRow, Message, Settings, Snapshot } from './types';
import { routeTitle, useRoute } from './route';
import { nameOf } from './derive';
import { links } from './story';
import { ROLES } from './roles';
import { applyTheme, readTheme } from './ui';
import { EVENTS, LOG, NOW, SNAP } from '../test/fixture';
import { DECISIONS, fixtureSource } from '../test/fixture-detail';

applyTheme(readTheme());
const q = new URLSearchParams(location.search);
// The real roster (from company/roles at build time): everyone the fixture leaves out is off shift.
const ids = [...ROLES].flatMap(([id, r]) => ((r.headcount ?? 1) > 1 ? Array.from({ length: r.headcount! }, (_, i) => `${id}-${i + 1}`) : [id]));
const START: Snapshot = q.has('empty') ? {
  ...SNAP, employees: [], items: [], reviews: [], jobs: [], decisions: [], usage: [], alerts: [], posts: [], shifts: [], cost: null,
  report: { by_employee: [], by_task: [], by_day: [] }, settings: { ...SNAP.settings, chores: {}, owner_focus: '' },
} : {
  ...SNAP,
  employees: [...SNAP.employees, ...ids.filter(id => !SNAP.employees.some(e => e.id === id))
    .map(id => ({ id, role: id.replace(/-\d+$/, ''), state: 'off' as const, work_item: null, status_line: '', shift_started: null }))],
  decisions: [...DECISIONS].reverse(),
  cost: q.has('nocost') ? null : SNAP.cost,
  items: q.has('broken') ? SNAP.items.map(w => (w.id === 16 ? { ...w, stage: 'broken' as const } : w)) : SNAP.items,
  usage: q.has('held') ? SNAP.usage.map(u => (u.window_type === 'five_hour' ? { ...u, utilization: 0.56 } : u)) : SNAP.usage,
  settings: {
    ...SNAP.settings,
    ...(q.has('paused') ? { paused: true, paused_reason: 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)' } : {}),
    ...(q.has('releases') ? { releases_paused: true, releases_paused_reason: 'Production deploys are not reported to GitHub.' } : {}),
    ...(q.has('credits') ? { auth_mode: 'credits' as const, auth_retry_at: '2026-12-10T18:00:00Z' } : {}),
    ...(q.has('stale') ? { chores: { sweep: '2026-12-10T11:10:00Z' } } : {}),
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
const live = { messages: [] as Message[] };
const source = fixtureSource(texts, 250, live);
let filed = 100;
const later = (ms = 400) => new Promise(r => setTimeout(r, ms));
/** `?fail` makes every owner action fail, to see the error states. */
const failing = q.has('fail');
const maybeFail = async () => { await later(); if (failing) throw new Error('permission denied for function (preview ?fail)'); };

function Preview() {
  const [snap, setSnap] = useState(START);
  const [log, setLog] = useState<EventRow[]>(q.has('empty') ? [] : LOG);
  const route = useRoute();
  useEffect(() => { document.title = `${routeTitle(route, id => nameOf(id, snap, ROLES))} (preview)`; }, [route, snap]);
  // A new log line every few seconds, so the live log moves.
  useEffect(() => {
    if (q.has('empty')) return;
    let n = 1000;
    const t = setInterval(() => setLog(l => [{ id: ++n, shift: 77, employee: 'engineer-1', at: new Date(NOW.getTime() + (n - 1000) * 1000).toISOString(),
      kind: 'tool', tool: n % 3 ? 'Read' : 'Bash', target: n % 3 ? `src/app/essay/part-${n % 7}.tsx` : 'npm test -- essay', text: null }, ...l].slice(0, 300)), 4000);
    return () => clearInterval(t);
  }, []);
  const set = (s: Partial<Settings>) => setSnap(v => ({ ...v, settings: { ...v.settings, ...s } }));
  const actions: Actions = useMemo(() => ({
    setPaused: async p => { await maybeFail(); set({ paused: p, paused_reason: null }); },
    boost: async percent => {
      await maybeFail();
      const until = '2026-12-17T18:00:00Z';
      set({ boost_cap: percent / 100, boost_until: until });
      return new Date(until);
    },
    endBoost: async () => { await maybeFail(); set({ boost_cap: null, boost_until: null }); },
    setCap: async percent => { await maybeFail(); set({ usage_cap: percent / 100 }); },
    file: async r => {
      const bad = Object.values(checkFile(r));
      if (bad.length) throw new Error(bad.join(' '));
      await maybeFail();
      const id = ++filed;
      setSnap(v => {
        const at = new Date().toISOString();
        return { ...v, items: [{ id, kind: r.kind, title: r.title.trim(), stage: r.kind === 'idea' ? 'debate' : 'decided', author: 'owner', owner: null,
          size: r.size, pr: null, created_at: at, updated_at: at }, ...v.items] };
      });
      console.info('owner_file body (preview):', fileBody(r));
      return id;
    },
    post: async (item, body) => {
      const bad = checkNote(body);
      if (bad) throw new Error(bad);
      await maybeFail();
      const m: Message = { id: 5000 + live.messages.length, work_item: item, author: 'owner', kind: 'note', body: body.trim(), created_at: new Date().toISOString() };
      live.messages.push(m);
      setSnap(v => ({ ...v, posts: [m, ...v.posts] }));
      return m.id;
    },
    setFocus: async text => { const bad = checkFocus(text); if (bad) throw new Error(bad); await maybeFail(); set({ owner_focus: text.trim() }); },
    setMaxConcurrent: async n => { await maybeFail(); set({ max_concurrent: n }); },
    runRoutine: async (role, name) => {
      await maybeFail();
      const id = 9000 + Math.floor(Math.random() * 999);
      setSnap(v => ({ ...v, jobs: [...v.jobs, { id, role, employee: null, work_item: null, kind: `routine:${name}`, state: 'queued', priority: 60,
        not_before: new Date().toISOString(), created_at: new Date().toISOString(), started_at: null }] }));
      return id;
    },
    doNext: async item => {
      await maybeFail();
      setSnap(v => ({ ...v, jobs: v.jobs.map(j => (j.work_item === item && j.state === 'queued' && (j.priority ?? 99) > 29
        ? { ...j, priority: 29, not_before: NOW.toISOString() } : j)) }));
    },
  }), []);
  return (
    <Dashboard snap={snap} roles={ROLES} now={NOW} actions={actions} route={route} source={source} log={log}
      events={route.page === 'employee' && route.id === 'engineer-1' ? EVENTS : []} onSignOut={() => window.alert('Sign out (preview)')} />
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>);
