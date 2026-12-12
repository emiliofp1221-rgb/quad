import { openSql } from '../src/db.js';
import { clearBoost } from '../src/governor.js';
const sql = await openSql(process.env.NOTEBOOK_URL!);
await clearBoost(sql);
for (const r of await sql.q("select usage_cap, boost_cap, boost_until from settings")) console.log('== SETTINGS ' + JSON.stringify(r));
await sql.end();
