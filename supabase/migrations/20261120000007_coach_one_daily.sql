-- Lower the hosted coach allowance to one question per member per UTC day.
-- Keep existing counters, including usage earned under the former ten-question
-- allowance. Existing attempts still consume today's allowance; do not reset it.

create or replace function public.coach_status() returns jsonb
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
    'is_pro', has_pro, 'remaining', greatest(0, 1 - used_attempts), 'limit', 1,
    'resets_at', resets_at, 'available', has_pro and used_attempts < 1 and used_units <= 7920
  );
end;
$$;

create or replace function public.coach_reserve(p_user uuid, p_units integer) returns jsonb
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
  if member_usage.attempts >= 1 then
    denial_code := 'daily_limit';
  elsif member_usage.last_attempt_at > attempt_time - interval '5 seconds' then
    denial_code := 'slow_down';
  elsif used_units + p_units > 8000 then
    denial_code := 'shared_limit';
  end if;
  if denial_code is not null then
    return jsonb_build_object('ok', false, 'remaining', greatest(0, 1 - member_usage.attempts),
      'limit', 1, 'resets_at', resets_at, 'code', denial_code);
  end if;

  update routinee_internal.coach_account_usage set units = units + p_units where singleton;
  update routinee_internal.coach_member_usage
    set attempts = attempts + 1, last_attempt_at = attempt_time where user_id = account_id;
  return jsonb_build_object('ok', true, 'remaining', 0,
    'limit', 1, 'resets_at', resets_at);
end;
$$;

revoke all on function public.coach_status(), public.coach_reserve(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.coach_status() to authenticated;
grant execute on function public.coach_reserve(uuid, integer) to service_role;
