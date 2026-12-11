import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
const rows = await sql.q(`select s.id, j.work_item, s.outcome, to_char(s.ended_at,'HH24:MI') ended, s.summary,
    (select r.verdict from reviews r where r.work_item = j.work_item and r.check_name = 'tests' and r.created_at >= s.started_at order by r.id desc limit 1) verdict,
    (select r.findings::text from reviews r where r.work_item = j.work_item and r.check_name = 'tests' and r.created_at >= s.started_at order by r.id desc limit 1) findings
  from shifts s join jobs j on j.id = s.job
  where j.kind = 'check:tests' and s.started_at > '2026-12-11T19:16:00Z' and s.ended_at is not null order by s.id desc limit 3`);
console.log('== QA_RESULT ' + rows.length);
for (const r of rows) console.log(JSON.stringify(r));
await sql.end();
