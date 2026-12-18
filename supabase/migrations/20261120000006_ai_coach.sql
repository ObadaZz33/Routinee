-- Content-free allowance metadata. Questions, context and replies are never
-- persisted. Only the current UTC day is retained for each allowance.
create table routinee_internal.coach_member_usage (
  user_id uuid primary key references auth.users(id) on delete cascade,
  day date not null,
  attempts integer not null default 0 check (attempts between 0 and 10),
  last_attempt_at timestamptz
);

create table routinee_internal.coach_account_usage (
  singleton boolean primary key default true check (singleton),
  day date not null,
  units integer not null default 0 check (units between 0 and 8000)
);

alter table routinee_internal.coach_member_usage enable row level security;
alter table routinee_internal.coach_account_usage enable row level security;
revoke all on routinee_internal.coach_member_usage, routinee_internal.coach_account_usage
  from public, anon, authenticated, service_role;

create function routinee_internal.require_coach_pro() returns uuid
language plpgsql set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
begin
  if not exists (select 1 from routinee_internal.study_owners where user_id = account_id)
    and not exists (select 1 from routinee_internal.pro_memberships
      where user_id = account_id and pro_until > clock_timestamp()) then
    raise exception 'Current Pro access required.' using errcode = '42501';
  end if;
  return account_id;
end;
$$;

create function public.coach_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  current_day date := (clock_timestamp() at time zone 'UTC')::date;
  resets_at timestamptz;
  has_pro boolean;
  used_attempts integer;
  used_units integer;
begin
  resets_at := (current_day + 1)::timestamp at time zone 'UTC';
  has_pro := exists (select 1 from routinee_internal.study_owners where user_id = account_id)
    or exists (select 1 from routinee_internal.pro_memberships
      where user_id = account_id and pro_until > clock_timestamp());
  select attempts into used_attempts from routinee_internal.coach_member_usage
    where user_id = account_id and day = current_day;
  select units into used_units from routinee_internal.coach_account_usage
    where singleton and day = current_day;
  used_attempts := coalesce(used_attempts, 0);
  used_units := coalesce(used_units, 0);
  return jsonb_build_object(
    'is_pro', has_pro, 'remaining', 10 - used_attempts, 'limit', 10,
    'resets_at', resets_at, 'available', has_pro and used_attempts < 10 and used_units <= 7920
  );
end;
$$;

create function public.coach_context() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_coach_pro();
  zone text;
  today date;
  from_day date;
  to_day date;
  source_data jsonb;
  safe_items jsonb;
  safe_goals jsonb;
  completion_summary jsonb;
  window_item_count integer;
begin
  select timezone into zone from public.settings where user_id = account_id;
  zone := coalesce(zone, 'UTC');
  today := (clock_timestamp() at time zone zone)::date;
  from_day := today - 14;
  to_day := today + 30;

  -- Reuse the planner's authoritative recurrence and goal-credit calculations.
  -- Two boundary days cover all supported timezone offsets and overnight events.
  -- Workspace only materializes saved recurrences; no saved intent is edited.
  source_data := public.workspace(from_day - 2, to_day + 2);
  with dated as (
    select entry, ((case when entry->>'kind' = 'event'
        then coalesce((entry->>'starts_at')::timestamptz, (entry->>'ends_at')::timestamptz)
        else (entry->>'ends_at')::timestamptz end) at time zone zone)::date as local_day,
      case when entry->>'kind' = 'event'
        then coalesce((entry->>'starts_at')::timestamptz, (entry->>'ends_at')::timestamptz)
        else (entry->>'ends_at')::timestamptz end as sort_time,
      ordinal
    from jsonb_array_elements(source_data->'items') with ordinality as items(entry, ordinal)
  ), eligible as (
    select *, case when local_day >= today then 0 else 1 end as period_rank
    from dated where local_day between from_day and to_day
  ), selected as (
    -- Upcoming items take priority; use remaining slots for the most recent past.
    select * from eligible order by period_rank,
      case when period_rank = 0 then sort_time end asc,
      case when period_rank = 1 then sort_time end desc, ordinal
    limit 120
  )
  select (
    select coalesce(jsonb_agg(jsonb_build_object(
      'kind', entry->'kind', 'title', entry->'title', 'date', local_day,
      'starts_at', entry->'starts_at', 'ends_at', entry->'ends_at',
      'start_time', entry->'start_time', 'end_time', entry->'end_time',
      'timezone', entry->'timezone', 'completed', entry->>'completed_at' is not null,
      'category', entry->'category'
    ) order by period_rank,
      case when period_rank = 0 then sort_time end asc,
      case when period_rank = 1 then sort_time end desc, ordinal), '[]'::jsonb)
    from selected
  ), (select count(*) from eligible), (
    select jsonb_build_object(
      'tasks', count(*) filter (where entry->>'kind' = 'task'),
      'completed', count(*) filter (where entry->>'kind' = 'task' and entry->>'completed_at' is not null),
      'pending', count(*) filter (where entry->>'kind' = 'task' and entry->>'completed_at' is null),
      'events', count(*) filter (where entry->>'kind' = 'event')
    ) from eligible
  ) into safe_items, window_item_count, completion_summary;

  select coalesce(jsonb_agg(jsonb_build_object(
    'title', entry->'title', 'target', entry->'target', 'current', entry->'current',
    'unit', entry->'unit', 'target_date', entry->'target_date'
  ) order by ordinal), '[]'::jsonb) into safe_goals
  from (
    select entry, ordinal from jsonb_array_elements(source_data->'goals')
      with ordinality as goals(entry, ordinal) order by ordinal limit 30
  ) as selected;

  return jsonb_build_object('today', today, 'timezone', zone, 'from', from_day, 'to', to_day,
    'items', safe_items, 'goals', safe_goals, 'summary', completion_summary,
    'limited', window_item_count > 120 or jsonb_array_length(source_data->'goals') > 30);
end;
$$;

-- The verified server supplies p_user and the conservative unit estimate. Client
-- roles cannot choose either argument or consume the shared allowance directly.
create function public.coach_reserve(p_user uuid, p_units integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := p_user;
  attempt_time timestamptz;
  current_day date;
  resets_at timestamptz;
  member_usage routinee_internal.coach_member_usage;
  used_units integer;
  denial_code text;
begin
  if p_units is null or p_units not between 1 and 8000 then
    raise exception 'Reserve between 1 and 8000 units.' using errcode = '22023';
  end if;

  -- One transaction lock serializes both counters, including first use and UTC
  -- rollover. Every authorization and clock decision is made after acquiring it.
  perform pg_advisory_xact_lock(hashtextextended('routinee:coach:quota', 0));
  if account_id is null or not exists (select 1 from auth.users where id = account_id)
    or (not exists (select 1 from routinee_internal.study_owners where user_id = account_id)
      and not exists (select 1 from routinee_internal.pro_memberships
        where user_id = account_id and pro_until > clock_timestamp())) then
    raise exception 'Current Pro access required.' using errcode = '42501';
  end if;
  attempt_time := clock_timestamp();
  current_day := (attempt_time at time zone 'UTC')::date;
  resets_at := (current_day + 1)::timestamp at time zone 'UTC';

  insert into routinee_internal.coach_account_usage (singleton, day, units)
    values (true, current_day, 0) on conflict (singleton) do nothing;
  update routinee_internal.coach_account_usage set day = current_day, units = 0 where day <> current_day;
  insert into routinee_internal.coach_member_usage (user_id, day, attempts)
    values (account_id, current_day, 0) on conflict (user_id) do nothing;
  update routinee_internal.coach_member_usage set day = current_day, attempts = 0
    where user_id = account_id and day <> current_day;

  select * into member_usage from routinee_internal.coach_member_usage where user_id = account_id;
  select units into used_units from routinee_internal.coach_account_usage where singleton;
  if member_usage.attempts >= 10 then
    denial_code := 'daily_limit';
  elsif member_usage.last_attempt_at > attempt_time - interval '5 seconds' then
    denial_code := 'slow_down';
  elsif used_units + p_units > 8000 then
    denial_code := 'shared_limit';
  end if;
  if denial_code is not null then
    return jsonb_build_object('ok', false, 'remaining', 10 - member_usage.attempts,
      'limit', 10, 'resets_at', resets_at, 'code', denial_code);
  end if;

  update routinee_internal.coach_account_usage set units = units + p_units where singleton;
  update routinee_internal.coach_member_usage
    set attempts = attempts + 1, last_attempt_at = attempt_time where user_id = account_id;
  return jsonb_build_object('ok', true, 'remaining', 9 - member_usage.attempts,
    'limit', 10, 'resets_at', resets_at);
end;
$$;

revoke all on function routinee_internal.require_coach_pro() from public, anon, authenticated, service_role;
revoke all on function public.coach_status(), public.coach_context(), public.coach_reserve(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.coach_status(), public.coach_context() to authenticated;
grant execute on function public.coach_reserve(uuid, integer) to service_role;
