import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signalsNotebook } from './helpers.js';
import { lighthouseScores, readMeasurement, recordRelease, releaseText, PAGES } from '../src/signals/metrics.js';

const lh = (p: number, a: number, b: number | null, s: number) => ({
  lighthouseVersion: '13.8.0',
  categories: { performance: { score: p }, accessibility: { score: a }, 'best-practices': { score: b }, seo: { score: s } },
});
const SHA1 = 'a'.repeat(40), SHA2 = 'b'.repeat(40);

describe('numbers per release', () => {
  it('measures the real routes: / and /login', () => {
    expect(PAGES.map(p => p.page)).toEqual(['/', '/login']);
  });

  it('reads Lighthouse scores as 0-100, keeping a category Lighthouse could not score as null', () => {
    expect(lighthouseScores(lh(0.91, 1, null, 0.856))).toEqual({ performance: 91, accessibility: 100, best_practices: null, seo: 86 });
    expect(() => lighthouseScores({ categories: { performance: { score: 'x' } } })).toThrow();
  });

  it('reads one measured release from the files the measure job uploaded, refusing a bad commit or bad sizes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'm-'));
    await writeFile(join(dir, 'sizes.json'), JSON.stringify({ js_bytes: 500_000, css_bytes: 40_000 }));
    await writeFile(join(dir, 'lh-home.json'), JSON.stringify(lh(0.9, 0.95, 1, 0.9)));
    await writeFile(join(dir, 'lh-login.json'), JSON.stringify(lh(0.8, 0.9, 1, 0.8)));
    const m = await readMeasurement(dir, SHA1);
    expect(m.rows).toEqual([
      { page: '/', performance: 90, accessibility: 95, best_practices: 100, seo: 90 },
      { page: '/login', performance: 80, accessibility: 90, best_practices: 100, seo: 80 },
    ]);
    expect(m.js_bytes).toBe(500_000);
    await expect(readMeasurement(dir, 'main; drop table x')).rejects.toThrow(/commit/);
    await writeFile(join(dir, 'sizes.json'), JSON.stringify({ js_bytes: -1, css_bytes: 0 }));
    await expect(readMeasurement(dir, SHA1)).rejects.toThrow();
  });

  it('stores one row per commit and page, and compares the latest release with the previous one', async () => {
    const sql = await signalsNotebook();
    expect(await releaseText(sql)).toMatch(/No release has been measured yet/);
    const rows = (p: number) => [
      { page: '/', performance: p, accessibility: 95, best_practices: 100, seo: 90 },
      { page: '/login', performance: p - 10, accessibility: 90, best_practices: null, seo: 80 },
    ];
    await recordRelease(sql, { sha: SHA1, js_bytes: 500_000, css_bytes: 40_000, rows: rows(90) }, new Date('2026-12-10T00:00:00Z'));
    expect(await releaseText(sql)).toMatch(/aaaaaaa.*JavaScript 488 KB, CSS 39 KB/s);
    await recordRelease(sql, { sha: SHA2, js_bytes: 550_000, css_bytes: 40_000, rows: rows(80) }, new Date('2026-12-11T00:00:00Z'));
    // A re-run for the same commit replaces its rows instead of adding more.
    await recordRelease(sql, { sha: SHA2, js_bytes: 550_000, css_bytes: 40_000, rows: rows(80) }, new Date('2026-12-11T00:01:00Z'));
    expect(await sql.q('select 1 from release_metrics')).toHaveLength(4);
    const t = await releaseText(sql);
    expect(t).toMatch(/bbbbbbb .*compared with aaaaaaa/);
    expect(t).toMatch(/JavaScript 537 KB \(\+49 KB, \+10%\)/);
    expect(t).toMatch(/\/: performance 80 \(-10\), accessibility 95 \(same\), best practices 100 \(same\), SEO 90 \(same\)/);
    expect(t).toMatch(/\/login: performance 70 \(-10\).*best practices n\/a/);
  });
});
