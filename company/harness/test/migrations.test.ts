import { describe, it, expect } from 'vitest';
import { vetMigration, vetMigrations } from '../src/migrations.js';

describe('vetMigration', () => {
  it.each([
    'drop/**/table essays;',
    'alter table essays drop body;',
    'delete from "auth".users;',
    "do $$ begin execute 'dr'||'op table essays'; end $$;",
    'delete from essays;',
    'drop policy p on essays;',
    'alter table essays disable row level security;',
    'DROP TABLE x;',
    'drop table if exists x;',
    'create function f() returns void language plpgsql as $$ begin drop table essays; end $$;',
    // past the cases the review listed
    'create table notes (id int); drop table essays;',
    'create table notes (id int) /* ; */; -- harmless\nalter table essays rename to old_essays;',
    'create function f() returns void language plpgsql as $x$ begin perform 1; $y$ inner $y$; delete from essays; end $x$;',
    "create function f() returns void language sql as 'delete from essays';",
    'create function f() returns trigger language plpgsql as $$ begin insert into "AUTH"."USERS" (id) values (new.id); return new; end $$;',
    'create function f() returns void language plpgsql set search_path = auth as $$ begin update users set email = null; end $$;',
    "create function f() returns int language c as 'libc', 'system';",
    'create function f() returns void language plpgsql as $$ begin grant service_role to anon; end $$;',
    'alter table essays add column x int, drop column body;',
    'alter table essays alter column body type int;',
    'alter table essays add column n int not null;',
    'alter table essays add constraint c check (true);',
    'alter table essays owner to anon;',
    'truncate essays;',
    'update essays set body = null;',
    'insert into essays default values;',
    'create trigger t after insert on auth.users for each row execute function f();',
    'create policy p on storage.objects for select using (true);',
    'create index on auth.users (email);',
    "create view v as select query_to_xml('select 1', true, true, '');",
    'grant service_role to anon;',
    'grant select on essays to anon;',
    'grant select on all tables in schema public to anon;',
    "create table x (a text default $é$'$é$); drop table essays;",
    'create table "x" (a int); create table U&"\\0061uth".t (a int);',
    'create table notes (id int',
    "create table notes (a text default 'x);",
  ])('refuses %s', sql => {
    expect(vetMigration(sql)).not.toBeNull();
  });

  it.each([
    'create table notes (id bigint primary key, body text);',
    'alter table essays add column draft text;',
    'alter table essays add column n int not null default 0;',
    'create index on essays (user_id);',
    'create unique index notes_body on notes (body);',
    'create table notes (id bigint primary key, user_id uuid not null references auth.users (id) on delete cascade, deleted_at timestamptz);',
    "comment on table essays is 'Do not drop this table';",
    'create type mood as enum (\'happy\', \'sad\');',
    'create sequence note_seq;',
    'create view recent_notes as select * from notes where created_at > now() - interval \'1 day\';',
    "create or replace function touch() returns trigger language plpgsql as $$ begin new.updated_at = now(); raise notice 'cannot delete'; return new; end $$;",
    'create trigger touch_notes before insert or update or delete on notes for each row execute function touch();',
    'create table notes (id int); grant select, insert, delete on notes to authenticated;',
    'create function owns(n int) returns boolean language sql security definer set search_path = public as $$ select auth.uid() is not null $$;',
    '-- just a comment\n',
  ])('allows %s', sql => {
    expect(vetMigration(sql)).toBeNull();
  });

  it('allows row level security with a policy on the same table, in any migration of the change', () => {
    expect(vetMigrations([
      { name: 'a.sql', sql: 'alter table notes enable row level security;' },
      { name: 'b.sql', sql: 'create policy p on notes for select using (auth.uid() = user_id);' },
    ])).toBeNull();
    expect(vetMigration('create policy p on notes for select using (auth.uid() = user_id); alter table notes enable row level security;')).toBeNull();
  });

  it('refuses row level security with no policy for that table', () => {
    expect(vetMigrations([
      { name: 'a.sql', sql: 'alter table notes enable row level security;' },
      { name: 'b.sql', sql: 'create policy p on other for select using (true);' },
    ])).toMatch(/notes/);
  });

  it('names the file and the statement it refuses', () => {
    expect(vetMigrations([{ name: 'supabase/migrations/2027_x.sql', sql: 'create table ok (id int);\nDROP TABLE essays;' }]))
      .toMatch(/^supabase\/migrations\/2027_x\.sql: "drop table essays"/);
  });
});
