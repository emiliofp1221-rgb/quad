/** Every write the dashboard makes. The notebook checks for the owner again (company/harness/sql/supabase.sql). */
export type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

export interface Actions {
  setPaused(paused: boolean): Promise<void>;
  /** Raises the cap to `percent` until the next weekly reset; returns when the boost ends. */
  boost(percent: number): Promise<Date>;
  endBoost(): Promise<void>;
  setCap(percent: number): Promise<void>;
}

export const BOOST_CHOICES = [60, 75, 90];
export const CAP_CHOICES = Array.from({ length: 17 }, (_, i) => 10 + 5 * i);

async function call(rpc: Rpc, fn: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

/** The four owner controls. `after` runs once a write lands (the page reloads its snapshot). */
export function makeActions(rpc: Rpc, after: () => unknown): Actions {
  return {
    async setPaused(paused) {
      await call(rpc, 'set_paused', { p: paused });
      await after();
    },
    async boost(percent) {
      if (!(percent >= 50 && percent <= 90)) throw new Error('Boost must be between 50% and 90%.');
      const until = await call(rpc, 'set_boost', { p_cap: percent / 100 });
      await after();
      return new Date(String(until));
    },
    async endBoost() {
      await call(rpc, 'clear_boost');
      await after();
    },
    async setCap(percent) {
      if (!(percent >= 10 && percent <= 90)) throw new Error('The cap must be between 10% and 90%.');
      await call(rpc, 'set_usage_cap', { p_cap: percent / 100 });
      await after();
    },
  };
}

interface OtpAuth {
  signInWithOtp(o: { email: string; options: { emailRedirectTo: string } }): PromiseLike<{ error: { message: string } | null }>;
}

/** Emails a sign-in link that comes back to `redirectTo`. Only the owner's account then sees anything (is_owner()). */
export async function sendSignInLink(auth: OtpAuth, email: string, redirectTo: string): Promise<void> {
  const clean = email.trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(clean)) throw new Error('Enter an email address.');
  const { error } = await auth.signInWithOtp({ email: clean, options: { emailRedirectTo: redirectTo } });
  if (error) throw new Error(error.message);
}
