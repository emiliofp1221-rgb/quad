import { openSql } from '../src/db.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
const show = async (label: string, q: string) => { console.log(`== ${label}`); for (const r of await sql.q(q)) console.log(JSON.stringify(r)); };
await show('job 132', "select j.id, j.role, j.kind, j.work_item, s.employee, s.outcome, left(s.summary, 700) summary from jobs j join shifts s on s.job = j.id where j.id = 132");
await show('test events', "select left(text, 220) t from events where shift = (select max(id) from shifts where job = 132) and (text ilike '%test:e2e%' or text ilike '%passed%' or text ilike '%supabaseKey%' or target ilike '%test:e2e%' or target ilike '%playwright%') order by id limit 12");
await sql.end();
