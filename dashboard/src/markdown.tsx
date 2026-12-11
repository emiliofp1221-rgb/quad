/**
 * A small markdown renderer for untrusted text (notebook rows, role files, the handbook). It builds React elements
 * only, so any HTML in the source shows as text. Supported: headings, paragraphs, bullet and numbered lists, tables,
 * quotes, code blocks, rules, and inline **bold**, *italic*, `code` and [links](https://…). Links must be https.
 */
import type { ReactNode } from 'react';

export type Inline = string | { t: 'code'; c: string } | { t: 'b'; c: Inline[] } | { t: 'i'; c: Inline[] } | { t: 'a'; href: string; c: Inline[] };
export type Block =
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'p'; c: Inline[] }
  | { t: 'ul' | 'ol'; items: Inline[][] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { t: 'quote'; c: Inline[] }
  | { t: 'code'; text: string }
  | { t: 'hr' };

/** Only absolute https links survive; anything else (javascript:, data:, relative) renders as plain text. */
export function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

const INLINE = /(`+)([^`]+?)\1|\*\*([^*]+?)\*\*|__([^_]+?)__|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w])/;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) { out.push(rest); break; }
    if (m.index) out.push(rest.slice(0, m.index));
    if (m[2] != null) out.push({ t: 'code', c: m[2] });
    else if (m[3] != null || m[4] != null) out.push({ t: 'b', c: parseInline(m[3] ?? m[4]) });
    else if (m[5] != null) {
      const href = safeHref(m[6]);
      out.push(href ? { t: 'a', href, c: parseInline(m[5]) } : m[0]);
    } else out.push({ t: 'i', c: parseInline(m[7] ?? m[8]) });
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => parseInline(c.trim()));
const isRule = (l: string) => /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l);
const isTableSep = (l: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) && l.includes('|');
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBER = /^\s*\d+[.)]\s+(.*)$/;

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      out.push({ t: 'code', text: body.join('\n') });
      i++;
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) { out.push({ t: 'h', level: h[1].length, c: parseInline(h[2]) }); i++; continue; }
    if (isRule(line)) { out.push({ t: 'hr' }); i++; continue; }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      out.push({ t: 'table', head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push({ t: 'quote', c: parseInline(body.join(' ')) });
      continue;
    }
    const list = BULLET.test(line) ? 'ul' : NUMBER.test(line) ? 'ol' : null;
    if (list) {
      const re = list === 'ul' ? BULLET : NUMBER;
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const l = lines[i];
        const nested = /^\s{2,}/.test(l); // nested items are flattened into the list
        const m = BULLET.exec(l) ?? NUMBER.exec(l);
        if (m && (nested || re.test(l))) items.push(m[1]);
        else if (l.trim() && nested && items.length) items[items.length - 1] += ` ${l.trim()}`;
        else break;
      }
      out.push({ t: list, items: items.map(parseInline) });
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>)/.test(lines[i]) && !BULLET.test(lines[i])
      && !NUMBER.test(lines[i]) && !isRule(lines[i]); i++) para.push(lines[i].trim());
    if (!para.length) { para.push(line.trim()); i++; }
    out.push({ t: 'p', c: parseInline(para.join('\n')) }); // line breaks are kept (.md p is pre-line): posts are often "three lines"
  }
  return out;
}

function inline(c: Inline[], key = ''): ReactNode {
  return c.map((n, i) => {
    const k = `${key}.${i}`;
    if (typeof n === 'string') return n;
    if (n.t === 'code') return <code key={k}>{n.c}</code>;
    if (n.t === 'b') return <strong key={k}>{inline(n.c, k)}</strong>;
    if (n.t === 'i') return <em key={k}>{inline(n.c, k)}</em>;
    return <a key={k} href={n.href} target="_blank" rel="noopener noreferrer nofollow">{inline(n.c, k)}</a>;
  });
}

type H = 'h2' | 'h3' | 'h4' | 'h5' | 'h6';

/** `top` is the heading tag a "#" heading becomes, so the text fits under the page's own headings. */
export function Markdown({ text, top = 3, className }: { text: string; top?: 2 | 3 | 4 | 5; className?: string }) {
  const blocks = parseMarkdown(text);
  return (
    <div className={className ? `md ${className}` : 'md'}>
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'h': { const Tag = `h${Math.min(6, b.level + top - 1)}` as H; return <Tag key={i}>{inline(b.c)}</Tag>; }
          case 'p': return <p key={i}>{inline(b.c)}</p>;
          case 'ul': return <ul key={i}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ul>;
          case 'ol': return <ol key={i}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ol>;
          case 'quote': return <blockquote key={i}>{inline(b.c)}</blockquote>;
          case 'code': return <pre key={i}><code>{b.text}</code></pre>;
          case 'hr': return <hr key={i} />;
          case 'table': return (
            <div className="scroll" key={i}>
              <table className="t">
                <thead><tr>{b.head.map((c, j) => <th scope="col" key={j}>{inline(c)}</th>)}</tr></thead>
                <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          );
        }
      })}
    </div>
  );
}
