import { useState, type ReactNode } from 'react';
import type { Message, Review, Shift } from './types';
import type { Actions } from './actions';
import type { Bus, Change } from './data';
import { useRefresh } from './data';
import type { Source } from './details';
import { useLoad } from './details';
import { CHECK_STATE_LABEL } from './derive';
import { tokens, usd } from './format';
import { Markdown } from './markdown';
import { href } from './route';
import {
  KIND_LABEL, RULING_LABEL, SIZE_LABEL, STAGE_LABEL, checkLabel, decisionText, itemStory, jobLabel, links, outcomeLabel, reviewOutcome, short,
  stageTone, verdictOf, verdictTone, duration, type Step, type StepState, type Story,
} from './story';
import { DoNext, NoteBox } from './Controls';
import { Chip, Crumbs, Empty, LoadError, Loading, Panel, Person, Table, Time } from './ui';

interface Common { name(id: string): string; timeZone?: string }

/** A change belongs to item `id` when it is the item's own row or a row on it. */
export const itemChange = (id: number) => (c: Change) =>
  (c.table === 'work_items' && c.row.id === id) || (['messages', 'reviews', 'decisions', 'jobs'].includes(c.table) && c.row.work_item === id);

/** #/item/:id — a work item's whole story, read when the page opens and again only when its own rows change. */
export function ItemPage({ id, source, bus, actions, now, ...c }: Common & { id: number; source: Source; bus?: Bus; actions: Actions; now: Date }) {
  const [bump, setBump] = useState(0);
  const changed = useRefresh(bus, itemChange(id));
  const r = useLoad(`item:${id}`, () => source.item(id), `${changed}:${bump}`);
  const story = r.data && itemStory(r.data);
  return (
    <>
      <Crumbs trail={[['Home', href.overview()], [`Work item #${id}`]]} />
      {r.error && <LoadError error={r.error} stale={!!r.data} />}
      {!r.data ? (!r.error && <Loading what={`work item #${id}`} />)
        : story ? <ItemView story={story} shifts={r.data.shifts ?? []} now={now} actions={actions} onPosted={() => setBump(b => b + 1)} {...c} />
        : <Empty>{`There is no work item #${id} in the notebook. It may have been typed wrong in the address.`}</Empty>}
    </>
  );
}

const STATE_WORD: Record<StepState, string> = { done: 'Done', now: 'Happening now', skipped: 'Skipped', todo: 'Not yet', stopped: 'Stopped' };

/** What an item has cost so far, from its shifts. */
export function itemCost(shifts: Shift[]) {
  return {
    shifts: shifts.length, running: shifts.filter(s => !s.ended_at).length,
    tokens: shifts.reduce((n, s) => n + s.total_tokens, 0), cost: shifts.reduce((n, s) => n + (s.cost_usd ?? 0), 0),
  };
}

export function ItemView({ story: s, shifts = [], now, actions, onPosted, name, timeZone }: Common & {
  story: Story; shifts?: Shift[]; now: Date; actions?: Actions; onPosted?(): void;
}) {
  const w = s.item;
  const state = (k: Step) => s.steps.find(x => x.key === k)!.state;
  const msgs = (list: Message[]) => list.map(m => <Post key={m.id} m={m} name={name} timeZone={timeZone} />);
  const empty = (k: Step, lines: Partial<Record<StepState, string>>) => {
    const st = state(k);
    const text = lines[st] ?? (st === 'stopped' ? `This ${w.kind === 'idea' ? 'idea' : 'item'} stopped at the decision, so it never got here.` : null);
    return text ? <Empty>{text}</Empty> : null;
  };
  const bugOrChange = w.kind === 'bug' ? 'Small bug fixes skip the debate. The product manager approves them directly.'
    : 'This change was opened directly by a builder, so it had no pitch debate.';
  const cost = itemCost(shifts);
  const latest = s.commits[s.commits.length - 1];
  const current = s.reviews.filter(r => r.commit_sha === latest);
  const earlier = s.reviews.filter(r => r.commit_sha !== latest);
  const queued = s.jobs.filter(j => j.state === 'queued').length;
  const ownerNotes = [...s.debate, ...s.notes, ...s.release, ...s.lookback].filter(m => m.author === 'owner').length;
  return (
    <>
      <div className="page-head">
        <h1><span className="num muted">{`#${w.id}`}</span> {w.title}</h1>
        <div className="chips">
          <Chip tone={stageTone(w.stage)}>{STAGE_LABEL[w.stage]}</Chip>
          <Chip tone="off">{KIND_LABEL[w.kind]}</Chip>
          {w.touches_data && <Chip tone="warn">Touches people’s data</Chip>}
        </div>
      </div>

      <ol className="steps" aria-label="Where it is">
        {s.steps.map(st => (
          <li key={st.key} className={st.state}>
            <span className="step-name">{st.label}</span>
            <span className="visually-hidden">{`: ${STATE_WORD[st.state]}`}</span>
          </li>
        ))}
      </ol>

      <div className="detail">
        <aside className="side">
          <Panel id="facts" title="Facts">
            <dl className="kv">
              <dt>Pitched by</dt><dd><Person id={w.author} name={name} /><span className="sub"><Time at={w.created_at} timeZone={timeZone} /></span></dd>
              <dt>Built by</dt><dd>{w.owner ? <Person id={w.owner} name={name} /> : 'Nobody yet'}</dd>
              <dt>Size</dt><dd>{w.size ? SIZE_LABEL[w.size] : 'Not sized yet'}</dd>
              <dt>The code change</dt><dd>{w.pr ? <a href={links.pr(w.pr)} target="_blank" rel="noopener noreferrer">{`PR ${w.pr} on GitHub`}</a> : 'None yet'}</dd>
              {w.branch && <><dt>Branch</dt><dd><a className="mono" href={links.branch(w.branch)} target="_blank" rel="noopener noreferrer">{w.branch}</a></dd></>}
              {w.merged_sha && <><dt>Live as</dt><dd><a className="mono" href={links.commit(w.merged_sha)} target="_blank" rel="noopener noreferrer">{`commit ${short(w.merged_sha)}`}</a></dd></>}
              <dt>Shifts</dt><dd className="num">{cost.running ? `${cost.shifts} (${cost.running} running)` : cost.shifts}</dd>
              <dt>Tokens</dt><dd className="num">{tokens(cost.tokens)}</dd>
              <dt>Cost</dt><dd className="num">{usd(cost.cost)}{cost.cost === 0 && cost.shifts > 0 && <span className="sub">Plan shifts cost nothing extra</span>}</dd>
              <dt>Last change</dt><dd><Time at={w.updated_at} timeZone={timeZone} /></dd>
            </dl>
          </Panel>
          {s.checks.length > 0 && (
            <Panel id="checks-now" title="Checks right now">
              <ul className="gates">
                {s.checks.map(c => (
                  <li key={c.check}>
                    <span>{c.label}<span className="sub">{name(c.by)}</span></span>
                    <Chip tone={c.state === 'passed' ? 'ok' : c.state === 'blocked' ? 'bad' : c.state === 'running' ? 'info' : 'off'}>{CHECK_STATE_LABEL[c.state]}</Chip>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {actions && (
            <Panel id="you" title="Your say" meta={ownerNotes ? <span className="num">{`${ownerNotes} note${ownerNotes === 1 ? '' : 's'} from you`}</span> : undefined}>
              <div className="stack">
                <DoNext item={w.id} queued={queued} actions={actions} />
                <hr />
                <NoteBox item={w.id} actions={actions} onPosted={onPosted} />
              </div>
            </Panel>
          )}
        </aside>

        <div className="story">
          <Chapter step="pitch" state="done" title={w.kind === 'idea' ? 'The pitch' : 'What it is about'}
            when={<>by <Person id={w.author} name={name} />, <Time at={w.created_at} timeZone={timeZone} /></>}>
            {s.pitch.fields ? (
              <dl className="pitch">
                {s.pitch.fields.map(([k, v]) => (
                  <div key={k}><dt>{k}</dt><dd>{k === 'Rough size' && v in SIZE_LABEL ? SIZE_LABEL[v as keyof typeof SIZE_LABEL] : <Markdown text={v} top={4} />}</dd></div>
                ))}
              </dl>
            ) : w.body.trim() ? <Markdown text={w.body} top={4} /> : <Empty>No details were written.</Empty>}
          </Chapter>

          <Chapter step="debate" state={state('debate')} title="The debate">
            {s.debate.length ? msgs(s.debate) : empty('debate', {
              skipped: bugOrChange, now: 'The panel has been asked for their views, and the devil’s advocate argues against it. Posts appear here.',
            })}
          </Chapter>

          <Chapter step="decision" state={state('decision')} title="The decision">
            {s.verdicts.length ? s.verdicts.map(d => (
              <div className="verdict" key={d.id}>
                <p className="verdict-line">
                  <Chip tone={verdictTone(verdictOf(d))}>{verdictOf(d) ?? decisionText(d)}</Chip>{' '}
                  by <Person id={d.decided_by} name={name} />, <Time at={d.created_at} timeZone={timeZone} />
                </p>
                <Markdown text={d.why} top={4} />
              </div>
            )) : empty('decision', {
              todo: 'Once the debate ends (two rounds at most), the CEO approves, rejects or parks it and writes why.',
              now: 'The debate is over. The CEO decides next.', skipped: w.kind === 'change' ? bugOrChange : 'No decision was recorded for this item.',
            })}
          </Chapter>

          <Chapter step="plan" state={state('plan')} title="The plan">
            {w.plan && <Markdown text={w.plan} top={4} />}
            {w.tech_plan && <><h4>How it will be built</h4><Markdown text={w.tech_plan} top={5} /></>}
            {!w.plan && !w.tech_plan && empty('plan', {
              todo: 'After approval, the product manager writes what “done” means, what is out of scope, and who it affects.',
              now: 'The product manager is writing the plan.', skipped: 'No plan was written for this item.',
            })}
          </Chapter>

          <Chapter step="design" state={state('design')} title="Design">
            {w.design && <Markdown text={w.design} top={4} />}
            {s.designRounds.map((r, i) => <ReviewCard key={r.id} r={r} round={i + 1} name={name} timeZone={timeZone} />)}
            {!w.design && !s.designRounds.length && empty('design', {
              todo: w.needs_design ? 'Changes people will see are designed first: a draft, a critique, then a revision.' : 'Only changes people will see are designed. This one may skip it.',
              now: 'The product designer is drafting. The design critic reviews each round.',
              skipped: 'Nothing people see changes, so this skipped design.',
            })}
          </Chapter>

          <Chapter step="build" state={state('build')} title="Building it">
            {s.commits.length > 0 && (
              <p className="sub">Versions checked: {s.commits.map((c, i) => (
                <span key={c}>{i ? ', ' : ''}<a className="mono" href={links.commit(c)} target="_blank" rel="noopener noreferrer">{short(c)}</a></span>
              ))}</p>
            )}
            {msgs(s.notes)}
            {!w.pr && !w.branch && !s.notes.length && empty('build', {
              todo: 'An engineer builds it on its own branch, in small tested steps, once the plan and any design are ready.',
              now: 'An engineer is building it. The pull request appears here when it opens.',
            })}
          </Chapter>

          <Chapter step="checks" state={state('checks')} title="Checks">
            {current.map(r => <ReviewCard key={r.id} r={r} name={name} timeZone={timeZone} />)}
            {earlier.length > 0 && (
              <details className="earlier">
                <summary>{`Earlier versions: ${earlier.length} review${earlier.length === 1 ? '' : 's'}`}</summary>
                {earlier.map(r => <ReviewCard key={r.id} r={r} name={name} timeZone={timeZone} />)}
              </details>
            )}
            {s.rulings.length > 0 && (
              <div className="rulings">
                <h4>Rulings on findings</h4>
                <ul className="feed">
                  {s.rulings.map(d => (
                    <li key={d.id}><span>{decisionText(d)}</span><span className="feed-by"><Person id={d.decided_by} name={name} /></span><span className="sub">{d.why}</span></li>
                  ))}
                </ul>
              </div>
            )}
            {!s.reviews.length && empty('checks', {
              todo: 'Before going live it passes every check that fits it: code review, tests, security, design and more.',
              now: 'The checks it owes have been asked for. Each review appears here with what it found.',
              skipped: 'No reviews were recorded.',
            })}
          </Chapter>

          <Chapter step="release" state={state('release')} title={w.stage === 'broken' ? 'Release (it failed)' : 'Going live'}>
            {s.release.length ? msgs(s.release) : empty('release', {
              todo: 'When every check passes, the engine puts it live and confirms the site still works. If it breaks, it is undone at once.',
              now: 'It is being put live.',
            })}
          </Chapter>

          <Chapter step="lookback" state={state('lookback')} title="Looking back">
            {s.lookback.length ? msgs(s.lookback) : empty('lookback', {
              todo: 'After release, the builder writes three lines: what went well, what didn’t, and what to change.',
              now: 'It is live. The builder’s three-line look-back appears here once written.',
            })}
          </Chapter>

          {shifts.length > 0 && (
            <Panel id="item-shifts" title="Shifts on this item" meta={<span className="num">{`${cost.shifts} · ${tokens(cost.tokens)} · ${usd(cost.cost)}`}</span>}>
              <Table className="stackable compact"
                cols={[{ label: 'Who' }, { label: 'Job' }, { label: 'Started' }, { label: 'Took', num: true }, { label: 'Tokens', num: true }, { label: 'Cost', num: true }, { label: 'Outcome' }]}
                rows={[...shifts].sort((a, b) => b.id - a.id).map(x => {
                  const o = outcomeLabel(x);
                  return {
                    key: x.id,
                    cells: [<Person id={x.employee} name={name} />, jobLabel(x.work?.kind), <Time at={x.started_at} timeZone={timeZone} />,
                      <span className="num">{duration(x.started_at, x.ended_at, now)}</span>, <span className="num">{tokens(x.total_tokens)}</span>,
                      <span className="num">{usd(x.cost_usd ?? 0)}</span>, <Chip tone={o.tone}>{o.label}</Chip>],
                  };
                })} />
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

function Chapter({ step, state, title, when, children }: { step: Step; state: StepState; title: string; when?: ReactNode; children: ReactNode }) {
  return (
    <section className={`chapter ${state}`} aria-labelledby={`ch-${step}`}>
      <div className="chapter-head">
        <h2 id={`ch-${step}`}>{title}</h2>
        <span className={`step-state ${state}`}>{STATE_WORD[state]}</span>
      </div>
      {when && <p className="sub">{when}</p>}
      {children}
    </section>
  );
}

const KIND_CHIP: Partial<Record<Message['kind'], [string, 'off' | 'bad' | 'info']>> = {
  argument: ['Argument', 'off'], alert: ['Alert', 'bad'], summary: ['Summary', 'info'],
};

export function Post({ m, name, timeZone }: Common & { m: Message }) {
  const chip = KIND_CHIP[m.kind];
  const owner = m.author === 'owner';
  return (
    <article className={owner ? 'post owner' : 'post'}>
      <header>
        {owner ? <strong>You</strong> : <Person id={m.author} name={name} />}
        {owner && <Chip tone="info">Owner’s note</Chip>}
        {m.author === 'devils-advocate' && <span className="sub">argues against every pitch, by design</span>}
        {chip && <Chip tone={chip[1]}>{chip[0]}</Chip>}
        <span className="sub"><Time at={m.created_at} timeZone={timeZone} /></span>
      </header>
      <Markdown text={m.body} top={4} />
    </article>
  );
}

export function ReviewCard({ r, round, name, timeZone }: Common & { r: Review; round?: number }) {
  const o = reviewOutcome(r);
  return (
    <article className="review">
      <header>
        <strong>{round ? `Round ${round}: ${checkLabel(r.check_name)}` : checkLabel(r.check_name)}</strong>
        <Chip tone={o.tone}>{o.label}</Chip>
        <span className="sub">
          <Person id={r.reviewer} name={name} />, <Time at={r.created_at} timeZone={timeZone} />
          {r.commit_sha !== 'design' && <>{', version '}<a className="mono" href={links.commit(r.commit_sha)} target="_blank" rel="noopener noreferrer">{short(r.commit_sha)}</a></>}
        </span>
      </header>
      {r.findings.length > 0 && (
        <ol className="findings">
          {r.findings.map((f, i) => (
            <li key={i}>
              <dl>
                <dt>Where</dt><dd className="mono">{f.where}</dd>
                <dt>Why it’s wrong</dt><dd>{f.why}</dd>
                <dt>What would fix it</dt><dd>{f.fix}</dd>
              </dl>
              {f.ruling && (
                <p className="ruling">
                  <Chip tone={f.ruling === 'refuted' ? 'ok' : f.ruling === 'narrowed' ? 'warn' : 'bad'}>{RULING_LABEL[f.ruling]}</Chip>
                  {f.ruling_note ? ` ${f.ruling_note}` : ''}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}
