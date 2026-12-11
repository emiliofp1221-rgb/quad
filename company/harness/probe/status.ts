import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
for (const r of await sql.q("select id, stage from work_items where id = 14")) console.log('== ITEM ' + JSON.stringify(r));
for (const r of await sql.q("select decided_by, what, left(why,400) why, to_char(created_at,'HH24:MI') at from decisions order by id desc limit 3")) console.log('== DECISION ' + JSON.stringify(r));
for (const r of await sql.q("select s.job, s.outcome, to_char(s.ended_at,'HH24:MI') ended, left(s.summary,300) summary from shifts s where s.employee='ceo' order by s.id desc limit 1")) console.log('== CEO ' + JSON.stringify(r));
await sql.end();
