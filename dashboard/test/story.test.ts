import { describe, it, expect } from 'vitest';
import {
  cadence, decisionText, duration, itemStory, jobLabel, labelPosts, matches, outcomeLabel, parsePitch, releaseRows, reviewOutcome, verdictOf,
  verdictsByItem,
} from '../src/story';
import { NOW } from './fixture';
import { DECISIONS, ITEMS, JOBS, MESSAGES, REVIEWS, SHIFTS } from './fixture-detail';

const record = (id: number) => ({
  item: ITEMS.find(w => w.id === id)!, messages: MESSAGES.filter(m => m.work_item === id), reviews: REVIEWS.filter(r => r.work_item === id),
  decisions: DECISIONS.filter(d => d.work_item === id), jobs: JOBS.filter(j => j.work_item === id),
});
const states = (id: number) => Object.fromEntries(itemStory(record(id))!.steps.map(s => [s.key, s.state]));

describe('a work item’s story', () => {
  it('reads the four parts of a pitch', () => {
    const p = parsePitch('**Problem:** Slow.\n\n**Who it helps:** Counselors.\n\n**Evidence:** Two interviews.\n\n**Rough size:** small');
    expect(p.fields).toEqual([['Problem', 'Slow.'], ['Who it helps', 'Counselors.'], ['Evidence', 'Two interviews.'], ['Rough size', 'small']]);
    expect(parsePitch('A bug report in plain words.').fields).toBeNull();
    expect(parsePitch('Intro first. **Problem:** x').fields).toBeNull();
  });

  it('sorts a change in review into its steps, in time order', () => {
    const s = itemStory(record(12))!;
    expect(states(12)).toEqual({ pitch: 'done', debate: 'done', decision: 'done', plan: 'done', design: 'done', build: 'done', checks: 'now', release: 'todo', lookback: 'todo' });
    expect(s.debate.map(m => m.author)).toEqual(['user-researcher', 'devils-advocate', 'product-manager', 'architect', 'counsel', 'user-researcher']);
    expect(s.verdicts.map(d => d.what)).toEqual(['approve #12']); // the ruling on a finding is not the pitch's verdict
    expect(s.designRounds.map(r => r.verdict)).toEqual(['block', 'pass']);
    expect(s.reviews.map(r => r.check_name)).toEqual(['code-review', 'tests', 'design']);
    expect(s.commits).toEqual(['a1']);
    expect(s.checks.map(c => [c.check, c.state])).toEqual([['design', 'passed'], ['code-review', 'running'], ['security', 'waiting'], ['tests', 'passed']]);
    // "Decision: …" and "Ruling on …" posts are shown with the decision and the finding, not twice.
    expect(s.notes.map(m => m.body.slice(0, 20))).toEqual(['Started on w/12-coun', 'Keep the invite emai', 'Contesting review #3']);
    expect(s.rulings.map(d => d.what)).toEqual(['refuted finding 1 of review #3']);
    expect(s.release).toEqual([]);
    expect(s.lookback).toEqual([]);
  });

  it('follows a bug fix to its release and look-back', () => {
    const s = itemStory(record(8))!;
    expect(states(8)).toEqual({ pitch: 'done', debate: 'skipped', decision: 'done', plan: 'done', design: 'skipped', build: 'done', checks: 'done', release: 'done', lookback: 'done' });
    expect(s.release.map(m => m.body)).toEqual(['Released PR #29 as 9f3c2ab. The live site is up.']);
    expect(s.lookback.map(m => m.author)).toEqual(['engineer-1', 'site-watcher']);
    expect(s.pitch.fields).toBeNull();
  });

  it('keeps a failed release and its revert with the release that followed', () => {
    const s = itemStory(record(9))!;
    expect(s.release.map(m => m.kind)).toEqual(['alert', 'summary']);
    expect(s.notes.map(m => m.author)).toEqual(['engineer-2']);
    expect(states(9).lookback).toBe('now');
    expect(s.commits).toHaveLength(2);
  });

  it('stops a rejected idea at the decision', () => {
    expect(states(7)).toEqual({ pitch: 'done', debate: 'done', decision: 'done', plan: 'stopped', design: 'stopped', build: 'stopped', checks: 'stopped', release: 'stopped', lookback: 'stopped' });
  });

  it('shows an idea still in debate, and a change opened straight into building', () => {
    expect(states(11)).toMatchObject({ pitch: 'done', debate: 'now', decision: 'todo' });
    expect(itemStory(record(11))!.debate).toEqual([]);
    const c = itemStory(record(15))!;
    expect(states(15)).toMatchObject({ debate: 'skipped', decision: 'skipped', plan: 'skipped', build: 'now' });
    expect(c.debate).toEqual([]);
    expect(c.notes).toHaveLength(1);
  });

  it('has no story for an item the notebook lacks', () => {
    expect(itemStory({ item: null, messages: [], reviews: [], decisions: [], jobs: [] })).toBeNull();
  });

  it('counts a block whose findings were all overruled as passed', () => {
    expect(reviewOutcome(REVIEWS.find(r => r.id === 3)!)).toEqual({ label: 'Passed after appeal', tone: 'ok' });
    expect(reviewOutcome(REVIEWS.find(r => r.id === 1)!)).toEqual({ label: 'Changes asked', tone: 'bad' });
  });
});

describe('plain words', () => {
  it('says what a decision decided', () => {
    const d = (what: string) => ({ id: 1, work_item: 12, decided_by: 'ceo', what, why: '', created_at: '' });
    expect(decisionText(d('approve #12'), 'Counselor invites')).toBe('Approved: Counselor invites');
    expect(decisionText(d('park #6'))).toBe('Parked');
    expect(decisionText(d('refuted finding 2 of review #5'))).toBe("Overruled a reviewer's finding (review #5, finding 2)");
    expect(decisionText(d('Build the weekly summary'))).toBe('Build the weekly summary');
    expect(verdictOf(d('reject #7'))).toBe('Rejected');
    expect(verdictOf(d('upheld finding 1 of review #2'))).toBeNull();
  });

  it('names shift outcomes, jobs and routines', () => {
    expect(outcomeLabel({ outcome: 'done', ended_at: 'x' })).toEqual({ label: 'Finished', tone: 'ok' });
    expect(outcomeLabel({ outcome: 'rate_limited', ended_at: 'x' }).label).toBe('Hit the usage limit');
    expect(outcomeLabel({ outcome: null, ended_at: null })).toEqual({ label: 'Working now', tone: 'info' });
    expect(outcomeLabel({ outcome: 'something_new', ended_at: 'x' }).label).toBe('Something new');
    expect(['build', 'check:code-review', 'check:ceo-approval', 'routine:daily-summary', 'routine:student-pass', 'look-back', undefined].map(jobLabel))
      .toEqual(['Building', 'Checking: Code review', 'Checking: CEO approval', 'Daily summary', 'Student pass', 'Looking back', 'Work']);
    expect(['daily 22:00', 'weekly fri 20:00', 'monthly 1 16:00', 'monthly 2 15:00', 'monthly 11 15:00', 'odd'].map(cadence)).toEqual([
      'Every day at 22:00 UTC', 'Fridays at 20:00 UTC', 'The 1st of each month at 16:00 UTC', 'The 2nd of each month at 15:00 UTC',
      'The 11th of each month at 15:00 UTC', 'odd']);
  });

  it('says how long a shift took', () => {
    expect(duration('2026-12-10T12:00:00Z', '2026-12-10T12:45:00Z', NOW)).toBe('45 min');
    expect(duration('2026-12-10T10:00:00Z', '2026-12-10T12:05:00Z', NOW)).toBe('2 h 5 min');
    expect(duration('2026-12-10T12:56:00Z', null, NOW)).toBe('1 h');
  });
});

describe('history', () => {
  it('labels company-wide posts with the routine that wrote them', () => {
    const posts = MESSAGES.filter(m => m.work_item == null);
    expect(labelPosts(posts, SHIFTS).map(p => [p.author, p.label])).toEqual([
      ['chief-of-staff', 'Weekly retro'], ['engine', 'Alert'], ['ceo', 'Weekly plan'], ['chief-of-staff', 'Daily summary'], ['chief-of-staff', 'Daily summary'],
    ]);
    // The engine's weekly digest for the owner has no shift behind it either.
    const digest = { ...posts[0], id: 999, author: 'engine', kind: 'digest' as never, body: 'A quiet week.' };
    expect(labelPosts([digest], SHIFTS)[0].label).toBe('Weekly digest');
  });

  it('lists releases and reverts, newest first', () => {
    const rows = releaseRows(MESSAGES.map(m => ({ ...m, item: { title: `item ${m.work_item}` } })));
    expect(rows.map(r => [r.item, r.what])).toEqual([[8, 'Released'], [9, 'Released'], [9, 'Reverted']]);
    expect(rows[2]).toMatchObject({ tone: 'bad', title: 'item 9', by: 'release-manager' });
  });

  it('finds the verdict that explains each idea', () => {
    const v = verdictsByItem(DECISIONS);
    expect(v.get(7)?.why).toMatch(/^Nobody asked for it/);
    expect(v.get(12)?.what).toBe('approve #12');
    expect(v.has(15)).toBe(false);
  });

  it('filters by every word given', () => {
    expect(matches('rate limit', 'Add a Rate limit to invites')).toBe(true);
    expect(matches('rate badges', 'Add a rate limit')).toBe(false);
    expect(matches('', 'anything')).toBe(true);
  });
});
