-- Give festival rows a real end date and a real modification time.
--
-- `date_end` was never a column, yet the detail page used to pass `fest.date_end`
-- into the MusicEvent schema, so `endDate` was silently undefined on every
-- festival. `updated_at` is what a sitemap should use for <lastmod>: the previous
-- shim passed `date_start`, which is when the festival happens, not when the page
-- changed — an unreliable lastmod is discounted for the whole file.
--
-- Both statements are metadata-only on PostgreSQL 11+: no table rewrite, and the
-- table holds a few hundred rows. The trigger is the point of the lock_timeout —
-- creating it takes a brief ACCESS EXCLUSIVE lock.
begin;

set local lock_timeout = '5s';

alter table if exists public.festivals
  add column if not exists date_end date;

alter table if exists public.festivals
  add column if not exists updated_at timestamptz not null default now();

comment on column public.festivals.date_end is
  'Last day of the festival, from Ticketmaster dates.end.localDate. Null for single-day events.';

comment on column public.festivals.updated_at is
  'Set by trigger on every update. The sitemap uses it as <lastmod>.';

-- Keep updated_at honest whoever writes the row: the refresh script, the sync
-- route, or a manual fix in the SQL editor.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists festivals_touch_updated_at on public.festivals;
create trigger festivals_touch_updated_at
  before update on public.festivals
  for each row
  execute function public.touch_updated_at();

-- The regional page filters and sorts on date_start on every request.
create index if not exists festivals_date_start_idx
  on public.festivals (date_start);

commit;
