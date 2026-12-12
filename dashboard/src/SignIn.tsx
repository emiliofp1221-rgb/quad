import { useState, type FormEvent } from 'react';

export function SignIn({ send }: { send(email: string): Promise<void> }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setState('sending');
    setError(null);
    try {
      await send(email);
      setState('sent');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState('idle');
    }
  };
  return (
    <main className="center">
      <form className="panel signin" onSubmit={e => void submit(e)}>
        <h1>Quad Co. control room</h1>
        {state === 'sent' ? <p>Check your email for a sign-in link. It opens the dashboard on whichever device you read it.</p> : (
          <>
            <label className="field">
              <span>Email</span>
              <input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} />
            </label>
            <button type="submit" className="btn primary" disabled={state === 'sending'}>
              {state === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
            </button>
          </>
        )}
        {error && <p className="result" data-tone="bad" role="alert">{error}</p>}
      </form>
    </main>
  );
}

export function NotOwner({ email, onSignOut }: { email?: string; onSignOut(): void }) {
  return (
    <main className="center">
      <div className="panel signin">
        <h1>Not this account</h1>
        <p>{`${email ?? 'This account'} cannot see the company. Only the owner's account can.`}</p>
        <button type="button" className="btn" onClick={onSignOut}>Sign out</button>
      </div>
    </main>
  );
}

export function Waiting({ text }: { text: string }) {
  return <main className="center"><p className="note" role="status">{text}</p></main>;
}
