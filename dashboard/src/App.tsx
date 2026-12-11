import { useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { NotOwner, SignIn, Waiting } from './SignIn';
import { Dashboard } from './Dashboard';
import { useNotebook, useTimeline } from './data';
import { makeActions, sendSignInLink, type Rpc } from './actions';
import { ROLES } from './roles';

const rpc: Rpc = (fn, args) => supabase.rpc(fn, args);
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
  const { snap, error, reload } = useNotebook(supabase);
  const [who, setWho] = useState<string | null>(null);
  const events = useTimeline(supabase, who);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const actions = useMemo(() => makeActions(rpc, reload), [reload]);
  if (!snap) return <Waiting text={error ? `The notebook did not answer: ${error}. Trying again every minute.` : 'Loading the company…'} />;
  return (
    <Dashboard snap={snap} roles={ROLES} now={now} error={error} actions={actions}
      timeline={who ? { employee: who, events } : null} onTimeline={setWho} onSignOut={signOut} />
  );
}
