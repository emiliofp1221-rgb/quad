import { describe, it, expect, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { signalsNotebook } from './helpers.js';
import { askJson, costUsd, monthlyBudget, monthSpend, creditsReady, CreditsError, MODEL, type ParseApi } from '../src/credits/client.js';

const Answer = z.object({ ok: z.boolean() });
const usage = { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const reply = (o: Record<string, unknown> = {}) => ({ model: MODEL, stop_reason: 'end_turn', content: [], usage, parsed_output: { ok: true }, ...o });
const env = { ANTHROPIC_API_KEY: 'sk-test-not-real' };
const now = new Date('2026-12-11T04:00:00Z');

describe('credits client', () => {
  it('prices calls from one table: Opus 5 at $5 in, $25 out, $0.50 cache reads, $6.25 cache writes per million', () => {
    expect(costUsd(MODEL, { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 })).toBeCloseTo(36.75);
    // A model missing from the table is priced at the dearest entry, never as free.
    expect(costUsd('claude-unknown', { input_tokens: 1e6, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })).toBeGreaterThanOrEqual(4);
  });

  it('only runs with ANTHROPIC_API_KEY, and reads the monthly budget from the environment (default $30)', () => {
    expect(creditsReady({})).toBe(false);
    expect(creditsReady({ ANTHROPIC_API_KEY: '  ' })).toBe(false);
    expect(creditsReady(env)).toBe(true);
    expect(monthlyBudget({})).toBe(30);
    expect(monthlyBudget({ CREDITS_MONTHLY_BUDGET_USD: '12.5' })).toBe(12.5);
    expect(monthlyBudget({ CREDITS_MONTHLY_BUDGET_USD: 'lots' })).toBe(30);
    expect(monthlyBudget({ CREDITS_MONTHLY_BUDGET_USD: '-1' })).toBe(30);
  });

  it('asks Opus 5 with adaptive thinking and a JSON schema, and records the call in the ledger', async () => {
    const sql = await signalsNotebook();
    const api = vi.fn<ParseApi>(async () => reply() as never);
    expect(await askJson({ sql, env, now, api }, 'dedupe', Answer, 'system text', 'user text')).toEqual({ ok: true });
    const p = api.mock.calls[0][0] as Record<string, any>;
    expect(p.model).toBe('claude-opus-5');
    expect(p.thinking).toEqual({ type: 'adaptive' });
    expect(p.output_config.format.type).toBe('json_schema');
    expect(p.system).toBe('system text');
    expect(p.messages).toEqual([{ role: 'user', content: 'user text' }]);
    expect(JSON.stringify(p)).not.toContain('sk-test-not-real');
    const [row] = await sql.q<Record<string, unknown>>('select day::text, job, model, input_tokens::int, output_tokens::int, cost_usd::float8 as cost, stop_reason from credits_ledger');
    expect(row).toEqual({ day: '2026-12-11', job: 'dedupe', model: MODEL, input_tokens: 1_000_000, output_tokens: 100_000, cost: 7.5, stop_reason: 'end_turn' });
    expect(await monthSpend(sql, now)).toBeCloseTo(7.5);
  });

  it("refuses to call once the month's recorded spend reaches the budget", async () => {
    const sql = await signalsNotebook();
    await sql.q("insert into credits_ledger (day, job, model, cost_usd) values ('2026-11-30','x',$1, 100), ('2026-12-01','x',$1, 29.99)", [MODEL]);
    const api = vi.fn<ParseApi>(async () => reply() as never);
    await askJson({ sql, env, now, api }, 'j', Answer, 's', 'u'); // $29.99 of $30: one more call goes
    await expect(askJson({ sql, env, now, api }, 'j', Answer, 's', 'u')).rejects.toThrow(/budget/);
    expect(api).toHaveBeenCalledTimes(1);
    await expect(askJson({ sql, env: { ...env, CREDITS_MONTHLY_BUDGET_USD: '100' }, now, api }, 'j', Answer, 's', 'u')).resolves.toEqual({ ok: true });
  });

  it('checks the stop reason before reading the answer, recording the spend either way', async () => {
    const sql = await signalsNotebook();
    for (const stop_reason of ['refusal', 'max_tokens']) {
      const api = vi.fn<ParseApi>(async () => reply({ stop_reason, parsed_output: { ok: true } }) as never);
      await expect(askJson({ sql, env, now, api }, 'j', Answer, 's', 'u')).rejects.toThrow(CreditsError);
    }
    const api = vi.fn<ParseApi>(async () => reply({ parsed_output: null }) as never);
    await expect(askJson({ sql, env, now, api }, 'j', Answer, 's', 'u')).rejects.toThrow(/no answer/);
    expect(await sql.q('select stop_reason from credits_ledger order by id')).toEqual([{ stop_reason: 'refusal' }, { stop_reason: 'max_tokens' }, { stop_reason: 'end_turn' }]);
  });

  it('prices a call a fallback model finished by each model that ran', async () => {
    const sql = await signalsNotebook();
    const one = { input_tokens: 1e6, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null };
    const api = vi.fn<ParseApi>(async () => reply({ model: 'claude-opus-4-8', usage: { ...usage, input_tokens: 2e6, output_tokens: 0,
      iterations: [{ ...one, type: 'message', model: MODEL }, { ...one, type: 'fallback_message', model: 'claude-opus-4-8' }] } }) as never);
    await askJson({ sql, env, now, api }, 'j', Answer, 's', 'u');
    expect((await sql.q<{ c: number }>('select cost_usd::float8 as c from credits_ledger'))[0].c).toBeCloseTo(5 + 5);
  });

  it('turns API errors into plain messages that never contain the key', async () => {
    const sql = await signalsNotebook();
    const fail = (e: Error) => vi.fn<ParseApi>(async () => { throw e; });
    const auth = new Anthropic.AuthenticationError(401, { type: 'error' }, 'invalid x-api-key', new Headers());
    await expect(askJson({ sql, env, now, api: fail(auth) }, 'j', Answer, 's', 'u')).rejects.toThrow(/ANTHROPIC_API_KEY was refused/);
    const rate = new Anthropic.RateLimitError(429, { type: 'error' }, 'slow down', new Headers());
    await expect(askJson({ sql, env, now, api: fail(rate) }, 'j', Answer, 's', 'u')).rejects.toThrow(/rate limit/);
    const conn = new Anthropic.APIConnectionError({ message: 'socket hang up' });
    await expect(askJson({ sql, env, now, api: fail(conn) }, 'j', Answer, 's', 'u')).rejects.toThrow(/could not reach/);
    await expect(askJson({ sql, env: {}, now }, 'j', Answer, 's', 'u')).rejects.toThrow(/ANTHROPIC_API_KEY is not set/);
  });
});
