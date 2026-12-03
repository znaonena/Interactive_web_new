begin;

create table if not exists public.guestbook_entries (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  message text not null,
  created_at timestamptz not null default now(),
  constraint guestbook_name_valid
    check (char_length(name) between 1 and 30 and name ~ '[^[:space:]]'),
  constraint guestbook_message_valid
    check (char_length(message) between 1 and 300 and message ~ '[^[:space:]]')
);

create index if not exists guestbook_entries_recent_idx
  on public.guestbook_entries (created_at desc, id desc);

alter table public.guestbook_entries enable row level security;

revoke all on table public.guestbook_entries from public, anon, authenticated;
grant select on table public.guestbook_entries to anon;
grant insert (id, name, message) on table public.guestbook_entries to anon;

drop policy if exists guestbook_read on public.guestbook_entries;
create policy guestbook_read on public.guestbook_entries
  for select to anon using (true);

drop policy if exists guestbook_write on public.guestbook_entries;
create policy guestbook_write on public.guestbook_entries
  for insert to anon with check (true);

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'guestbook_entries'
  ) then
    alter publication supabase_realtime add table public.guestbook_entries;
  end if;
end;
$$;

commit;
