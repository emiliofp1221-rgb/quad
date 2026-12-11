import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
await sql.q('update settings set max_concurrent = 10');
for (const r of await sql.q("select max_concurrent, usage_cap, shift_util_estimate from settings")) console.log('== SETTINGS ' + JSON.stringify(r));
for (const r of await sql.q("select state, count(*)::int n from jobs where state in ('queued','running') group by state")) console.log('== JOBS ' + JSON.stringify(r));
await sql.end();
