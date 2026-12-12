/**
 * Every write the dashboard makes, each in one place. The notebook checks for the owner again and validates every
 * argument again (company/harness/sql/supabase.sql); the checks here only give a clear message before the call.
 */
export type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

export type Size = 'small' | 'medium' | 'large';
export interface FileRequest {
  kind: 'idea' | 'bug'; title: string; body: string; size: Size; touchesData: boolean;
  /** Ideas only: whether it changes something people see. Sent inside the body (owner_file has no parameter for it). */
  changesScreens?: boolean;
}

export interface Actions {
  setPaused(paused: boolean): Promise<void>;
  /** Raises the cap to `percent` until the next weekly reset; returns when the boost ends. */
  boost(percent: number): Promise<Date>;
  endBoost(): Promise<void>;
  setCap(percent: number): Promise<void>;
  /** Files an idea or a bug as the owner; returns its work item number. */
  file(r: FileRequest): Promise<number>;
  /** Posts the owner's note on a work item; returns the message id. */
  post(item: number, body: string): Promise<number>;
  setFocus(text: string): Promise<void>;
  setMaxConcurrent(n: number): Promise<void>;
  /** Queues one run of a role's routine now; returns the job id. */
  runRoutine(role: string, name: string): Promise<number>;
  /** Moves an item's queued jobs to the front of the queue. */
  doNext(item: number): Promise<void>;
}

export const BOOST_CHOICES = [60, 75, 90];
export const CAP_CHOICES = Array.from({ length: 17 }, (_, i) => 10 + 5 * i);
export const CONCURRENCY_CHOICES = Array.from({ length: 10 }, (_, i) => i + 1);
export const LIMITS = { title: [3, 120], body: [1, 4000], note: [1, 2000], focus: 200 } as const;
export const SIZES: Size[] = ['small', 'medium', 'large'];

/** The line that carries "changes something people see" inside an owner-filed idea's body. */
export const screensLine = (yes: boolean) => `**Changes what people see:** ${yes ? 'yes' : 'no'}`;

/** The body owner_file receives: the description, and for an idea the screens line after a blank line. */
export function fileBody(r: Pick<FileRequest, 'kind' | 'body' | 'changesScreens'>): string {
  const text = r.body.trim();
  return r.kind === 'idea' ? `${text}\n\n${screensLine(r.changesScreens ?? true)}` : text;
}

/** What is wrong with a filing, field by field (empty when it can be sent). */
export function checkFile(r: FileRequest): Partial<Record<'kind' | 'title' | 'body' | 'size', string>> {
  const out: Partial<Record<'kind' | 'title' | 'body' | 'size', string>> = {};
  const title = r.title.trim();
  if (r.kind !== 'idea' && r.kind !== 'bug') out.kind = 'Choose idea or bug.';
  if (title.length < LIMITS.title[0]) out.title = `The title needs at least ${LIMITS.title[0]} characters.`;
  else if (title.length > LIMITS.title[1]) out.title = `The title can have at most ${LIMITS.title[1]} characters (it has ${title.length}).`;
  const body = r.body.trim();
  const sent = fileBody(r).length;
  if (body.length < LIMITS.body[0]) out.body = 'Say what it is about in a sentence or more.';
  else if (sent > LIMITS.body[1]) out.body = `The description can have at most ${LIMITS.body[1] - (sent - body.length)} characters (it has ${body.length}).`;
  if (!SIZES.includes(r.size)) out.size = 'Choose a rough size.';
  return out;
}

export function checkNote(body: string): string | null {
  const n = body.trim().length;
  if (n < LIMITS.note[0]) return 'Write the note first.';
  if (n > LIMITS.note[1]) return `A note can have at most ${LIMITS.note[1]} characters (it has ${n}).`;
  return null;
}

export function checkFocus(text: string): string | null {
  const n = text.trim().length;
  return n > LIMITS.focus ? `The focus line can have at most ${LIMITS.focus} characters (it has ${n}).` : null;
}

const NAME = /^[a-z][a-z-]*$/;

async function call(rpc: Rpc, fn: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}
const id = (v: unknown, what: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`The notebook did not return the new ${what}'s number.`);
  return n;
};

/** The owner controls. `after` runs once a write lands (the page reloads its snapshot). */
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
    async file(r) {
      const bad = Object.values(checkFile(r));
      if (bad.length) throw new Error(bad.join(' '));
      const out = await call(rpc, 'owner_file', {
        p_kind: r.kind, p_title: r.title.trim(), p_body: fileBody(r), p_size: r.size, p_touches_data: r.touchesData,
      });
      await after();
      return id(out, 'work item');
    },
    async post(item, body) {
      if (!Number.isInteger(item) || item <= 0) throw new Error('No work item to post on.');
      const bad = checkNote(body);
      if (bad) throw new Error(bad);
      const out = await call(rpc, 'owner_post', { p_item: item, p_body: body.trim() });
      await after();
      return id(out, 'note');
    },
    async setFocus(text) {
      const bad = checkFocus(text);
      if (bad) throw new Error(bad);
      await call(rpc, 'set_focus', { p_text: text.trim() });
      await after();
    },
    async setMaxConcurrent(n) {
      if (!Number.isInteger(n) || n < 1 || n > 10) throw new Error('Choose between 1 and 10 shifts at once.');
      await call(rpc, 'set_max_concurrent', { p_n: n });
      await after();
    },
    async runRoutine(role, name) {
      if (!NAME.test(role) || !NAME.test(name)) throw new Error('That routine name is not one the engine accepts.');
      const out = await call(rpc, 'owner_run_routine', { p_role: role, p_name: name });
      await after();
      return id(out, 'job');
    },
    async doNext(item) {
      if (!Number.isInteger(item) || item <= 0) throw new Error('No work item to move up.');
      await call(rpc, 'owner_do_next', { p_item: item });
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
