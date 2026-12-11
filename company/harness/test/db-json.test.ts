import { describe, it, expect } from 'vitest';
import { jsonParam } from '../src/db.js';

describe('jsonParam (the live notebook\'s json/jsonb encoder)', () => {
  it('passes JSON text through unchanged, so it is not encoded twice', () => {
    expect(jsonParam('[]')).toBe('[]');
    expect(jsonParam('[{"where":"a"}]')).toBe('[{"where":"a"}]');
  });
  it('encodes a value that is not text yet, once', () => {
    expect(jsonParam([{ where: 'a' }])).toBe('[{"where":"a"}]');
    expect(jsonParam({ opus: { inputTokens: 3 } })).toBe('{"opus":{"inputTokens":3}}');
  });
});
