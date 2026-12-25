import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { avatarColor } from '../src/lib/utils';

// #108: the text #107 left below WCAG 1.4.3 (4.5:1). Table headers, .quiet,
// .brief-foot, white on the accent button and coloured avatars, the marketing
// .ed-ava initials, the counselor Today warn count and the "watch" status.
// No browser: reads the CSS and TSX and does the WCAG maths.

const read = (p: string) =>
  readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const tokens = read('src/styles/tokens.css');

function tokenValue(name: string): string {
  const m = tokens.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
  if (!m) throw new Error(`token ${name} not found`);
  return m[1].trim();
}

function resolveHex(nameOrVar: string, depth = 0): string {
  if (depth > 8) throw new Error(`token ${nameOrVar} loops`);
  const asVar = nameOrVar.match(/^var\((--[\w-]+)\)$/);
  const v = tokenValue(asVar ? asVar[1] : nameOrVar);
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) return resolveHex(ref[1], depth + 1);
  if (!/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${nameOrVar} is not a plain hex: ${v}`);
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

function hueSat(hex: string): [number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const l = (mx + mn) / 2;
  return [(h * 60 + 360) % 360, d ? d / (1 - Math.abs(2 * l - 1)) : 0];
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

const decl = (block: string, prop: string) =>
  block.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1].trim();

/** The last value `prop` gets for `selector` in `file` (later rules win). */
function lastDecl(file: string, selector: string, prop: string): string {
  const vals = blocksFor(read(file), selector).map((b) => decl(b, prop)).filter(Boolean) as string[];
  expect(vals.length, `${selector} sets ${prop} in ${file}`).toBeGreaterThan(0);
  return vals.at(-1)!;
}

// The page surfaces text sits on. Hard-coded so a change can't move both sides.
const SURFACES = { white: '#ffffff', paper: '#faf8f3', 'paper-deep': '#f2efe7' };

test.describe('#108 remaining text contrast', () => {
  test('surface tokens are the ones the ratios below assume', () => {
    expect(resolveHex('--stone-0')).toBe(SURFACES.white);
    expect(resolveHex('--stone-50')).toBe(SURFACES.paper);
    expect(resolveHex('--stone-100')).toBe(SURFACES['paper-deep']);
    expect(resolveHex('--on-accent')).toBe('#ffffff');
  });

  const muted: Array<[file: string, selector: string]> = [
    ['src/styles/ui.css', '.table th'],
    ['src/styles/ui.css', '.quiet'],
    ['src/styles/app.css', '.brief-foot'],
  ];
  for (const [file, selector] of muted) {
    test(`${selector} sets its colour with --text-muted, never --ink-3 / stone-400 / stone-500`, () => {
      const colours = blocksFor(read(file), selector).map((b) => decl(b, 'color')).filter(Boolean) as string[];
      expect(colours.length, `${selector} sets a colour`).toBeGreaterThan(0);
      for (const c of colours) expect(c.match(/--ink-3|--stone-400|--stone-500/)?.[0]).toBeUndefined();
      expect(colours.at(-1)).toBe('var(--text-muted)');
    });
  }

  for (const state of ['.btn-accent', '.btn-accent:hover', '.btn-accent:active']) {
    test(`white on the ${state} fill reaches 4.5:1`, () => {
      expect(lastDecl('src/styles/ui.css', '.btn-accent', 'color')).toBe('var(--on-accent)');
      const fill = resolveHex(lastDecl('src/styles/ui.css', state, 'background'));
      expect(ratio('#ffffff', fill), `${state} ${fill}`).toBeGreaterThanOrEqual(4.5);
    });
  }

  test('the accent button fill is darker than the old clay-500, which measured 4.37:1', () => {
    expect(ratio('#ffffff', '#cf4f2b')).toBeLessThan(4.5); // b35f3f2's fill, so the test above bites
    expect(resolveHex(lastDecl('src/styles/ui.css', '.btn-accent', 'background'))).not.toBe('#cf4f2b');
  });

  test('no rule anywhere puts white text on a fill under 4.5:1 (badges, counts, flags)', () => {
    const files = ['src/styles/ui.css', 'src/styles/app.css', 'src/styles/base.css', 'src/marketing/marketing.css'];
    const bad: string[] = [];
    let checked = 0;
    for (const f of files) {
      const re = /([^{}]+)\{([^{}]*)\}/g;
      const css = read(f);
      let m: RegExpExecArray | null;
      while ((m = re.exec(css))) {
        const fg = decl(m[2], 'color');
        const bg = decl(m[2], 'background') ?? decl(m[2], 'background-color');
        if (!fg || !bg || !/^(#fff|#ffffff|var\(--(on-accent|stone-0)\))$/i.test(fg)) continue;
        if (!/^var\(--[\w-]+\)$/.test(bg)) continue;
        let hex: string;
        try { hex = resolveHex(bg); } catch { continue; }
        checked++;
        if (ratio('#ffffff', hex) < 4.5) bad.push(`${f} ${m[1].trim()}: white on ${bg} ${hex}`);
      }
    }
    expect(checked, 'rules with white text on a token fill').toBeGreaterThanOrEqual(4);
    expect(bad).toEqual([]);
  });

  test('every coloured .avatar background carries white initials at 4.5:1', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) seen.add(avatarColor(`seed-${i}`).toLowerCase());
    expect(seen.size).toBe(6); // the whole palette was reached
    expect(seen.has('#cf4f2b'), 'old accent avatar').toBe(false);
    for (const c of seen) expect(ratio('#ffffff', c), `avatar ${c}`).toBeGreaterThanOrEqual(4.5);
  });

  test('every marketing .ed-ava tint carries its white initial at 4.5:1', () => {
    expect(lastDecl('src/marketing/marketing.css', '.ed-ava', 'color')).toBe('var(--stone-0)');
    const tints: string[] = [];
    for (const f of ['StudentsMarketing', 'CounselorsMarketing', 'PricingMarketing']) {
      let src = '';
      try { src = read(`src/marketing/${f}.tsx`); } catch { continue; }
      for (const m of src.matchAll(/className="ed-ava" style=\{\{ background: '(var\(--[\w-]+\))' \}\}/g)) tints.push(m[1]);
      for (const m of src.matchAll(/\btint(?:: |=)['"](var\(--[\w-]+\))['"]/g)) tints.push(m[1]);
    }
    expect(tints.length).toBeGreaterThan(10);
    expect(tints, 'the neighbour "N" tint').not.toContain('var(--stone-500)');
    for (const t of tints) expect(ratio('#ffffff', resolveHex(t)), `.ed-ava on ${t}`).toBeGreaterThanOrEqual(4.5);
  });

  const onSurfaces: Array<[file: string, selector: string]> = [
    ['src/styles/app.css', '.cfig-warn .n'],
    ['src/styles/app.css', '.rstat.st-watch'],
  ];
  for (const [file, selector] of onSurfaces) {
    test(`${selector} reaches 4.5:1 on white, paper and paper-deep`, () => {
      const fg = resolveHex(lastDecl(file, selector, 'color'));
      for (const [name, bg] of Object.entries(SURFACES))
        expect(ratio(fg, bg), `${selector} ${fg} on ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  }

  test('"watch" keeps a hue of its own beside "need" and "move"', () => {
    const [watchH, watchS] = hueSat(resolveHex(lastDecl('src/styles/app.css', '.rstat.st-watch', 'color')));
    const [needH] = hueSat(resolveHex(lastDecl('src/styles/app.css', '.rstat.st-need', 'color')));
    const [, moveS] = hueSat(resolveHex(lastDecl('src/styles/app.css', '.rstat.st-move', 'color')));
    expect(Math.abs(watchH - needH), 'watch vs need hue').toBeGreaterThanOrEqual(20);
    expect(watchS - moveS, 'watch is a colour, move is a grey').toBeGreaterThanOrEqual(0.5);
  });

  test('borders, icons and decorative fills keep their colours', () => {
    expect(resolveHex('--ink-3')).toBe('#857e6d');
    expect(resolveHex('--stone-400')).toBe('#b0a894');
    expect(resolveHex('--border-strong')).toBe('#b0a894');
    expect(resolveHex('--accent')).toBe('#cf4f2b');
    expect(resolveHex('--warning')).toBe('#de9b0a');
  });
});

// #228: the amber labels. --gold-deep and a few rules pointed text at sun-700,
// which reads 3.95:1 on the amber tint and 4.44:1 even on white.
test.describe('#228 amber text contrast', () => {
  const FILES = ['src/styles/ui.css', 'src/styles/app.css', 'src/styles/base.css', 'src/marketing/marketing.css'];
  const SUN_700 = '#a06e05';
  const declsOf = (css: string) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, block]) =>
      block.split(';').flatMap((d) => {
        const m = d.match(/^\s*([\w-]+)\s*:\s*([\s\S]+?)\s*$/);
        return m ? [{ selector: selector.trim().replace(/\s+/g, ' '), prop: m[1], value: m[2] }] : [];
      }));

  /** Every value each custom property is given, in the tokens or in any rule. */
  const customProps = new Map<string, Set<string>>();
  for (const css of [tokens, ...FILES.map(read)])
    for (const { prop, value } of declsOf(css))
      if (prop.startsWith('--')) customProps.set(prop, (customProps.get(prop) ?? new Set()).add(value));

  /** Can `value` come out as sun-700, through any chain of custom properties? */
  function reaches700(value: string, seen: string[] = []): boolean {
    if (value.toLowerCase().includes(SUN_700)) return true;
    return [...value.matchAll(/var\(\s*(--[\w-]+)/g)].some(([, name]) =>
      !seen.includes(name) && [...(customProps.get(name) ?? [])].some((v) => reaches700(v, [...seen, name])));
  }

  test('no rule sets text in sun-700, directly or through a token', () => {
    expect(resolveHex('--sun-700')).toBe(SUN_700);
    // The walk follows a token and a property set by another rule.
    expect(reaches700('var(--cat-target)')).toBe(true);
    expect(customProps.get('--note-accent')?.size ?? 0).toBeGreaterThan(3);
    const colours = FILES.flatMap((f) =>
      declsOf(read(f)).filter((d) => d.prop === 'color').map((d) => ({ ...d, f })));
    expect(colours.length, 'text colours read').toBeGreaterThan(300);
    expect(colours.filter((d) => reaches700(d.value)).map((d) => `${d.f} ${d.selector}: ${d.value}`)).toEqual([]);
  });

  const APP = 'src/styles/app.css', UI = 'src/styles/ui.css', MK = 'src/marketing/marketing.css';
  const labels: Array<[file: string, selector: string]> = [
    [UI, '.tag-sun'], [UI, '.chip-target'],
    [APP, '.st-chip.st-drafting'], [APP, '.lvl-ib'], [APP, '.test-psat'], [APP, '.uc-warn'],
    [APP, '.balance-note'], [APP, '.outcome-btn.on.waitlisted'], [APP, '.fit-below'],
    [APP, '.req-check.is-in_progress'],
    [MK, '.m-gold'], [MK, '.mk-save'], [MK, '.cm-sheet .c-yellow'],
  ];
  for (const [file, selector] of labels) {
    test(`${selector} reaches 4.5:1 on its own background`, () => {
      const fg = resolveHex(lastDecl(file, selector, 'color'));
      const bg = resolveHex(lastDecl(file, selector, 'background'));
      expect(ratio(fg, bg), `${selector} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    });
  }

  for (const selector of ['.topic-essay', '.note-color-sun']) {
    test(`${selector} note labels reach 4.5:1 on the note tint`, () => {
      const fg = resolveHex(lastDecl(APP, selector, '--note-accent'));
      const bg = resolveHex(lastDecl(APP, selector, '--note-tint'));
      expect(ratio(fg, bg), `${selector} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    });
  }

  test('--gold-deep reads as text on every page surface', () => {
    for (const [name, bg] of Object.entries(SURFACES))
      expect(ratio(resolveHex('--gold-deep'), bg), `gold-deep on ${name}`).toBeGreaterThanOrEqual(4.5);
  });
});
