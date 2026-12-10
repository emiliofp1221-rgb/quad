# Quad

Quad is a college-application planner for students and their counselors: a school list, essays, deadlines, notes and a shared workspace.

## Run it locally

```bash
npm install
npm run dev
```

The app needs a Supabase project. Put `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env.local`.

## Other commands

- `npm run build`: production build (Vercel runs this on every push to `main`)
- `npm run test:e2e`: browser tests with Playwright
- `npm run seed`: load the college list from `supabase/data/` into the database
