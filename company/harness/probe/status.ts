import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
const show = async (label: string, q: string) => { console.log(`== ${label}`); for (const r of await sql.q(q)) console.log(JSON.stringify(r)); };
await show('item 14', "select id, kind, stage, author, owner, pr, branch, size, left(title,100) title, to_char(created_at,'MM-DD HH24:MI') created, to_char(updated_at,'MM-DD HH24:MI') updated from work_items where id = 14");
await show('jobs for 14', "select id, role, employee, kind, state, attempts, to_char(not_before,'MM-DD HH24:MI') nb, left(note,200) note from jobs where work_item = 14 order by id");
await show('messages on 14 (latest 12)', "select id, author, kind, to_char(created_at,'MM-DD HH24:MI') at, left(body,300) body from messages where work_item = 14 order by id desc limit 12");
await show('decisions on 14', "select * from decisions where work_item = 14 order by id desc limit 3");
await show('shifts on 14', "select s.id, s.employee, j.kind, s.outcome, to_char(s.ended_at,'MM-DD HH24:MI') ended from shifts s join jobs j on j.id = s.job where j.work_item = 14 order by s.id desc limit 10");
await sql.end();
