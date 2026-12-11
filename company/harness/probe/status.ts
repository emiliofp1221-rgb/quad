import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
for (const r of await sql.q("select id, role, kind, work_item, state, priority, to_char(not_before,'HH24:MI') nb from jobs where state in ('running') or (role='ceo' and state <> 'done') order by state, id")) console.log('== ' + JSON.stringify(r));
for (const r of await sql.q("select role, count(*)::int n from jobs where state='queued' and not_before <= now() group by role order by n desc")) console.log('== Q ' + JSON.stringify(r));
await sql.end();
