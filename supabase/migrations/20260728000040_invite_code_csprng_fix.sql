-- Follow-up to 000039: schema-qualify the CSPRNG call.
--
-- 000039 switched gen_invite_code() to `gen_random_bytes`, but the function pins
-- `search_path = public` (the standing hijack guard) and pgcrypto is installed
-- in the `extensions` schema on this project — so the call did not resolve and
-- `create_invite_code` started failing. Caught immediately by smoke-joincode.
--
-- The token columns elsewhere get away with a bare `gen_random_bytes(16)`
-- because they are column DEFAULTs, evaluated under the session search_path
-- rather than the function's pinned one. Inside a search_path-pinned function
-- the call must be qualified.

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
        || substr(alphabet, 1 + (get_byte(extensions.gen_random_bytes(1), 0) & 31), 1);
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

revoke execute on function public.gen_invite_code() from public, anon, authenticated;
