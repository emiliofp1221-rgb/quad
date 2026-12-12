import { useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { NotOwner, SignIn, Waiting } from './SignIn';
import { Dashboard } from './Dashboard';
import { useNotebook, useTimeline } from './data';
import { makeActions, sendSignInLink, type Rpc } from './actions';
import { ROLES } from './roles';
import { notebookSource } from './details';
import { routeTitle, useRoute } from './route';
import { nameOf } from './derive';

const rpc: Rpc = (fn, args) => supabase.rpc(fn, args);
const source = notebookSource(supabase);
const signOut = () => void supabase.auth.signOut();

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [owner, setOwner] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;
  useEffect(() => {
    setOwner(undefined);
    if (!userId) return;
    let live = true;
    void supabase.rpc('is_owner').then(({ data, error }) => { if (live) setOwner(!error && data === true); });
    return () => { live = false; };
  }, [userId]);

  if (session === undefined) return <Waiting text="Loading…" />;
  if (!session) return <SignIn send={email => sendSignInLink(supabase.auth, email, window.location.origin)} />;
  if (owner === undefined) return <Waiting text="Checking your account…" />;
  if (!owner) return <NotOwner email={session.user.email} onSignOut={signOut} />;
  return <Live />;
}

function Live() {
  const { snap, log, error, reload, bus } = useNotebook(supabase);
  const route = useRoute();
  // Only an open employee page follows that employee's events live.
  const events = useTimeline(supabase, bus, route.page === 'employee' ? route.id : null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const actions = useMemo(() => makeActions(rpc, reload), [reload]);
  useEffect(() => {
    document.title = routeTitle(route, id => (snap ? nameOf(id, snap, ROLES) : id));
  }, [route, snap]);
  if (!snap) return <Waiting text={error ? `The notebook did not answer: ${error}. Trying again every minute.` : 'Loading the company…'} />;
  return (
    <Dashboard snap={snap} roles={ROLES} now={now} error={error} actions={actions} route={route} source={source} bus={bus} events={events}
      log={log} onSignOut={signOut} />
  );
}
