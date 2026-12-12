/**
 * Reading public.cost_report(). Its exact shape is another builder's, so this is the one place that knows it, and it
 * reads defensively: either a jsonb object with per-day, per-employee and per-item arrays (several key spellings
 * accepted), or nothing usable (null). Numbers may arrive as strings (bigint and numeric do).
 */
import type { CostDay, CostReport } from './types';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
/** The first key of `keys` that `o` holds as a number. */
const pick = (o: Obj, keys: string[]): number | null => {
  for (const k of keys) { const n = num(o[k]); if (n != null) return n; }
  return null;
};
const arr = (o: Obj, keys: string[]): Obj[] => {
  for (const k of keys) if (Array.isArray(o[k])) return (o[k] as unknown[]).filter(isObj);
  return [];
};
const TOKENS = ['tokens', 'total_tokens', 'weighted_tokens'];
const COST = ['cost_usd', 'cost', 'usd', 'dollars'];
const SHIFTS = ['shifts', 'shift_count', 'count'];
const READ = ['cache_read', 'cache_read_tokens', 'cacheRead', 'cache_read_input_tokens'];
const WRITE = ['cache_write', 'cache_write_tokens', 'cacheWrite', 'cache_creation', 'cache_creation_input_tokens'];
const INPUT = ['input', 'input_tokens', 'inputTokens'];
const dayOf = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** The report, normalized, oldest day first; null when `raw` is not a report at all. */
export function parseCostReport(raw: unknown): CostReport | null {
  const r = typeof raw === 'string' ? (() => { try { return JSON.parse(raw) as unknown; } catch { return null; } })() : raw;
  if (!isObj(r)) return null;
  const dayRows = arr(r, ['by_day', 'per_day', 'days', 'daily']);
  const cacheRows = arr(r, ['cache_by_day', 'cache', 'cache_per_day']);
  const empRows = arr(r, ['by_employee', 'per_employee', 'employees']);
  const itemRows = arr(r, ['by_item', 'per_item', 'by_work_item', 'items', 'by_task']);
  if (!dayRows.length && !empRows.length && !itemRows.length && !cacheRows.length
    && !['by_day', 'per_day', 'days', 'by_employee', 'by_item'].some(k => k in r)) return null;

  const days = new Map<string, CostDay>();
  const get = (d: string) => {
    let x = days.get(d);
    if (!x) days.set(d, x = { day: d, tokens: 0, cost: 0, shifts: 0, cacheRead: 0, cacheWrite: 0, input: null });
    return x;
  };
  for (const row of dayRows) {
    const d = dayOf(row.day ?? row.date);
    if (!d) continue;
    const x = get(d);
    x.tokens += pick(row, TOKENS) ?? 0;
    x.cost += pick(row, COST) ?? 0;
    x.shifts += pick(row, SHIFTS) ?? 0;
    x.cacheRead += pick(row, READ) ?? 0;
    x.cacheWrite += pick(row, WRITE) ?? 0;
    const i = pick(row, INPUT);
    if (i != null) x.input = (x.input ?? 0) + i;
  }
  for (const row of cacheRows) {
    const d = dayOf(row.day ?? row.date);
    if (!d) continue;
    const x = get(d);
    x.cacheRead += pick(row, [...READ, 'read', 'reads']) ?? 0;
    x.cacheWrite += pick(row, [...WRITE, 'write', 'writes']) ?? 0;
  }
  return {
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    employees: empRows.flatMap(row => (typeof row.employee === 'string'
      ? [{ employee: row.employee, tokens: pick(row, TOKENS) ?? 0, cost: pick(row, COST) ?? 0, shifts: pick(row, SHIFTS) ?? 0 }] : []))
      .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
    items: itemRows.map(row => ({
      work_item: num(row.work_item ?? row.item ?? row.id), title: typeof row.title === 'string' ? row.title : null,
      tokens: pick(row, TOKENS) ?? 0, cost: pick(row, COST) ?? 0, shifts: pick(row, SHIFTS) ?? 0,
    })).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
  };
}
