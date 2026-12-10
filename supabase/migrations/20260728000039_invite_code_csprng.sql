-- Join codes: generate from a CSPRNG, and stop handing the generator out.
--
-- Two problems, both found by the 2026-07-28 sweep (and the second caught by the
-- new scripts/smoke-grants.mjs on its very first run):
--
-- 1. `random()` is xoshiro256**, seeded per backend. It is not cryptographic and
--    its state is recoverable from a modest sample of outputs. A join code is a
--    credential — redeeming one lands a non-owner membership on a minor's
--    workspace at the invite's role — so it should come from `gen_random_bytes`.
--
-- 2. 000026 did `grant execute on function public.gen_invite_code() to
--    authenticated`, which is superfluous (the function is SECURITY DEFINER and
--    is only ever called from `create_invite_code`) and turns it into a free
--    PRNG oracle: any signed-in user can pull unlimited draws from the same
--    pooled backend that mints real codes.
--
-- The alphabet, the length, the uniqueness loop and the 15-minute expiry are all
-- unchanged — only the entropy source and the grant move.

create or replace function public.gen_invite_code()
returns text
language plpgsql
security definer
set search_path = public
as $fn$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- 32 chars, no look-alikes
  candidate text;
  attempts int := 0;
begin
  loop
    candidate := '';
    -- 32 symbols = exactly 5 bits each, so a byte masked to its low 5 bits maps
    -- onto the alphabet with no modulo bias and no rejection needed.
    for i in 1..6 loop
      candidate := candidate
        || substr(alphabet, 1 + (get_byte(gen_random_bytes(1), 0) & 31), 1);
    end loop;
    exit when not exists (select 1 from invites where code = candidate);
    attempts := attempts + 1;
    if attempts > 20 then
      raise exception 'code_generation_failed';
    end if;
  end loop;
  return candidate;
end;
$fn$;

-- Internal only: create_invite_code() calls it as the definer, so no client role
-- needs EXECUTE.
revoke execute on function public.gen_invite_code() from public, anon, authenticated;
