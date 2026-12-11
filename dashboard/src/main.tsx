import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles.css';

const root = createRoot(document.getElementById('root')!);
// App loads after the styles, so a missing setting (src/supabase.ts throws) shows as text instead of a blank page.
import('./App').then(
  ({ App }) => root.render(<StrictMode><App /></StrictMode>),
  (e: unknown) => root.render(<p className="fatal">{e instanceof Error ? e.message : String(e)}</p>),
);
