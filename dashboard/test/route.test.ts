import { describe, it, expect } from 'vitest';
import { href, parseRoute, routeTitle } from '../src/route';

describe('routes', () => {
  it('reads every page from the address', () => {
    expect(parseRoute('')).toEqual({ page: 'overview' });
    expect(parseRoute('#/')).toEqual({ page: 'overview' });
    expect(parseRoute('#/item/12')).toEqual({ page: 'item', id: 12 });
    expect(parseRoute('#/item/12/')).toEqual({ page: 'item', id: 12 });
    expect(parseRoute('#/employee/engineer-1')).toEqual({ page: 'employee', id: 'engineer-1' });
    expect(parseRoute('#/history')).toEqual({ page: 'history', tab: 'summaries' });
    expect(parseRoute('#/history/shifts')).toEqual({ page: 'history', tab: 'shifts' });
    expect(parseRoute('#/company')).toEqual({ page: 'company' });
  });

  it('never guesses at an address it does not know', () => {
    for (const h of ['#/item/abc', '#/item/', '#/item/1.5', '#/employee/', '#/employee/<script>', '#/employee/Engineer',
      '#/history/everything', '#/company/x', '#/item/12/more', '#/somewhere', '#/item/9999999999'])
      expect(parseRoute(h).page, h).toBe('missing');
  });

  it('builds the links the pages use, and round-trips them', () => {
    expect(href.item(12)).toBe('#/item/12');
    expect(href.employee('qa-tester')).toBe('#/employee/qa-tester');
    expect(href.history()).toBe('#/history');
    expect(href.history('summaries')).toBe('#/history');
    expect(href.history('ideas')).toBe('#/history/ideas');
    for (const h of [href.item(7), href.employee('ceo'), href.history('releases'), href.company(), href.overview()])
      expect(parseRoute(h).page, h).not.toBe('missing');
  });

  it('titles the browser tab after the page', () => {
    const name = (id: string) => (id === 'engineer-1' ? 'Engineer 1' : id);
    expect(routeTitle({ page: 'item', id: 12 }, name)).toBe('Work item #12 · Quad Co. control room');
    expect(routeTitle({ page: 'employee', id: 'engineer-1' }, name)).toBe('Engineer 1 · Quad Co. control room');
    expect(routeTitle({ page: 'overview' }, name)).toBe('Quad Co. control room');
  });
});
