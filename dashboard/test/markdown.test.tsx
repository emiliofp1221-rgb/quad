import { describe, it, expect } from 'vitest';
import { Markdown, parseInline, parseMarkdown, safeHref } from '../src/markdown';
import { html } from './html';

describe('the markdown renderer', () => {
  it('reads headings, paragraphs, lists, tables, quotes, code and rules', () => {
    const md = '# Title\n\nOne line\nand the next.\n\n- a\n- **b**\n  continued\n\n1. one\n2. two\n\n| A | B |\n|---|:-:|\n| 1 | `x` |\n\n> said\n\n```\n<b>code</b>\n```\n\n---';
    expect(parseMarkdown(md).map(b => b.t)).toEqual(['h', 'p', 'ul', 'ol', 'table', 'quote', 'code', 'hr']);
    const h = html(<Markdown text={md} />);
    for (const s of ['<h3>Title</h3>', '<p>One line\nand the next.</p>', '<li><strong>b</strong> continued</li>', '<ol><li>one</li>',
      '<th scope="col">A</th>', '<td><code>x</code></td>', '<blockquote>said</blockquote>', '<pre><code>&lt;b&gt;code&lt;/b&gt;</code></pre>', '<hr/>'])
      expect(h, s).toContain(s);
  });

  it('places headings under the page’s own', () => {
    expect(html(<Markdown text={'# A\n## B'} top={4} />)).toContain('<h4>A</h4><h5>B</h5>');
  });

  it('reads inline bold, italics, code and links', () => {
    expect(parseInline('a **b** *c* `d` [e](https://x.org/p)')).toEqual([
      'a ', { t: 'b', c: ['b'] }, ' ', { t: 'i', c: ['c'] }, ' ', { t: 'code', c: 'd' }, ' ', { t: 'a', href: 'https://x.org/p', c: ['e'] },
    ]);
    expect(parseInline('snake_case_name stays')).toEqual(['snake_case_name stays']);
  });

  it('allows https links only', () => {
    expect(safeHref('https://github.com/x')).toBe('https://github.com/x');
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'http://x.org', '/relative', '//x.org', 'vbscript:x'])
      expect(safeHref(bad), bad).toBeNull();
  });

  it('shows an XSS attempt as harmless text', () => {
    const attack = [
      '<script>alert(1)</script>',
      '<img src=x onerror="alert(1)">',
      '[click](javascript:alert(document.cookie))',
      '[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
      '[quote](https://ok.org/"onmouseover="alert(1))',
      '<a href="javascript:alert(1)">x</a>',
      '| <iframe src=javascript:alert(1)> | b |\n|---|---|\n| <svg onload=alert(1)> | c |',
      '```\n</code><script>alert(1)</script>\n```',
    ].join('\n\n');
    const h = html(<Markdown text={attack} />);
    expect(h).not.toMatch(/<(script|img|iframe|svg)\b/i); // no real tags, only escaped text
    expect(h).not.toMatch(/href="(?!https:)/i); // no link but https
    expect(h).not.toMatch(/<[^>]*\son\w+=/i); // no event handler on any real tag
    expect(h).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(h).toContain('[click](javascript:alert(document.cookie))');
    // The one https link survives, with its quote escaped inside the attribute, and opens safely.
    expect(h).toContain('href="https://ok.org/%22onmouseover=%22alert(1"');
    expect(h).toContain('rel="noopener noreferrer nofollow"');
  });
});
