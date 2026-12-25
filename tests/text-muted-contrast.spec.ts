import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// #107: hints and secondary text must reach WCAG 1.4.3 (4.5:1) on every page
// surface, while --ink-3 / stone-400 stay as they are for borders and icons.
// No browser: reads the CSS files and does the WCAG maths.

const read = (p: string) =>
  readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const tokens = read('src/styles/tokens.css');

function tokenValue(name: string): string {
  const m = tokens.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
  if (!m) throw new Error(`token ${name} not found`);
  return m[1].trim();
}

function resolveHex(name: string, depth = 0): string {
  if (depth > 8) throw new Error(`token ${name} loops`);
  const v = tokenValue(name);
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) return resolveHex(ref[1], depth + 1);
  if (!/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${name} is not a plain hex: ${v}`);
  return v.toLowerCase();
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Every declaration block whose selector list contains `selector` exactly. */
function blocksFor(css: string, selector: string): string[] {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const sels = m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    if (sels.includes(selector)) out.push(m[2]);
  }
  return out;
}

const colorOf = (block: string) => block.match(/(?:^|[;\s])color\s*:\s*([^;]+)/)?.[1].trim();

test.describe('#107 secondary text contrast', () => {
  test('the hint/secondary text token reaches 4.5:1 on white, paper and paper-deep', () => {
    const fg = resolveHex('--text-muted');
    // Hard-coded backgrounds too, so a change that darkens the surfaces can't
    // move both sides of the sum.
    expect(resolveHex('--stone-0')).toBe('#ffffff');
    expect(resolveHex('--stone-50')).toBe('#faf8f3');
    expect(resolveHex('--stone-100')).toBe('#f2efe7');
    for (const bg of ['--stone-0', '--stone-50', '--stone-100']) {
      const r = ratio(fg, resolveHex(bg));
      expect(r, `--text-muted ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('#231 the token reaches 4.5:1 on both feedback request boxes', () => {
    const app = read('src/styles/app.css');
    const boxes: Array<[selector: string, surface: string, hex: string]> = [
      ['.review-ask', '--surface-card', '#ffffff'],
      ['.review-ask.is-mine', '--gold-tint', '#fdf1cf'],
    ];
    for (const [selector, surface, hex] of boxes) {
      expect(blocksFor(app, selector).join(';')).toContain(`background: var(${surface})`);
      expect(resolveHex(surface)).toBe(hex);
      const r = ratio(resolveHex('--text-muted'), resolveHex(surface));
      expect(r, `--text-muted on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('stays a step lighter than --text-secondary, so the hierarchy holds', () => {
    expect(resolveHex('--text-muted')).not.toBe(resolveHex('--text-secondary'));
    expect(luminance(resolveHex('--text-muted'))).toBeGreaterThan(luminance(resolveHex('--text-secondary')));
  });

  test('--ink-3 and stone-400 are unchanged for borders, icons and decoration', () => {
    expect(resolveHex('--ink-3')).toBe('#857e6d');
    expect(resolveHex('--stone-500')).toBe('#857e6d');
    expect(resolveHex('--stone-400')).toBe('#b0a894');
    expect(resolveHex('--border-strong')).toBe('#b0a894');
  });

  const rules: Array<[file: string, selector: string]> = [
    ['src/styles/ui.css', '.field-hint'],
    ['src/styles/base.css', '.u-faint'],
    ['src/styles/ui.css', '.meta'],
    ['src/styles/app.css', '.meta.is-stale'],
    ['src/styles/ui.css', '.rsub'],
    ['src/styles/app.css', '.clane .eyebrow'],
    // #202: the small caps labels and the settled/resolved comment folds.
    ['src/styles/base.css', '.u-caps'],
    ['src/styles/app.css', '.resolved-fold summary'],
    // #231: the time on a feedback request, on the yellow box and the white one.
    ['src/styles/app.css', '.review-ask-time'],
    ['src/marketing/marketing.css', '.mk-tabs a'],
    ['src/marketing/marketing.css', '.ed-fine'],
  ];

  for (const [file, selector] of rules) {
    test(`${selector} sets its colour with --text-muted, never --ink-3 / stone-400 / stone-500`, () => {
      const blocks = blocksFor(read(file), selector);
      expect(blocks.length, `${selector} in ${file}`).toBeGreaterThan(0);
      const colours = blocks.map(colorOf).filter(Boolean) as string[];
      expect(colours.length, `${selector} sets a colour`).toBeGreaterThan(0);
      for (const c of colours) {
        expect(c.match(/--ink-3|--stone-400|--stone-500/)?.[0]).toBeUndefined();
      }
      expect(colours.at(-1)).toBe('var(--text-muted)');
    });
  }

  test('the marketing footer text is .u-faint, so it uses the same token', () => {
    const layout = read('src/marketing/MarketingLayout.tsx');
    const footer = layout.match(/<footer className="mk-foot">[\s\S]*?<\/footer>/)?.[0] ?? '';
    expect(footer).toMatch(/<p className="[^"]*\bu-faint\b/);
  });

  test('stale "last seen" is not told by colour alone', () => {
    const blocks = blocksFor(read('src/styles/app.css'), '.meta.is-stale');
    const decl = blocks.join(';');
    expect(decl).toMatch(/font-style\s*:\s*italic/);
  });
});
