import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import type { Sql } from '../db.js';

/**
 * Plain Claude API calls paid from the owner's monthly API credits (ANTHROPIC_API_KEY only). Every call is written to
 * credits_ledger with its cost, and no call starts once this month's recorded spend reaches the budget.
 */
export const MODEL = 'claude-opus-5-6';
export const DEFAULT_BUDGET_USD = 30;

/** Dollars per million tokens. The one place prices live. Opus 5.6 is the model asked; the others are where the
 *  API's refusal fallback may send a call, so the ledger prices what actually ran. */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};
const DEAREST = Object.values(PRICES).reduce((a, b) => (b.output > a.output ? b : a));

type Tokens = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };

export function costUsd(model: string, u: Tokens): number {
  const p = PRICES[model] ?? DEAREST;
  return (u.input_tokens * p.input + u.output_tokens * p.output + (u.cache_read_input_tokens ?? 0) * p.cacheRead
    + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1e6;
}

export class CreditsError extends Error {}

export const creditsReady = (env: NodeJS.ProcessEnv): boolean => !!env.ANTHROPIC_API_KEY?.trim();

/** CREDITS_MONTHLY_BUDGET_USD (a repository variable the workflow passes), else $30. */
export function monthlyBudget(env: NodeJS.ProcessEnv): number {
  const n = Number(env.CREDITS_MONTHLY_BUDGET_USD);
  return env.CREDITS_MONTHLY_BUDGET_USD?.trim() && Number.isFinite(n) && n >= 0 ? n : DEFAULT_BUDGET_USD;
}

const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);

export async function monthSpend(sql: Sql, now = new Date()): Promise<number> {
  const [r] = await sql.q<{ s: number }>('select coalesce(sum(cost_usd), 0)::float8 as s from credits_ledger where day >= $1::date', [monthStart(now)]);
  return Number(r.s);
}

type Usage = Tokens & { iterations?: Array<Tokens & { type: string; model?: string | null }> | null };
type Reply = { model: string; stop_reason: string | null; usage: Usage; parsed_output: unknown };
export type ParseApi = (params: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming) => Promise<Reply>;

export interface CreditsDeps { sql: Sql; env?: NodeJS.ProcessEnv; now?: Date; api?: ParseApi }

function realApi(apiKey: string): ParseApi {
  // An explicit key: the SDK then ignores ANTHROPIC_AUTH_TOKEN and any saved profile.
  const client = new Anthropic({ apiKey });
  return p => client.beta.messages.parse(p) as unknown as Promise<Reply>;
}

/** What a call cost: each model that ran, at its own price (a refused call finished by a fallback model). */
function callCost(requested: string, r: Reply): number {
  const its = (r.usage.iterations ?? []).filter(i => i.type === 'message' || i.type === 'fallback_message');
  return its.length ? its.reduce((s, i) => s + costUsd(i.model ?? requested, i), 0) : costUsd(r.model, r.usage);
}

function plainError(e: unknown): CreditsError {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return new CreditsError(`ANTHROPIC_API_KEY was refused (${e.status}); renew the key or check the credits`);
  if (e instanceof Anthropic.RateLimitError) return new CreditsError('the API rate limit was hit; the next run tries again');
  if (e instanceof Anthropic.BadRequestError) return new CreditsError(`the API rejected the request (400): ${e.message.slice(0, 300)}`);
  if (e instanceof Anthropic.APIConnectionError) return new CreditsError('could not reach the API');
  if (e instanceof Anthropic.APIError) return new CreditsError(`the API failed (${e.status ?? 'no status'})`);
  return new CreditsError(`the call failed: ${e instanceof Error ? e.name : 'unknown error'}`);
}

/**
 * One request to Claude Opus 5.6 whose answer must match `schema` (structured outputs). Adaptive thinking stays on.
 * Throws a CreditsError with a plain message when the key is missing, the budget is spent, the API fails, or the
 * model stopped without a usable answer (checked from stop_reason before the answer is read).
 */
export async function askJson<T>(d: CreditsDeps, job: string, schema: z.ZodType<T>, system: string, user: string, maxTokens = 16_000): Promise<T> {
  const env = d.env ?? process.env, now = d.now ?? new Date();
  const key = env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new CreditsError('ANTHROPIC_API_KEY is not set');
  const budget = monthlyBudget(env), spent = await monthSpend(d.sql, now);
  if (spent >= budget) throw new CreditsError(`this month's API credits budget is spent ($${spent.toFixed(2)} of $${budget.toFixed(2)})`);
  const api = d.api ?? realApi(key);
  let r: Reply;
  try {
    r = await api({
      model: MODEL,
      max_tokens: maxTokens,
      thinking: { type: 'adaptive' },
      // If a safety classifier declines, the API reruns the request on a fallback model of its choosing.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { format: betaZodOutputFormat(schema as z.ZodType) },
      system,
      messages: [{ role: 'user', content: user }],
    });
  } catch (e) {
    throw plainError(e);
  }
  const u = r.usage;
  await d.sql.q(
    `insert into credits_ledger (day, at, job, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, stop_reason)
     values ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [now.toISOString().slice(0, 10), now, job, r.model, u.input_tokens, u.output_tokens, u.cache_read_input_tokens ?? 0,
      u.cache_creation_input_tokens ?? 0, callCost(MODEL, r), r.stop_reason]);
  if (r.stop_reason === 'refusal') throw new CreditsError('the model declined this request');
  if (r.stop_reason === 'max_tokens') throw new CreditsError('the answer was cut off at the token limit');
  if (r.parsed_output == null) throw new CreditsError(`no answer in the expected shape (stop reason ${r.stop_reason})`);
  return r.parsed_output as T;
}
