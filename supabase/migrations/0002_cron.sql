-- Nachlese – Zeitplan: Feeds regelmäßig aktualisieren und aufräumen.

-- Feeds, die dran sind und mindestens einen Abonnenten haben (nur für den Server).
create function public.due_feeds(n int default 200)
returns setof public.feeds language sql stable security definer set search_path = public as $$
  select f.* from feeds f
  where f.next_fetch <= now() and exists (select 1 from subscriptions s where s.feed_id = f.id)
  order by f.next_fetch limit n;
$$;
revoke execute on function public.due_feeds from public, anon, authenticated;
grant execute on function public.due_feeds to service_role;

-- Alle 5 Minuten die fälligen Feeds abholen. Das Kennwort liegt im Vault (Name „cron_secret“), nie im Repo.
select cron.schedule('nachlese-refresh', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://ixjocwmvcffhbymatzez.supabase.co/functions/v1/feed',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{"action":"cron"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);

-- Jede Nacht um 3:17 Uhr aufräumen.
select cron.schedule('nachlese-cleanup', '17 3 * * *', $$ select public.cleanup(); $$);
