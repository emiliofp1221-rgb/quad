-- Fix a NULL-comparison hole in add_student_to_plan (migration 000018).
--
-- `member_role(ws)` returns NULL for a non-member, and `NULL <> 'advisor'` is
-- NULL (not TRUE), so `if member_role(ws) <> 'advisor'` FAILED to fire for a
-- stranger — letting any authenticated user seat themselves as advisor on any
-- workspace. `is distinct from` treats NULL as a real, non-matching value.
create or replace function public.add_student_to_plan(ws_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  if member_role(ws_id) is distinct from 'advisor' then
    raise exception 'not_advisor';
  end if;
  perform _billing_seat_student(auth.uid(), ws_id);
end;
$$;
