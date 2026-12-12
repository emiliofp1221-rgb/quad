import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
await sql.q('update settings set max_concurrent = 6');
for (const r of await sql.q("select max_concurrent, usage_cap, boost_cap from settings")) console.log('== SETTINGS ' + JSON.stringify(r));
for (const r of await sql.q("select count(*)::int running from jobs where state = 'running'")) console.log('== ' + JSON.stringify(r));
await sql.end();
