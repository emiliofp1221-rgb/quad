import { describe, it, expect } from 'vitest';
import { checkFile, checkFocus, checkNote, fileBody, makeActions, screensLine, sendSignInLink, type FileRequest, type Rpc } from '../src/actions';

function fakeRpc(result: { data?: unknown; error?: { message: string } } = {}) {
  const calls: [string, unknown][] = [];
  const rpc: Rpc = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve({ data: result.data ?? null, error: result.error ?? null });
  };
  return { rpc, calls };
}

const IDEA: FileRequest = { kind: 'idea', title: 'Counselors invite a class', body: 'Setting up a class takes an evening.', size: 'medium', touchesData: true, changesScreens: false };

describe('owner controls', () => {
  it('pause, boost, end the boost and set the cap through the owner functions, then reload', async () => {
    const { rpc, calls } = fakeRpc({ data: '2026-12-17T18:00:00+00:00' });
    let reloads = 0;
    const a = makeActions(rpc, () => { reloads++; });
    await a.setPaused(true);
    expect((await a.boost(75)).toISOString()).toBe('2026-12-17T18:00:00.000Z');
    await a.endBoost();
    await a.setCap(20);
    expect(calls).toEqual([['set_paused', { p: true }], ['set_boost', { p_cap: 0.75 }], ['clear_boost', undefined], ['set_usage_cap', { p_cap: 0.2 }]]);
    expect(reloads).toBe(4);
  });

  it('refuse values out of range before calling the notebook', async () => {
    const { rpc, calls } = fakeRpc();
    const a = makeActions(rpc, () => {});
    await expect(a.boost(95)).rejects.toThrow('Boost must be between 50% and 90%.');
    await expect(a.boost(40)).rejects.toThrow('Boost must be between 50% and 90%.');
    await expect(a.setCap(5)).rejects.toThrow('The cap must be between 10% and 90%.');
    expect(calls).toEqual([]);
  });

  it("pass the notebook's refusal on", async () => {
    const { rpc } = fakeRpc({ error: { message: 'not allowed' } });
    await expect(makeActions(rpc, () => {}).setPaused(false)).rejects.toThrow('not allowed');
    await expect(makeActions(rpc, () => {}).file(IDEA)).rejects.toThrow('not allowed');
  });

  it('send a sign-in link that returns to this page', async () => {
    const sent: unknown[] = [];
    const auth = { signInWithOtp: async (o: { email: string; options: { emailRedirectTo: string } }) => { sent.push(o); return { error: null }; } };
    await sendSignInLink(auth, '  owner@example.com ', 'https://dashboard.example');
    expect(sent).toEqual([{ email: 'owner@example.com', options: { emailRedirectTo: 'https://dashboard.example' } }]);
    await expect(sendSignInLink(auth, 'nope', 'https://dashboard.example')).rejects.toThrow('Enter an email address.');
  });
});

describe('filing an idea or a bug (owner_file)', () => {
  it('sends the kind, trimmed title, body with the screens line, size and data flag, and returns the new item', async () => {
    const { rpc, calls } = fakeRpc({ data: 42 });
    let reloads = 0;
    const id = await makeActions(rpc, () => { reloads++; }).file({ ...IDEA, title: '  Counselors invite a class ' });
    expect(id).toBe(42);
    expect(reloads).toBe(1);
    expect(calls).toEqual([['owner_file', {
      p_kind: 'idea', p_title: 'Counselors invite a class', p_body: 'Setting up a class takes an evening.\n\n**Changes what people see:** no',
      p_size: 'medium', p_touches_data: true,
    }]]);
  });

  it('puts the screens line only on ideas, defaulting to yes', () => {
    expect(fileBody({ kind: 'idea', body: ' x ' })).toBe(`x\n\n${screensLine(true)}`);
    expect(fileBody({ kind: 'bug', body: 'Spam folder.', changesScreens: true })).toBe('Spam folder.');
  });

  it('checks the title, description, kind and size field by field', () => {
    expect(checkFile(IDEA)).toEqual({});
    expect(checkFile({ ...IDEA, title: 'ab', body: '  ' })).toEqual({
      title: 'The title needs at least 3 characters.', body: 'Say what it is about in a sentence or more.',
    });
    expect(checkFile({ ...IDEA, title: 'x'.repeat(121) }).title).toBe('The title can have at most 120 characters (it has 121).');
    // The screens line counts towards owner_file's 4000 characters.
    expect(checkFile({ ...IDEA, body: 'x'.repeat(3990) }).body).toMatch(/^The description can have at most 3967 characters/);
    expect(checkFile({ ...IDEA, kind: 'bug', body: 'x'.repeat(4000) }).body).toBeUndefined();
    expect(checkFile({ ...IDEA, kind: 'chore' as never, size: 'huge' as never })).toMatchObject({ kind: 'Choose idea or bug.', size: 'Choose a rough size.' });
  });

  it('refuses an invalid filing before calling the notebook', async () => {
    const { rpc, calls } = fakeRpc({ data: 1 });
    await expect(makeActions(rpc, () => {}).file({ ...IDEA, title: '' })).rejects.toThrow('The title needs at least 3 characters.');
    expect(calls).toEqual([]);
  });

  it('says so when the notebook returns no item number', async () => {
    const { rpc } = fakeRpc({ data: null });
    await expect(makeActions(rpc, () => {}).file(IDEA)).rejects.toThrow("The notebook did not return the new work item's number.");
  });
});

describe('the other owner writes', () => {
  it('post a note on an item (owner_post), trimmed, and return its id', async () => {
    const { rpc, calls } = fakeRpc({ data: '77' });
    expect(await makeActions(rpc, () => {}).post(12, '  Keep it short.  ')).toBe(77);
    expect(calls).toEqual([['owner_post', { p_item: 12, p_body: 'Keep it short.' }]]);
  });

  it('refuse an empty or too long note, or no item', async () => {
    const { rpc, calls } = fakeRpc({ data: 1 });
    const a = makeActions(rpc, () => {});
    await expect(a.post(12, '   ')).rejects.toThrow('Write the note first.');
    await expect(a.post(12, 'x'.repeat(2001))).rejects.toThrow('A note can have at most 2000 characters (it has 2001).');
    await expect(a.post(0, 'hi')).rejects.toThrow('No work item to post on.');
    expect(calls).toEqual([]);
    expect(checkNote('ok')).toBeNull();
  });

  it('set the focus line (set_focus), allowing an empty one, up to 200 characters', async () => {
    const { rpc, calls } = fakeRpc();
    const a = makeActions(rpc, () => {});
    await a.setFocus('  Counselors first.  ');
    await a.setFocus('');
    await expect(a.setFocus('x'.repeat(201))).rejects.toThrow('The focus line can have at most 200 characters (it has 201).');
    expect(calls).toEqual([['set_focus', { p_text: 'Counselors first.' }], ['set_focus', { p_text: '' }]]);
    expect(checkFocus('x'.repeat(200))).toBeNull();
  });

  it('set how many shifts run at once (set_max_concurrent), 1 to 10 whole', async () => {
    const { rpc, calls } = fakeRpc();
    const a = makeActions(rpc, () => {});
    await a.setMaxConcurrent(4);
    for (const n of [0, 11, 2.5]) await expect(a.setMaxConcurrent(n)).rejects.toThrow('Choose between 1 and 10 shifts at once.');
    expect(calls).toEqual([['set_max_concurrent', { p_n: 4 }]]);
  });

  it('run a routine now (owner_run_routine), with names the engine accepts', async () => {
    const { rpc, calls } = fakeRpc({ data: 501 });
    const a = makeActions(rpc, () => {});
    expect(await a.runRoutine('chief-of-staff', 'daily-summary')).toBe(501);
    await expect(a.runRoutine('Chief', 'x')).rejects.toThrow('That routine name is not one the engine accepts.');
    await expect(a.runRoutine('ceo', "x'; drop")).rejects.toThrow('That routine name is not one the engine accepts.');
    expect(calls).toEqual([['owner_run_routine', { p_role: 'chief-of-staff', p_name: 'daily-summary' }]]);
  });

  it('move an item to the front (owner_do_next)', async () => {
    const { rpc, calls } = fakeRpc();
    let reloads = 0;
    const a = makeActions(rpc, () => { reloads++; });
    await a.doNext(14);
    await expect(a.doNext(-1)).rejects.toThrow('No work item to move up.');
    expect(calls).toEqual([['owner_do_next', { p_item: 14 }]]);
    expect(reloads).toBe(1);
  });
});
