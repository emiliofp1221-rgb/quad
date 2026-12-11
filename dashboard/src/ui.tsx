/** Small pieces every page shares. */
import type { ReactNode } from 'react';
import { href } from './route';
import type { Tone } from './story';
import { when } from './format';

export const Chip = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className={`chip ${tone}`}>{children}</span>;

/** An employee's name, linking to their profile. */
export const Person = ({ id, name }: { id: string; name(id: string): string }) =>
  id === 'engine' || id === 'owner' ? <>{id === 'engine' ? 'The engine' : 'You'}</> : <a href={href.employee(id)}>{name(id)}</a>;

/** "#12 Counselor invites", linking to its story. */
export const ItemLink = ({ id, title }: { id: number; title?: string | null }) => <a href={href.item(id)}>{`#${id}${title ? ` ${title}` : ''}`}</a>;

export const Time = ({ at, timeZone }: { at: string; timeZone?: string }) => <time dateTime={at}>{when(at, timeZone)}</time>;

/** Where this page sits: Overview / History / … The last crumb is the page itself. */
export function Crumbs({ trail }: { trail: [string, string?][] }) {
  return (
    <nav aria-label="You are here" className="crumbs">
      <ol>
        {trail.map(([label, to], i) => (
          <li key={i}>{to ? <a href={to}>{label}</a> : <span aria-current="page">{label}</span>}</li>
        ))}
      </ol>
    </nav>
  );
}

/** Grey bars in the shape of what is coming. */
export const Loading = ({ what }: { what: string }) => (
  <div className="loading" role="status" aria-live="polite">
    <span className="visually-hidden">{`Loading ${what}…`}</span>
    <span className="bone" /><span className="bone short" /><span className="bone" />
  </div>
);

/** A failed read. With data still on screen it says it is showing the last copy. */
export const LoadError = ({ error, stale }: { error: string; stale?: boolean }) => (
  <p className="banner bad" role="alert">
    {stale ? `The notebook did not answer (${error}). This is what it showed last.` : `This could not be loaded: ${error}. It tries again with the next update.`}
  </p>
);

/** What an empty part of a page means, and what will fill it. */
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
