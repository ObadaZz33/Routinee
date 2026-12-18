-- Persist reminder schedules independently of push delivery.
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique check (char_length(endpoint) between 9 and 2048),
  p256dh text not null,
  auth text not null,
  last_test_at timestamptz
);
create index push_subscriptions_by_user on public.push_subscriptions (user_id);

create table public.reminder_jobs (
  id uuid primary key default gen_random_uuid(),
  occurrence_id uuid not null references public.occurrences(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  due_at timestamptz not null,
  relevant_at timestamptz not null,
  expires_at timestamptz not null,
  state text not null default 'pending'
    check (state in ('pending', 'leased', 'finished', 'canceled', 'expired')),
  next_attempt_at timestamptz not null,
  lease_token uuid,
  lease_until timestamptz,
  unique (occurrence_id, due_at, relevant_at)
);
create index reminder_jobs_ready on public.reminder_jobs (next_attempt_at, due_at)
  where state in ('pending', 'leased');
create index reminder_jobs_by_account on public.reminder_jobs (user_id, expires_at);

create table public.reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.reminder_jobs(id) on delete cascade,
  subscription_id uuid not null,
  state text not null default 'pending' check (state in ('pending', 'retry', 'accepted', 'permanent')),
  attempts integer not null default 0,
  accepted_at timestamptz,
  last_error text,
  unique (job_id, subscription_id)
);

alter table public.push_subscriptions enable row level security;
alter table public.reminder_jobs enable row level security;
alter table public.reminder_deliveries enable row level security;
revoke all on public.push_subscriptions, public.reminder_jobs, public.reminder_deliveries
  from public, anon, authenticated;
grant select, delete on public.push_subscriptions to service_role;

create function routinee_internal.reminder_time(item public.occurrences) returns timestamptz
language sql immutable strict set search_path = '' as $$
  select case when item.kind = 'task' then item.ends_at else item.starts_at end;
$$;

create function routinee_internal.schedule_occurrence_reminder() returns trigger
language plpgsql set search_path = '' as $$
declare
  relevant_time timestamptz := routinee_internal.reminder_time(new);
  scheduled_time timestamptz := relevant_time - make_interval(mins => new.reminder);
  expiry_time timestamptz := relevant_time + interval '15 minutes';
  should_schedule boolean := new.reminder is not null and new.deleted_at is null
    and new.completed_at is null and not new.is_excluded and expiry_time > clock_timestamp();
begin
  -- An already-started send may still report its outcome after this change.
  -- Keep its lease until that happens, so restoring this schedule cannot send
  -- that reminder to the same endpoint while the original request is in flight.
  update public.reminder_jobs j set state = 'canceled'
    where j.occurrence_id = new.id and j.state in ('pending', 'leased')
      and (not should_schedule or j.due_at is distinct from scheduled_time
        or j.relevant_at is distinct from relevant_time);

  if should_schedule then
    insert into public.reminder_jobs as j
      (occurrence_id, user_id, due_at, relevant_at, expires_at, next_attempt_at)
    values (new.id, new.user_id, scheduled_time, relevant_time, expiry_time, scheduled_time)
    on conflict (occurrence_id, due_at, relevant_at) do update
      set state = 'pending', next_attempt_at = excluded.next_attempt_at
      where j.state = 'canceled';
  end if;
  return null;
end;
$$;

create trigger sync_occurrence_reminder
after insert or update of starts_at, ends_at, reminder, deleted_at, completed_at, is_excluded
on public.occurrences
for each row execute function routinee_internal.schedule_occurrence_reminder();

create function routinee_internal.schedule_still_applies(
  job public.reminder_jobs, item public.occurrences
) returns boolean
language sql immutable strict set search_path = '' as $$
  select item.deleted_at is null and not item.is_excluded and item.completed_at is null
    and item.reminder is not null
    and job.due_at = routinee_internal.reminder_time(item) - make_interval(mins => item.reminder)
    and job.relevant_at = routinee_internal.reminder_time(item);
$$;

create function public.due_alerts() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', j.id, 'title', o.title, 'kind', o.kind) order by j.due_at)
      from public.reminder_jobs j join public.occurrences o on o.id = j.occurrence_id
      where j.user_id = account_id and j.expires_at > statement_timestamp()
        and j.due_at <= statement_timestamp() and routinee_internal.schedule_still_applies(j, o)
  ), '[]'::jsonb);
end;
$$;

create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
begin
  if p_endpoint is null or left(p_endpoint, 8) <> 'https://'
    or char_length(p_endpoint) not between 9 and 2048
    or octet_length(p_endpoint) > 2048
    or p_endpoint ~ '[[:space:][:cntrl:]]'
    or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{1,128}={0,2}$'
    or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{1,64}={0,2}$' then
    raise exception 'Invalid push subscription.' using errcode = '22023';
  end if;

  insert into public.push_subscriptions as s (user_id, endpoint, p256dh, auth)
    values (account_id, p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth
    where s.user_id = account_id;
  if not found then
    raise exception 'Reset the existing notification subscription and try again.' using errcode = '42501';
  end if;
end;
$$;

create function public.remove_push_subscription(p_endpoint text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
begin
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = account_id;
end;
$$;

create function public.push_subscription_status(p_endpoint text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
begin
  return exists (
    select 1 from public.push_subscriptions where endpoint = p_endpoint and user_id = account_id
  );
end;
$$;

create function public.claim_push_test(p_endpoint text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  subscription public.push_subscriptions;
begin
  update public.push_subscriptions set last_test_at = clock_timestamp()
    where endpoint = p_endpoint and user_id = account_id
      and (last_test_at is null or last_test_at + interval '1 minute' <= clock_timestamp())
    returning * into subscription;
  if not found then
    return null;
  end if;

  return jsonb_build_object('id', subscription.id, 'endpoint', subscription.endpoint,
    'p256dh', subscription.p256dh, 'auth', subscription.auth);
end;
$$;

create function public.claim_reminders(p_limit integer)
returns table (id uuid, lease_token uuid)
language plpgsql security definer set search_path = '' as $$
declare
  item public.item_series;
  as_of timestamptz := clock_timestamp();
  local_day date;
  max_advance integer := 7;
begin
  -- The maximum reminder is seven days. Materialize enough local dates to cover
  -- that advance plus an overnight event and the deadline grace period.
  for item in
    select * from public.item_series s
    where s.deleted_at is null and s.reminder is not null and s.repeat <> 'none'
      and s.anchor_date <= (as_of at time zone s.timezone)::date + max_advance + 1
      and coalesce(s.repeat_until, 'infinity'::date) >= (as_of at time zone s.timezone)::date - 2
    order by s.id for share skip locked
  loop
    local_day := (as_of at time zone item.timezone)::date;
    perform routinee_internal.expand_series(item, local_day - 2, local_day + max_advance + 1);
  end loop;

  update public.reminder_jobs j set state = 'expired', lease_token = null, lease_until = null
    where j.expires_at <= as_of and j.state in ('pending', 'leased');

  return query
    with ready as (
      select j.id from public.reminder_jobs j
      where j.state in ('pending', 'leased') and (j.lease_until is null or j.lease_until <= as_of)
        and j.next_attempt_at <= as_of and j.due_at <= as_of and j.expires_at > as_of
      order by j.due_at, j.id
      limit least(50, greatest(0, coalesce(p_limit, 10)))
      for update skip locked
    )
    update public.reminder_jobs j
      set state = 'leased', lease_token = gen_random_uuid(), lease_until = as_of + interval '2 minutes'
      from ready where j.id = ready.id
      returning j.id, j.lease_token;
end;
$$;

create function public.prepare_reminder(p_id uuid, p_lease uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  job public.reminder_jobs;
  notification record;
begin
  select * into job from public.reminder_jobs
    where id = p_id and lease_token = p_lease and state = 'leased'
      and lease_until > clock_timestamp() for update;
  if not found then
    return null;
  end if;

  select o.title, o.kind into notification from public.occurrences o
    where o.id = job.occurrence_id and job.expires_at > clock_timestamp()
      and job.due_at <= clock_timestamp() and routinee_internal.schedule_still_applies(job, o);
  if not found then
    update public.reminder_jobs set state = 'canceled', lease_token = null, lease_until = null
      where id = p_id;
    return null;
  end if;

  insert into public.reminder_deliveries (job_id, subscription_id)
    select p_id, s.id from public.push_subscriptions s where s.user_id = job.user_id
    on conflict (job_id, subscription_id) do nothing;

  return jsonb_build_object('id', job.id, 'title', notification.title, 'kind', notification.kind,
    'expires_at', job.expires_at, 'deliveries', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'subscription_id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth
      ) order by d.id)
      from public.reminder_deliveries d join public.push_subscriptions s on s.id = d.subscription_id
      where d.job_id = p_id and s.user_id = job.user_id and d.state in ('pending', 'retry')
    ), '[]'::jsonb));
end;
$$;

create function public.finish_reminder_delivery(
  p_id uuid, p_lease uuid, p_delivery uuid, p_result text, p_error text
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_result is null or p_result not in ('accepted', 'retry', 'permanent') then
    raise exception 'Invalid delivery result.' using errcode = '22023';
  end if;

  -- A provider result still matters when the user changes an item in the time
  -- between dispatch and recording the response. Only record it for that lease.
  perform 1 from public.reminder_jobs where id = p_id and lease_token = p_lease
    and state in ('leased', 'pending', 'canceled') and lease_until > clock_timestamp() for update;
  if not found then
    return;
  end if;

  update public.reminder_deliveries
    set attempts = attempts + 1,
      state = case when p_result = 'retry' and attempts >= 4 then 'permanent' else p_result end,
      accepted_at = case when p_result = 'accepted' then clock_timestamp() else null end,
      last_error = left(p_error, 250)
    where id = p_delivery and job_id = p_id and state in ('pending', 'retry');
end;
$$;

create function public.finish_reminder(p_id uuid, p_lease uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  job_state text;
  max_attempts integer;
  next_time timestamptz;
begin
  select state into job_state from public.reminder_jobs where id = p_id and lease_token = p_lease
    and state in ('leased', 'pending', 'canceled') and lease_until > clock_timestamp() for update;
  if not found then
    return;
  end if;
  if job_state = 'canceled' then
    update public.reminder_jobs set lease_token = null, lease_until = null where id = p_id;
    return;
  end if;

  select max(d.attempts) into max_attempts
    from public.reminder_deliveries d join public.push_subscriptions s on s.id = d.subscription_id
    where d.job_id = p_id and d.state in ('pending', 'retry');

  next_time := clock_timestamp() + make_interval(secs => 30 * power(2, least(4, coalesce(max_attempts, 0))));

  update public.reminder_jobs set lease_token = null, lease_until = null,
    next_attempt_at = next_time,
    state = case when max_attempts is null then 'finished'
      when next_time >= expires_at then 'expired' else 'pending' end
    where id = p_id;
end;
$$;

revoke all on all functions in schema routinee_internal from public, anon, authenticated;
revoke all on function public.due_alerts(), public.save_push_subscription(text, text, text),
  public.remove_push_subscription(text), public.push_subscription_status(text), public.claim_push_test(text),
  public.claim_reminders(integer), public.prepare_reminder(uuid, uuid),
  public.finish_reminder_delivery(uuid, uuid, uuid, text, text), public.finish_reminder(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.due_alerts(), public.save_push_subscription(text, text, text),
  public.remove_push_subscription(text), public.push_subscription_status(text), public.claim_push_test(text)
  to authenticated;
grant execute on function public.claim_reminders(integer), public.prepare_reminder(uuid, uuid),
  public.finish_reminder_delivery(uuid, uuid, uuid, text, text), public.finish_reminder(uuid, uuid)
  to service_role;
