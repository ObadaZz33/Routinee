-- Quiet hours and explicit snoozes share one reminder job and isolated delivery generations.
alter table public.settings
  add column quiet_hours_enabled boolean not null default false,
  add column quiet_hours_start time not null default '22:00',
  add column quiet_hours_end time not null default '07:00',
  add constraint quiet_hours_nonempty check (quiet_hours_start <> quiet_hours_end);

alter table public.reminder_jobs
  add column alert_id uuid not null default gen_random_uuid(),
  add column generation integer not null default 0,
  add column lease_generation integer,
  add column snoozed_until timestamptz,
  add column available_at timestamptz;
update public.reminder_jobs set alert_id = id, available_at = due_at, lease_generation = case when lease_token is not null then generation else null end;
alter table public.reminder_jobs alter column available_at set not null;
create unique index reminder_alert_identity on public.reminder_jobs (alert_id);

alter table public.reminder_deliveries add column generation integer not null default 0;
alter table public.reminder_deliveries drop constraint reminder_deliveries_job_id_subscription_id_key;
alter table public.reminder_deliveries add unique (job_id, subscription_id, generation);

create table routinee_internal.reminder_snoozes (
  alert_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  job_id uuid not null references public.reminder_jobs(id) on delete cascade,
  result jsonb not null
);
alter table routinee_internal.reminder_snoozes enable row level security;
revoke all on routinee_internal.reminder_snoozes from public, anon, authenticated;

-- A repeated wall time has two valid offsets. Quiet hours start at its first
-- occurrence and end at its last. Adjacent-day offsets also cover transitions
-- of 30 minutes or two hours; a missing spring time keeps PostgreSQL's forward
-- resolution when neither candidate maps back to the requested wall time.
create function routinee_internal.reminder_wall_boundary(
  p_wall timestamp, p_zone text, p_first boolean
) returns timestamptz language sql stable set search_path = '' as $$
  with resolved as (select p_wall at time zone p_zone as instant),
  samples as (
    select instant + delta as sample from resolved
      cross join (values (interval '-1 day'), (interval '0'), (interval '1 day')) as offsets(delta)
  ), candidates as (
    select (p_wall at time zone 'UTC') -
      ((sample at time zone p_zone) - (sample at time zone 'UTC')) as candidate from samples
  )
  select coalesce(case when p_first then min(candidate) else max(candidate) end,
    p_wall at time zone p_zone)
    from candidates where candidate at time zone p_zone = p_wall;
$$;

-- Compare absolute local-date boundaries rather than adding 24 hours in UTC.
create function routinee_internal.reminder_after_quiet(
  p_at timestamptz, p_zone text, p_enabled boolean, p_start time, p_end time
) returns timestamptz language plpgsql stable set search_path = '' as $$
declare
  local_day date := (p_at at time zone p_zone)::date;
  day_offset integer;
  begins timestamptz;
  ends timestamptz;
begin
  if not coalesce(p_enabled, false) then return p_at; end if;
  for day_offset in -1..0 loop
    begins := routinee_internal.reminder_wall_boundary(local_day + day_offset + p_start, p_zone, true);
    ends := routinee_internal.reminder_wall_boundary(
      local_day + day_offset + case when p_start > p_end then 1 else 0 end + p_end, p_zone, false);
    if p_at >= begins and p_at < ends then return ends; end if;
  end loop;
  return p_at;
end;
$$;

create function routinee_internal.refresh_reminder_controls(p_user uuid default null, p_job uuid default null) returns void
language plpgsql set search_path = '' as $$
declare
  as_of timestamptz := clock_timestamp();
begin
  -- An expired reminder is never resurrected by a preference edit. A reminder
  -- deferred while still useful retains at least 15 minutes after its release.
  with timing as (
    select j.id, greatest(
      routinee_internal.reminder_after_quiet(greatest(j.due_at, coalesce(j.snoozed_until, j.due_at)),
        coalesce(s.timezone, 'UTC'), s.quiet_hours_enabled, s.quiet_hours_start, s.quiet_hours_end),
      case when greatest(j.due_at, coalesce(j.snoozed_until, j.due_at)) <= as_of
        and routinee_internal.reminder_after_quiet(as_of, coalesce(s.timezone, 'UTC'),
          s.quiet_hours_enabled, s.quiet_hours_start, s.quiet_hours_end) > as_of
        then routinee_internal.reminder_after_quiet(as_of, coalesce(s.timezone, 'UTC'),
          s.quiet_hours_enabled, s.quiet_hours_start, s.quiet_hours_end)
        else '-infinity'::timestamptz end
    ) as ready_at
    from public.reminder_jobs j left join public.settings s on s.user_id = j.user_id
    where (p_user is null or j.user_id = p_user) and (p_job is null or j.id = p_job) and j.expires_at > as_of
      and j.state not in ('canceled', 'expired')
  )
  update public.reminder_jobs j set available_at = timing.ready_at,
    expires_at = greatest(j.expires_at, timing.ready_at + interval '15 minutes'),
    next_attempt_at = case when j.next_attempt_at = j.available_at then timing.ready_at
      else greatest(j.next_attempt_at, timing.ready_at) end
    from timing where j.id = timing.id;
end;
$$;

create or replace function public.save_settings(p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  new_name text := btrim(p_data->>'display_name');
  new_zone text := routinee_internal.checked_timezone(p_data->>'timezone');
  previous public.settings;
  enabled boolean;
  begins time;
  ends time;
begin
  select * into previous from public.settings where user_id = account_id for update;
  if new_name is null or char_length(new_name) not between 1 and 60 then
    raise exception 'Enter a display name of 1 to 60 characters.' using errcode = '22023';
  end if;
  if (p_data ? 'quiet_hours_enabled' and jsonb_typeof(p_data->'quiet_hours_enabled') <> 'boolean')
    or (p_data ? 'quiet_hours_start' and coalesce(p_data->>'quiet_hours_start', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    or (p_data ? 'quiet_hours_end' and coalesce(p_data->>'quiet_hours_end', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then
    raise exception 'Choose valid quiet hours.' using errcode = '22023';
  end if;
  enabled := coalesce((p_data->>'quiet_hours_enabled')::boolean, previous.quiet_hours_enabled, false);
  begins := coalesce((p_data->>'quiet_hours_start')::time, previous.quiet_hours_start, '22:00');
  ends := coalesce((p_data->>'quiet_hours_end')::time, previous.quiet_hours_end, '07:00');
  if begins = ends then raise exception 'Quiet hours must have different start and end times.' using errcode = '22023'; end if;
  insert into public.settings (user_id, display_name, timezone, sound, quiet_hours_enabled, quiet_hours_start, quiet_hours_end)
  values (account_id, new_name, new_zone, coalesce((p_data->>'sound')::boolean, false), enabled, begins, ends)
  on conflict (user_id) do update set display_name = excluded.display_name, timezone = excluded.timezone,
    sound = excluded.sound, quiet_hours_enabled = excluded.quiet_hours_enabled,
    quiet_hours_start = excluded.quiet_hours_start, quiet_hours_end = excluded.quiet_hours_end;
  perform routinee_internal.refresh_reminder_controls(account_id);
end;
$$;

create or replace function routinee_internal.schedule_occurrence_reminder() returns trigger
language plpgsql set search_path = '' as $$
declare
  relevant_time timestamptz := routinee_internal.reminder_time(new);
  scheduled_time timestamptz := relevant_time - make_interval(mins => new.reminder);
  available_time timestamptz;
  expiry_time timestamptz;
  prefs public.settings;
  should_schedule boolean;
begin
  select * into prefs from public.settings where user_id = new.user_id;
  available_time := routinee_internal.reminder_after_quiet(scheduled_time, coalesce(prefs.timezone, 'UTC'),
    prefs.quiet_hours_enabled, prefs.quiet_hours_start, prefs.quiet_hours_end);
  expiry_time := greatest(relevant_time + interval '15 minutes', available_time + interval '15 minutes');
  should_schedule := new.reminder is not null and new.deleted_at is null and new.completed_at is null
    and not new.is_excluded and expiry_time > clock_timestamp();
  update public.reminder_jobs j set state = 'canceled'
    where j.occurrence_id = new.id and j.state in ('pending', 'leased')
      and (not should_schedule or j.due_at is distinct from scheduled_time or j.relevant_at is distinct from relevant_time);
  if should_schedule then
    insert into public.reminder_jobs as j
      (occurrence_id, user_id, due_at, relevant_at, expires_at, next_attempt_at, available_at)
    values (new.id, new.user_id, scheduled_time, relevant_time, expiry_time, available_time, available_time)
    on conflict (occurrence_id, due_at, relevant_at) do update set state = 'pending',
      next_attempt_at = greatest(excluded.next_attempt_at, coalesce(j.snoozed_until, excluded.next_attempt_at)),
      available_at = greatest(excluded.available_at, coalesce(j.snoozed_until, excluded.available_at)),
      expires_at = greatest(j.expires_at, excluded.expires_at)
      where j.state = 'canceled';
  end if;
  return null;
end;
$$;

create or replace function public.due_alerts() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare account_id uuid := routinee_internal.require_user();
begin
  perform routinee_internal.refresh_reminder_controls(account_id);
  return coalesce((select jsonb_agg(jsonb_build_object('id', j.alert_id, 'reminder_id', j.id,
    'title', o.title, 'kind', o.kind, 'due_at', j.available_at, 'expires_at', j.expires_at) order by j.available_at, j.id)
    from public.reminder_jobs j join public.occurrences o on o.id = j.occurrence_id
    where j.user_id = account_id and j.state not in ('canceled', 'expired')
      and j.expires_at > statement_timestamp() and j.available_at <= statement_timestamp()
      and routinee_internal.schedule_still_applies(j, o)), '[]'::jsonb);
end;
$$;

create function public.reminder_snooze(p_id uuid, p_minutes integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  job public.reminder_jobs;
  prefs public.settings;
  result jsonb;
  wake_at timestamptz;
  requested_at timestamptz;
  next_alert uuid := gen_random_uuid();
begin
  if p_minutes is null or p_minutes not in (5, 15, 60) then
    raise exception 'Choose a snooze of 5, 15, or 60 minutes.' using errcode = '22023';
  end if;
  -- Lock by both current identity and historical receipt so concurrent retries
  -- serialize on the same job before looking up their idempotent response.
  select j.* into job from public.reminder_jobs j where j.user_id = account_id
    and (j.alert_id = p_id or exists (select 1 from routinee_internal.reminder_snoozes r where r.alert_id = p_id and r.job_id = j.id))
    for update;
  if not found then
    -- READ COMMITTED can recheck the row after waiting for another snooze and
    -- find its alert_id changed, while the initial EXISTS subquery still uses
    -- the older snapshot. This separate statement sees the committed receipt.
    select r.result into result from routinee_internal.reminder_snoozes r
      where r.alert_id = p_id and r.user_id = account_id;
    if found then return result; end if;
    raise exception 'Reminder unavailable.' using errcode = '42501';
  end if;
  select r.result into result from routinee_internal.reminder_snoozes r where r.alert_id = p_id and r.user_id = account_id;
  if found then return result; end if;
  if job.expires_at <= clock_timestamp() or job.available_at > clock_timestamp() or job.state in ('canceled', 'expired')
    or not exists (select 1 from public.occurrences o where o.id = job.occurrence_id and routinee_internal.schedule_still_applies(job, o)) then
    raise exception 'Reminder unavailable.' using errcode = '42501';
  end if;
  select * into prefs from public.settings where user_id = account_id;
  requested_at := clock_timestamp() + make_interval(mins => p_minutes);
  wake_at := routinee_internal.reminder_after_quiet(requested_at,
    coalesce(prefs.timezone, 'UTC'), prefs.quiet_hours_enabled, prefs.quiet_hours_start, prefs.quiet_hours_end);
  update public.reminder_jobs set alert_id = next_alert, generation = generation + 1,
    snoozed_until = requested_at, available_at = wake_at, next_attempt_at = wake_at,
    expires_at = greatest(expires_at, wake_at + interval '15 minutes'), state = 'pending' where id = job.id;
  result := jsonb_build_object('id', next_alert, 'reminder_id', job.id, 'snoozed_until', wake_at);
  insert into routinee_internal.reminder_snoozes (alert_id, user_id, job_id, result) values (p_id, account_id, job.id, result);
  return result;
end;
$$;

create or replace function public.claim_reminders(p_limit integer)
returns table (id uuid, lease_token uuid)
language plpgsql security definer set search_path = '' as $$
declare
  item public.item_series;
  as_of timestamptz := clock_timestamp();
  local_day date;
  max_advance integer := 7;
begin
  for item in select * from public.item_series s where s.deleted_at is null and s.reminder is not null and s.repeat <> 'none'
    and s.anchor_date <= (as_of at time zone s.timezone)::date + max_advance + 1
    and coalesce(s.repeat_until, 'infinity'::date) >= (as_of at time zone s.timezone)::date - 2
    order by s.id for share skip locked
  loop
    local_day := (as_of at time zone item.timezone)::date;
    perform routinee_internal.expand_series(item, local_day - 2, local_day + max_advance + 1);
  end loop;
  perform routinee_internal.refresh_reminder_controls();
  update public.reminder_jobs j set state = 'expired', lease_token = null, lease_until = null, lease_generation = null
    where j.expires_at <= as_of and j.state in ('pending', 'leased');
  return query with ready as (
    select j.id from public.reminder_jobs j where j.state in ('pending', 'leased')
      and (j.lease_until is null or j.lease_until <= as_of) and j.next_attempt_at <= as_of
      and j.available_at <= as_of and j.expires_at > as_of
    order by j.available_at, j.id limit least(50, greatest(0, coalesce(p_limit, 10))) for update skip locked
  ) update public.reminder_jobs j set state = 'leased', lease_token = gen_random_uuid(),
      lease_until = as_of + interval '2 minutes', lease_generation = j.generation
      from ready where j.id = ready.id returning j.id, j.lease_token;
end;
$$;

create or replace function public.prepare_reminder(p_id uuid, p_lease uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.reminder_jobs; notification record;
begin
  select * into job from public.reminder_jobs where id = p_id and lease_token = p_lease and state = 'leased'
    and lease_until > clock_timestamp() and lease_generation = generation for update;
  if not found then return null; end if;
  perform routinee_internal.refresh_reminder_controls(job.user_id, job.id);
  select * into job from public.reminder_jobs where id = p_id;
  if job.available_at > clock_timestamp() then return null; end if;
  select o.title, o.kind into notification from public.occurrences o where o.id = job.occurrence_id
    and job.expires_at > clock_timestamp() and routinee_internal.schedule_still_applies(job, o);
  if not found then
    update public.reminder_jobs set state = 'canceled', lease_token = null, lease_until = null, lease_generation = null where id = p_id;
    return null;
  end if;
  insert into public.reminder_deliveries (job_id, subscription_id, generation)
    select p_id, s.id, job.generation from public.push_subscriptions s where s.user_id = job.user_id
    on conflict (job_id, subscription_id, generation) do nothing;
  return jsonb_build_object('id', job.id, 'alert_id', job.alert_id, 'title', notification.title, 'kind', notification.kind,
    'expires_at', job.expires_at, 'deliveries', coalesce((select jsonb_agg(jsonb_build_object(
      'id', d.id, 'subscription_id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth) order by d.id)
      from public.reminder_deliveries d join public.push_subscriptions s on s.id = d.subscription_id
      where d.job_id = p_id and d.generation = job.generation and s.user_id = job.user_id and d.state in ('pending', 'retry')), '[]'::jsonb));
end;
$$;

create or replace function public.finish_reminder_delivery(p_id uuid, p_lease uuid, p_delivery uuid, p_result text, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
declare job public.reminder_jobs;
begin
  if p_result is null or p_result not in ('accepted', 'retry', 'permanent') then
    raise exception 'Invalid delivery result.' using errcode = '22023';
  end if;
  select * into job from public.reminder_jobs where id = p_id and lease_token = p_lease
    and state in ('leased', 'pending', 'canceled') and lease_until > clock_timestamp() for update;
  if not found then return; end if;
  update public.reminder_deliveries set attempts = attempts + 1,
    state = case when p_result = 'retry' and attempts >= 4 then 'permanent' else p_result end,
    accepted_at = case when p_result = 'accepted' then clock_timestamp() else null end, last_error = left(p_error, 250)
    where id = p_delivery and job_id = p_id and generation = job.lease_generation and state in ('pending', 'retry');
end;
$$;

create or replace function public.finish_reminder(p_id uuid, p_lease uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare job public.reminder_jobs; max_attempts integer; next_time timestamptz;
begin
  select * into job from public.reminder_jobs where id = p_id and lease_token = p_lease
    and state in ('leased', 'pending', 'canceled') and lease_until > clock_timestamp() for update;
  if not found then return; end if;
  if job.state = 'canceled' then
    update public.reminder_jobs set lease_token = null, lease_until = null, lease_generation = null where id = p_id;
    return;
  end if;
  if job.lease_generation <> job.generation or job.available_at > clock_timestamp() then
    update public.reminder_jobs set state = 'pending', lease_token = null, lease_until = null,
      lease_generation = null, next_attempt_at = available_at where id = p_id;
    return;
  end if;
  select max(d.attempts) into max_attempts from public.reminder_deliveries d
    join public.push_subscriptions s on s.id = d.subscription_id
    where d.job_id = p_id and d.generation = job.generation and d.state in ('pending', 'retry');
  next_time := clock_timestamp() + make_interval(secs => 30 * power(2, least(4, coalesce(max_attempts, 0))));
  update public.reminder_jobs set lease_token = null, lease_until = null, lease_generation = null, next_attempt_at = next_time,
    state = case when max_attempts is null then 'finished' when next_time >= expires_at then 'expired' else 'pending' end where id = p_id;
end;
$$;

revoke all on all functions in schema routinee_internal from public, anon, authenticated;
revoke all on function public.reminder_snooze(uuid, integer) from public, anon, authenticated;
grant execute on function public.reminder_snooze(uuid, integer) to authenticated;

create or replace function public.workspace(p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  item public.item_series;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366
    or p_from < date '1899-12-29' or p_to > date '9999-12-31' then
    raise exception 'Choose a calendar range of up to one year.' using errcode = '22023';
  end if;

  for item in select * from public.item_series
    where user_id = account_id and deleted_at is null and anchor_date <= p_to
      and coalesce(repeat_until, 'infinity'::date) >= p_from
      and (repeat <> 'none' or anchor_date >= p_from)
    order by id for share
  loop
    perform routinee_internal.expand_series(item, p_from, p_to);
  end loop;

  return jsonb_build_object(
    'settings', (
      select jsonb_build_object('display_name', s.display_name, 'timezone', s.timezone, 'sound', s.sound, 'quiet_hours_enabled', s.quiet_hours_enabled,
        'quiet_hours_start', to_char(s.quiet_hours_start, 'HH24:MI'), 'quiet_hours_end', to_char(s.quiet_hours_end, 'HH24:MI'))
        from public.settings s where s.user_id = account_id
    ),
    'goals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id, 'title', g.title, 'target', g.target, 'unit', g.unit,
        'current', greatest(0, g.manual_value + coalesce(credit.amount, 0)), 'target_date', g.target_date
      ) order by g.created_at)
      from public.goals g
      left join lateral (
        select sum(credited_amount) as amount from public.occurrences
          where credited_goal_id = g.id and completed_at is not null
      ) as credit on true
      where g.user_id = account_id
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'series_id', o.series_id, 'kind', o.kind, 'title', o.title,
        'date', o.date, 'starts_at', o.starts_at, 'ends_at', o.ends_at, 'timezone', o.timezone,
        'start_time', to_char(o.start_time, 'HH24:MI'), 'end_time', to_char(o.end_time, 'HH24:MI'),
        'notes', o.notes, 'location', o.location, 'category', o.category, 'reminder', o.reminder,
        'repeat', s.repeat, 'weekdays', s.weekdays, 'repeat_until', s.repeat_until,
        'completed_at', o.completed_at, 'goal_id', o.goal_id, 'goal_amount', o.goal_amount
      ) order by coalesce(o.starts_at, o.ends_at), o.id)
      from public.occurrences o join public.item_series s on s.id = o.series_id
      where o.user_id = account_id and o.date between p_from and p_to
        and o.deleted_at is null and not o.is_excluded and s.deleted_at is null
    ), '[]'::jsonb),
    'boards', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'name', b.name, 'timezone', b.timezone, 'is_owner', b.owner_id = account_id
      ) order by b.name, b.id)
      from public.boards b join public.board_members m on m.board_id = b.id
      where m.user_id = account_id
    ), '[]'::jsonb),
    'points', (
      select count(*) * 10 from public.occurrences
        where user_id = account_id and completed_at is not null
    )
  );
end;
$$;
