-- База и хранилище DubLab в Supabase. Уже применено к рабочему проекту; здесь для своей копии.
create table public.dub_projects (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null check (id ~ '^[a-z0-9]{4,40}$'),
  name text not null default '' check (length(name) <= 300),
  duration real not null default 0,
  done integer not null default 0,
  total integer not null default 0,
  tried integer not null default 0,
  names jsonb not null default '[]'::jsonb,
  doc text check (length(doc) <= 8000000),
  rev integer not null default 1,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.dub_projects enable row level security;
revoke all on public.dub_projects from anon, authenticated;
grant select, insert, update, delete on public.dub_projects to authenticated;
create policy "own projects: read" on public.dub_projects for select to authenticated using ((select auth.uid()) = user_id);
create policy "own projects: add" on public.dub_projects for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own projects: change" on public.dub_projects for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own projects: remove" on public.dub_projects for delete to authenticated using ((select auth.uid()) = user_id);

insert into storage.buckets (id, name, public, file_size_limit) values ('dub', 'dub', false, 50000000);
create policy "dub: own files read" on storage.objects for select to authenticated using (bucket_id = 'dub' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "dub: own files add" on storage.objects for insert to authenticated with check (bucket_id = 'dub' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "dub: own files change" on storage.objects for update to authenticated using (bucket_id = 'dub' and (storage.foldername(name))[1] = (select auth.uid())::text) with check (bucket_id = 'dub' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "dub: own files remove" on storage.objects for delete to authenticated using (bucket_id = 'dub' and (storage.foldername(name))[1] = (select auth.uid())::text);
