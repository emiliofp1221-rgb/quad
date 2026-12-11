import type { UsageReport } from './types';
import { day, tokens } from './format';

/** Usage by employee, work item and day (public.usage_report). */
export function UsageTables({ report, name }: { report: UsageReport; name(id: string): string }) {
  const top = Math.max(1, ...report.by_day.map(d => d.tokens));
  return (
    <section aria-labelledby="usage">
      <h2 id="usage">Usage</h2>
      <p className="sub">Tokens as the budgets count them (cache reads at a tenth). Days are UTC days, like the daily budget.</p>
      <div className="row3">
        <div className="scroll">
          <table className="t">
            <caption>By employee</caption>
            <thead><tr><th scope="col">Employee</th><th scope="col">Today</th><th scope="col">7 days</th><th scope="col">Shifts</th></tr></thead>
            <tbody>
              {report.by_employee.length === 0 ? <tr><td colSpan={4}>No shifts yet.</td></tr> : report.by_employee.map(e => (
                <tr key={e.employee}>
                  <th scope="row">{name(e.employee)}</th>
                  <td className="num">{tokens(e.today)}</td>
                  <td className="num">{tokens(e.week)}</td>
                  <td className="num">{e.shifts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="scroll">
          <table className="t">
            <caption>By work item, 7 days</caption>
            <thead><tr><th scope="col">Work item</th><th scope="col">Tokens</th><th scope="col">Shifts</th></tr></thead>
            <tbody>
              {report.by_task.length === 0 ? <tr><td colSpan={3}>No shifts yet.</td></tr> : report.by_task.map(t => (
                <tr key={t.work_item ?? 'none'}>
                  <th scope="row">{t.work_item == null ? 'Routines and triage' : `#${t.work_item} ${t.title ?? ''}`}</th>
                  <td className="num">{tokens(t.tokens)}</td>
                  <td className="num">{t.shifts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="scroll">
          <table className="t">
            <caption>By day, 14 days</caption>
            <thead><tr><th scope="col">Day</th><th scope="col">Tokens</th></tr></thead>
            <tbody>
              {report.by_day.length === 0 ? <tr><td colSpan={2}>No shifts yet.</td></tr> : report.by_day.map(d => (
                <tr key={d.day}>
                  <th scope="row">{day(d.day)}</th>
                  <td>
                    <div className="barcell">
                      <span className="track"><span className="bar" style={{ width: `${(d.tokens / top) * 100}%` }} /></span>
                      <span className="num">{tokens(d.tokens)}</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
