import { describe, it, expect } from 'vitest';
import { findSecrets } from '../scripts/check-bundle';

const jwt = (payload: object) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2lnbmF0dXJl`;

describe('findSecrets', () => {
  it('passes the anon key and a publishable key', () => {
    expect(findSecrets(`const k = "${jwt({ iss: 'supabase', role: 'anon' })}"; const p = "sb_publishable_abcdefghijkl";`)).toEqual([]);
  });

  it('catches a service-role key', () => {
    expect(findSecrets(`x="${jwt({ role: 'service_role' })}"`)).toEqual(['a JWT with role service_role']);
  });

  it('catches secret keys, connection strings and tokens', () => {
    expect(findSecrets('sb_secret_abcdefghijkl')).toHaveLength(1);
    expect(findSecrets('postgresql://postgres.ref:pw@aws-0.pooler.supabase.com:5432/postgres')).toHaveLength(1);
    expect(findSecrets('sk-ant-oat01-abcdefghijklmnop')).toHaveLength(1);
    expect(findSecrets('ghs_abcdefghijklmnopqrstuvwxyz')).toHaveLength(1);
    expect(findSecrets('-----BEGIN RSA PRIVATE KEY-----')).toHaveLength(1);
  });
});
