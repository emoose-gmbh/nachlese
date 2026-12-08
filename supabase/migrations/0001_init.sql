-- Nachlese – Grundgerüst der Datenbank.
-- Feeds und Artikel gibt es nur einmal für alle; Abos, Gelesen/Stern und Einstellungen gehören je einem Nutzer.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- ---------- Tabellen ----------

create table public.feeds (
  id            uuid primary key default gen_random_uuid(),
  url           text not null unique,
  title         text not null default '',
  site_url      text not null default '',
  etag          text,
  last_modified text,
  last_fetched  timestamptz,
  next_fetch    timestamptz not null default now(),
  error         text,
  error_count   int not null default 0,
  created_at    timestamptz not null default now()
);

create table public.items (
  id         bigint generated always as identity primary key,
  feed_id    uuid not null references public.feeds on delete cascade,
  guid       text not null,
  title      text not null default '',
  link       text not null default '',
  author     text not null default '',
  content    text not null default '',
  published  timestamptz not null default now(),
  added_at   timestamptz not null default now(),
  unique (feed_id, guid)
);
create index items_feed_published on public.items (feed_id, published desc);
create index items_added on public.items (added_at);

create table public.subscriptions (
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  feed_id    uuid not null references public.feeds on delete cascade,
  title      text,                         -- eigener Titel (null = Titel des Feeds)
  folder     text not null default '',
  display    text not null default '' check (display in ('', 'preview', 'full')),
  created_at timestamptz not null default now(),
  primary key (user_id, feed_id)
);
create index subscriptions_feed on public.subscriptions (feed_id);

create table public.item_states (
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  item_id    bigint not null references public.items on delete cascade,
  read       boolean not null default false,
  starred    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, item_id)
);
create index item_states_user_updated on public.item_states (user_id, updated_at);
create index item_states_starred on public.item_states (item_id) where starred;

create table public.settings (
  user_id    uuid primary key default auth.uid() references auth.users on delete cascade,
  data       jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

-- ---------- Zugriffsregeln (Row Level Security) ----------

alter table public.feeds         enable row level security;
alter table public.items         enable row level security;
alter table public.subscriptions enable row level security;
alter table public.item_states   enable row level security;
alter table public.settings      enable row level security;

-- Feeds und Artikel: nur lesen, und nur die eigenen Abos. Schreiben tut nur der Server.
create policy feeds_read on public.feeds for select to authenticated
  using (exists (select 1 from public.subscriptions s where s.feed_id = feeds.id and s.user_id = auth.uid()));
create policy items_read on public.items for select to authenticated
  using (exists (select 1 from public.subscriptions s where s.feed_id = items.feed_id and s.user_id = auth.uid()));

create policy subs_own on public.subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy states_own on public.item_states for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy settings_own on public.settings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.feeds, public.items from anon, authenticated;
grant select on public.feeds, public.items to authenticated;
revoke all on public.subscriptions, public.item_states, public.settings from anon;
grant select, insert, update, delete on public.subscriptions, public.item_states, public.settings to authenticated;

-- Höchstens 500 Abos pro Nutzer.
create function public.limit_subscriptions() returns trigger language plpgsql as $$
begin
  if (select count(*) from public.subscriptions where user_id = new.user_id) >= 500 then
    raise exception 'Du hast schon 500 Abos – mehr geht leider nicht.' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger subscriptions_limit before insert on public.subscriptions
  for each row execute function public.limit_subscriptions();

-- ---------- Abgleich für die App ----------

-- Liefert alles, was sich seit p_since geändert hat (oder beim ersten Mal: den Startbestand).
create function public.sync(p_since timestamptz default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  result jsonb;
begin
  if uid is null then raise exception 'nicht angemeldet'; end if;

  with subs as (
    select s.*, f.url, f.title as feed_title, f.site_url, f.error, f.last_fetched
    from subscriptions s join feeds f on f.id = s.feed_id
    where s.user_id = uid
  ),
  -- Neue Abos und erster Abgleich: die letzten 100 Artikel je Feed aus 30 Tagen.
  initial as (
    select i.* from subs s
    cross join lateral (
      select * from items i where i.feed_id = s.feed_id and i.published > now() - interval '30 days'
      order by i.published desc limit 100
    ) i
    where p_since is null or s.created_at > p_since
  ),
  fresh as (
    select i.* from items i join subs s on s.feed_id = i.feed_id
    where p_since is not null and i.added_at > p_since
  ),
  starred as (
    select i.* from item_states st join items i on i.id = st.item_id join subs s on s.feed_id = i.feed_id
    where st.user_id = uid and st.starred and (p_since is null or st.updated_at > p_since)
  ),
  all_items as (
    select distinct on (id) * from (select * from initial union all select * from fresh union all select * from starred) x
    order by id
  ),
  limited as (
    select * from all_items order by published desc limit 4000
  )
  select jsonb_build_object(
    'now', now(),
    'feeds', coalesce((select jsonb_agg(jsonb_build_object(
        'id', feed_id, 'url', url, 'title', coalesce(title, nullif(feed_title, ''), url),
        'titleCustom', title is not null, 'siteUrl', site_url, 'folder', folder, 'display', display,
        'error', error, 'lastFetched', last_fetched, 'addedAt', created_at) order by created_at) from subs), '[]'),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', l.id, 'feedId', l.feed_id, 'title', l.title, 'link', l.link, 'author', l.author, 'content', l.content,
        'date', (extract(epoch from l.published) * 1000)::bigint, 'added', (extract(epoch from l.added_at) * 1000)::bigint,
        'read', coalesce(st.read, false), 'starred', coalesce(st.starred, false)))
      from limited l left join item_states st on st.item_id = l.id and st.user_id = uid), '[]'),
    'states', case when p_since is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object(
        'id', st.item_id, 'read', st.read, 'starred', st.starred))
      from item_states st where st.user_id = uid and st.updated_at > p_since), '[]') end,
    'settings', coalesce((select data from settings where user_id = uid), '{}')
  ) into result;
  return result;
end $$;

-- Gelesen/Stern für viele Artikel auf einmal setzen. p: [{"id": 1, "read": true}, {"id": 2, "starred": false}, ...]
-- Fehlt ein Feld, bleibt der bisherige Wert.
create function public.set_states(p jsonb)
returns void language plpgsql security invoker set search_path = public as $$
begin
  if jsonb_array_length(p) > 5000 then raise exception 'zu viele Änderungen auf einmal'; end if;
  create temp table if not exists _st (id bigint primary key, read boolean, starred boolean) on commit drop;
  truncate _st;
  insert into _st select distinct on (x.id) x.id, x.read, x.starred
    from jsonb_to_recordset(p) as x(id bigint, read boolean, starred boolean)
    join items i on i.id = x.id
    join subscriptions s on s.feed_id = i.feed_id and s.user_id = auth.uid();
  insert into item_states (user_id, item_id) select auth.uid(), id from _st on conflict do nothing;
  update item_states st set read = coalesce(x.read, st.read), starred = coalesce(x.starred, st.starred), updated_at = now()
    from _st x where st.user_id = auth.uid() and st.item_id = x.id;
end $$;

-- Einstellungen zusammenführen (nur die übergebenen Schlüssel ändern sich).
create function public.save_settings(p jsonb)
returns jsonb language sql security invoker set search_path = public as $$
  insert into settings (user_id, data, updated_at) values (auth.uid(), p, now())
  on conflict (user_id) do update set data = settings.data || excluded.data, updated_at = now()
  returning data;
$$;

revoke execute on function public.sync, public.set_states, public.save_settings from public, anon;
grant execute on function public.sync, public.set_states, public.save_settings to authenticated;

-- ---------- Aufräumen ----------

-- Feeds ohne Abonnenten nach 7 Tagen löschen; je Feed höchstens 300 Artikel behalten (markierte immer).
create function public.cleanup() returns void language sql security definer set search_path = public as $$
  delete from feeds f where f.created_at < now() - interval '7 days'
    and not exists (select 1 from subscriptions s where s.feed_id = f.id);
  delete from items i using (
    select id from (select id, row_number() over (partition by feed_id order by published desc) rn from items) r where rn > 300
  ) old
  where i.id = old.id and not exists (select 1 from item_states st where st.item_id = i.id and st.starred);
$$;
revoke execute on function public.cleanup from public, anon, authenticated;
