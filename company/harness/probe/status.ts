import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
const show = async (label: string, q: string) => { console.log(`== ${label}`); for (const r of await sql.q(q)) console.log(JSON.stringify(r)); };
await show('queued by priority', "select priority, count(*)::int n, to_char(min(not_before),'HH24:MI') oldest from jobs where state='queued' and not_before <= now() group by priority order by priority");
await show('started since 13:00 by priority', "select priority, count(*)::int n from jobs where started_at > '2026-12-11T13:00Z' group by priority order by priority");
await show('settings', "select max_concurrent, daily_token_budget, fable_daily_tokens, auth_mode from settings");
await sql.end();
