import type { Sql } from './db.js';
import { setBoost, clearBoost } from './governor.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const plain = (d: Date) =>
  `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;

/** `boost [cap]` and `boost off`. Returns the line to print; throws the validation error for a bad cap. */
export async function boostCommand(sql: Sql, args: string[], now: Date): Promise<string> {
  if (args[0] === 'off') {
    await clearBoost(sql);
    return 'Boost cleared. The usage cap is back to normal.';
  }
  const given = args[0] === undefined ? 0.75 : Number(args[0]);
  if (!Number.isFinite(given)) throw new Error(`boost cap "${args[0]}" is not a number`);
  // 50 to 90 reads as a percent, 0.5 to 0.9 as a fraction. Anything else goes to setBoost to be refused.
  const cap = given >= 50 && given <= 90 ? given / 100 : given;
  const until = await setBoost(sql, cap, now);
  const [known] = await sql.q<{ resets_at: Date | null }>("select resets_at from usage where window_type = 'seven_day'");
  const why = known?.resets_at && known.resets_at.getTime() === until.getTime()
    ? 'the next weekly reset' : '7 days from now; no weekly reset known yet';
  return `Boost to ${Math.round(cap * 100)}% until ${plain(until)} (${why})`;
}
