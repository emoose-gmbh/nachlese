-- Nachlese – geänderte Artikel übernehmen (z. B. wenn ein Feed später den ganzen Text mitliefert).

alter table public.items add column if not exists updated_at timestamptz;
create index if not exists items_updated on public.items (updated_at) where updated_at is not null;

-- Neue Artikel anlegen, bestehende nur aktualisieren, wenn sich Titel, Text, Link oder Autor geändert haben.
-- Das Datum bleibt, damit nichts in der Liste springt.
create or replace function public.upsert_items(p jsonb)
returns void language sql security definer set search_path = public as $$
  insert into items (feed_id, guid, title, link, author, content, published)
  select x.feed_id, x.guid, x.title, x.link, x.author, x.content, x.published
  from jsonb_to_recordset(p) as x(feed_id uuid, guid text, title text, link text, author text, content text, published timestamptz)
  on conflict (feed_id, guid) do update set
    title = excluded.title, link = excluded.link, author = excluded.author, content = excluded.content, updated_at = now()
  where (items.title, items.link, items.author, items.content) is distinct from (excluded.title, excluded.link, excluded.author, excluded.content);
$$;
revoke execute on function public.upsert_items from public, anon, authenticated;
grant execute on function public.upsert_items to service_role;

-- Abgleich: auch geänderte Artikel mitliefern.
create or replace function public.sync(p_since timestamptz default null)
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
    where p_since is not null and (i.added_at > p_since or i.updated_at > p_since)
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

