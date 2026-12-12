import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Sql } from '../db.js';

/** The pages metrics.yml measures (Quad's routes in src/App.tsx), and the Lighthouse report file for each. */
export const PAGES = [{ page: '/', file: 'lh-home.json' }, { page: '/login', file: 'lh-login.json' }];

export interface PageScores { page: string; performance: number | null; accessibility: number | null; best_practices: number | null; seo: number | null }
export interface Measurement { sha: string; js_bytes: number; css_bytes: number; rows: PageScores[] }

const score = z.object({ score: z.number().min(0).max(1).nullable() }).optional();
const Report = z.object({ categories: z.object({ performance: score, accessibility: score, 'best-practices': score, seo: score }) });
const Sizes = z.object({ js_bytes: z.number().int().min(0), css_bytes: z.number().int().min(0) });

/** Lighthouse's four category scores, 0-100; null where Lighthouse could not score a category. */
export function lighthouseScores(report: unknown): Omit<PageScores, 'page'> {
  const c = Report.parse(report).categories;
  const pct = (x: { score: number | null } | undefined) => (x?.score == null ? null : Math.round(x.score * 100));
  return { performance: pct(c.performance), accessibility: pct(c.accessibility), best_practices: pct(c['best-practices']), seo: pct(c.seo) };
}

/** The files the measure job uploaded (sizes.json and one Lighthouse report per page), validated: they came from a
 *  job that ran the app's code. */
export async function readMeasurement(dir: string, sha: string): Promise<Measurement> {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not a commit: ${sha.slice(0, 60)}`);
  const json = async (f: string) => JSON.parse(await readFile(join(dir, f), 'utf8')) as unknown;
  const sizes = Sizes.parse(await json('sizes.json'));
  const rows: PageScores[] = [];
  for (const p of PAGES) rows.push({ page: p.page, ...lighthouseScores(await json(p.file)) });
  return { sha, ...sizes, rows };
}

export async function recordRelease(sql: Sql, m: Measurement, now = new Date()): Promise<void> {
  for (const r of m.rows)
    await sql.q(
      `insert into release_metrics (sha, page, at, js_bytes, css_bytes, performance, accessibility, best_practices, seo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (sha, page) do update set at = excluded.at, js_bytes = excluded.js_bytes, css_bytes = excluded.css_bytes,
         performance = excluded.performance, accessibility = excluded.accessibility, best_practices = excluded.best_practices, seo = excluded.seo`,
      [m.sha, r.page, now, m.js_bytes, m.css_bytes, r.performance, r.accessibility, r.best_practices, r.seo]);
}

type Row = { sha: string; page: string; at: Date; js_bytes: string | number; css_bytes: string | number } & Record<'performance' | 'accessibility' | 'best_practices' | 'seo', number | null>;

/** The latest measured release against the one before it, for briefings. */
export async function releaseText(sql: Sql): Promise<string> {
  const shas = await sql.q<{ sha: string; at: Date }>('select sha, max(at) as at from release_metrics group by sha order by 2 desc limit 2');
  if (!shas.length) return 'No release has been measured yet.';
  const rows = await sql.q<Row>('select * from release_metrics where sha = any($1) order by page', [shas.map(s => s.sha)]);
  const of = (sha: string) => rows.filter(r => r.sha === sha);
  const [cur, prev] = [of(shas[0].sha), shas[1] ? of(shas[1].sha) : []];
  const kb = (b: number) => Math.round(b / 1024);
  const size = (label: string, key: 'js_bytes' | 'css_bytes') => {
    const now = Number(cur[0][key]);
    if (!prev.length) return `${label} ${kb(now)} KB`;
    const was = Number(prev[0][key]), d = now - was;
    return `${label} ${kb(now)} KB (${d === 0 ? 'same' : `${d > 0 ? '+' : '-'}${kb(Math.abs(d))} KB, ${d > 0 ? '+' : ''}${was ? Math.round((100 * d) / was) : 0}%`})`;
  };
  const names = [['performance', 'performance'], ['accessibility', 'accessibility'], ['best_practices', 'best practices'], ['seo', 'SEO']] as const;
  const page = (r: Row) => {
    const p = prev.find(x => x.page === r.page);
    return `- ${r.page}: ` + names.map(([k, n]) => {
      const v = r[k], w = p?.[k];
      if (v == null) return `${n} n/a`;
      if (!p) return `${n} ${v}`;
      if (w == null) return `${n} ${v} (was n/a)`;
      const d = Math.round(v - w);
      return `${n} ${v} (${d === 0 ? 'same' : d > 0 ? `+${d}` : d})`;
    }).join(', ');
  };
  const head = `Release ${shas[0].sha.slice(0, 7)} (measured ${shas[0].at.toISOString().slice(0, 10)})${prev.length ? `, compared with ${shas[1].sha.slice(0, 7)}` : ''}:`;
  return [head, `${size('JavaScript', 'js_bytes')}, ${size('CSS', 'css_bytes')}.`, 'Lighthouse scores out of 100:', ...cur.map(page)].join('\n');
}

// metrics.yml's record job: `npx tsx src/signals/metrics.ts <dir>`, with GITHUB_SHA and NOTEBOOK_URL set.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { openSql } = await import('../db.js');
  const m = await readMeasurement(resolve(process.argv[2] ?? 'metrics'), process.env.GITHUB_SHA ?? '');
  const sql = await openSql();
  try {
    await recordRelease(sql, m);
    console.log(`recorded release numbers for ${m.sha.slice(0, 7)}`);
  } finally { await sql.end(); }
}
