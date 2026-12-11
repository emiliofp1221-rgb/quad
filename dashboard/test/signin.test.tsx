import { describe, it, expect } from 'vitest';
import { NotOwner, SignIn, Waiting } from '../src/SignIn';
import { html } from './html';

describe('sign-in screens', () => {
  it('ask for the email', () => {
    const h = html(<SignIn send={async () => {}} />);
    expect(h).toContain('Quad Co. control room');
    expect(h).toContain('type="email"');
    expect(h).toContain('Email me a sign-in link');
  });

  it('turn away an account that is not the owner', () => {
    const h = html(<NotOwner email="someone@example.com" onSignOut={() => {}} />);
    expect(h).toContain('someone@example.com cannot see the company.');
    expect(h).toContain('Sign out');
  });

  it('say what they are waiting for', () => {
    expect(html(<Waiting text="Checking your account…" />)).toContain('Checking your account…');
  });
});
