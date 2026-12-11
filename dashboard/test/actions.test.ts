import { describe, it, expect } from 'vitest';
import { makeActions, sendSignInLink, type Rpc } from '../src/actions';

function fakeRpc(result: { data?: unknown; error?: { message: string } } = {}) {
  const calls: [string, unknown][] = [];
  const rpc: Rpc = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve({ data: result.data ?? null, error: result.error ?? null });
  };
  return { rpc, calls };
}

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
  });

  it('send a sign-in link that returns to this page', async () => {
    const sent: unknown[] = [];
    const auth = { signInWithOtp: async (o: { email: string; options: { emailRedirectTo: string } }) => { sent.push(o); return { error: null }; } };
    await sendSignInLink(auth, '  owner@example.com ', 'https://dashboard.example');
    expect(sent).toEqual([{ email: 'owner@example.com', options: { emailRedirectTo: 'https://dashboard.example' } }]);
    await expect(sendSignInLink(auth, 'nope', 'https://dashboard.example')).rejects.toThrow('Enter an email address.');
  });
});
