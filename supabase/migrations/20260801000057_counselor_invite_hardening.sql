-- Counselor invites: stop leaking a student's email pre-auth, and cap the
-- bootstrap path so it cannot be used to mass-produce phishing links.
--
-- Context (SECURITY.md §8, "Counselor invites are gated on a self-declared
-- field"): `create_counselor_invite` admits a caller who either holds an
-- `advisor` membership somewhere OR has `profiles.role_hint = 'counselor'` —
-- and `role_hint` is user-settable, because it has to be: a counselor with no
-- students yet owns no workspace and has no membership to prove anything with.
-- So the 000050 role gate does not actually constrain who can mint one.
--
-- The real fix is counselor *verification*, which is a product decision and not
-- this migration. What IS fixable now is the blast radius of that bootstrap.

-- ---------------------------------------------------------------------------
-- 1. The pre-auth preview stops handing out the student's email address.
--
-- `get_counselor_invite_info` is `grant execute … to anon` — it has to be, the
-- `/counselor-invite/:token` page renders before signup. But it returned
-- `student_email`, so anyone holding the token learned a (usually minor's)
-- email address without ever authenticating. `CounselorJoinPage` never reads
-- the field — it renders `counselor_name` only — so nothing is losing a
-- capability here.
--
-- The counselor's own view is unaffected: `AddStudentDialog` lists invites by
-- selecting `counselor_invites` directly, gated by
-- `counselor_invites_all_self` (`counselor_id = auth.uid()`), not through this
-- RPC.
create or replace function public.get_counselor_invite_info(invite_token text)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
declare
  inv record;
begin
  select ci.*, p.name as counselor_name
  into inv
  from counselor_invites ci
  join profiles p on p.id = ci.counselor_id
  where ci.token = invite_token;

  if inv is null then
    return jsonb_build_object('valid', false, 'reason', 'not_found');
  end if;
  if inv.status = 'revoked' then
    return jsonb_build_object('valid', false, 'reason', 'revoked');
  end if;
  if inv.expires_at < now() then
    return jsonb_build_object('valid', false, 'reason', 'expired');
  end if;
  if inv.use_count >= inv.max_uses then
    return jsonb_build_object('valid', false, 'reason', 'used');
  end if;

  -- student_email is deliberately NOT returned: this function answers `anon`.
  return jsonb_build_object(
    'valid', true,
    'counselor_name', inv.counselor_name
  );
end;
$$;

-- Recreating a function resets its ACL to PostgreSQL's built-in EXECUTE TO
-- PUBLIC, which `anon` inherits — the CRIT-1 trap. Re-state the grants
-- explicitly every time (smoke-grants asserts this from the outside).
revoke execute on function public.get_counselor_invite_info(text) from public;
grant execute on function public.get_counselor_invite_info(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The unverified bootstrap gets a ceiling.
--
-- Nothing limited how many invites one account could mint. Each renders a
-- pre-auth page on Quad's own domain saying "<name> invited you to Quad as your
-- counselor" — with `<name>` taken from a self-set `profiles.name` — so an
-- unlimited supply of them is bulk phishing infrastructure wearing Quad's
-- branding and TLS.
--
-- The ceiling applies ONLY to a caller who is not yet an advisor anywhere, i.e.
-- exactly the self-asserted `role_hint` path. The moment one student accepts,
-- `_billing_seat_student` writes the advisor membership and the cap lifts
-- entirely — so a real counselor seeding a caseload at the start of a school
-- year is never blocked by it, and someone who has sent 25 links with zero
-- acceptances is not having a normal school year.
--
-- Counts only invites that are still usable, so revoking or letting them expire
-- frees the allowance back up.
create or replace function public.create_counselor_invite(student_email text default null, label text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  inv record;
  is_advisor boolean;
  outstanding int;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  -- SECURITY DEFINER, so these subqueries run as the definer and are not
  -- filtered by the caller's row visibility. That is the point: a viewer
  -- cannot see the advisor rows that would otherwise decide this for them.
  select exists (
    select 1 from workspace_members wm
     where wm.user_id = auth.uid() and wm.role = 'advisor'
  ) into is_advisor;

  if not is_advisor and not exists (
    select 1 from profiles p
     where p.id = auth.uid() and p.role_hint = 'counselor'
  ) then
    raise exception 'not_a_counselor';
  end if;

  if not is_advisor then
    select count(*) into outstanding
      from counselor_invites ci
     where ci.counselor_id = auth.uid()
       and ci.status = 'pending'
       and ci.expires_at > now()
       and ci.use_count < ci.max_uses;
    if outstanding >= 25 then
      raise exception 'too_many_pending_invites'
        using errcode = '42501';
    end if;
  end if;

  insert into counselor_invites (counselor_id, student_email, label)
  values (auth.uid(), nullif(trim(student_email), ''), nullif(trim(label), ''))
  returning * into inv;
  return jsonb_build_object('id', inv.id, 'token', inv.token, 'expires_at', inv.expires_at);
end;
$$;

revoke execute on function public.create_counselor_invite(text, text) from public, anon;
grant execute on function public.create_counselor_invite(text, text) to authenticated, service_role;
