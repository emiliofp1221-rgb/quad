import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
const show = async (label: string, q: string) => { console.log(`== ${label}`); for (const r of await sql.q(q)) console.log(JSON.stringify(r)); };
await show('ceo jobs', "select id, kind, state, attempts, to_char(created_at,'MM-DD HH24:MI') created, to_char(not_before,'MM-DD HH24:MI') nb, left(note,160) note from jobs where role = 'ceo' order by id");
await show('ceo shifts', "select s.id, s.job, s.billing, s.outcome, to_char(s.started_at,'MM-DD HH24:MI') st, left(s.summary,300) summary from shifts s where s.employee = 'ceo' order by s.id");
await show('debate items', "select id, stage, left(title,70) title, to_char(updated_at,'MM-DD HH24:MI') upd from work_items where stage in ('debate','parked') order by id");
await sql.end();
