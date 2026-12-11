import { describe, expect, it } from 'vitest';
import { viaPooler } from '../src/db.js';

const P = 'aws-2-us-east-1.pooler.supabase.com';

describe('viaPooler', () => {
  it('rewrites a direct Supabase URL to the session pooler, keeping password and database', () => {
    expect(viaPooler('postgresql://postgres:p%40ss-w0rd@db.abcref.supabase.co:5432/postgres', P))
      .toBe('postgresql://postgres.abcref:p%40ss-w0rd@aws-2-us-east-1.pooler.supabase.com:5432/postgres');
  });
  it('leaves a pooler URL, a non-Supabase URL and pglite alone', () => {
    const pooler = 'postgresql://postgres.abcref:x@aws-2-us-east-1.pooler.supabase.com:5432/postgres';
    expect(viaPooler(pooler, P)).toBe(pooler);
    expect(viaPooler('postgresql://u:x@db.example.com:5432/d', P)).toBe('postgresql://u:x@db.example.com:5432/d');
    expect(viaPooler('pglite:/tmp/x', P)).toBe('pglite:/tmp/x');
  });
  it('does nothing without a pooler host, or with one that is not a Supabase pooler', () => {
    const direct = 'postgresql://postgres:x@db.abcref.supabase.co:5432/postgres';
    expect(viaPooler(direct, undefined)).toBe(direct);
    expect(viaPooler(direct, '')).toBe(direct);
    expect(viaPooler(direct, 'evil.example.com')).toBe(direct);
  });
});
