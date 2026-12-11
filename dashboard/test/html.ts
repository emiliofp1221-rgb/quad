import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';

/** Server-rendered HTML without React's <!-- --> separators between text nodes, so tests can match whole phrases. */
export const html = (el: ReactElement) => renderToString(el).replace(/<!-- -->/g, '');
