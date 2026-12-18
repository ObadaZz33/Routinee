-- Anonymous guests may use the private planner but cannot access member-only reports or redeem Pro codes.
create function routinee_internal.require_registered_user(p_feature text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
begin
  if exists (select 1 from auth.users u where u.id = account_id and u.is_anonymous) then
    raise exception 'Create an account to use %.', p_feature using errcode = '42501';
  end if;
  return account_id;
end;
$$;
revoke all on function routinee_internal.require_registered_user(text) from public, anon, authenticated, service_role;
create or replace function public.weekly_review(p_week date, p_timezone text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_registered_user('Weekly Review');
  zone text := routinee_internal.checked_timezone(p_timezone);
  week_value date := routinee_internal.checked_planner_day(p_week);
  week_start timestamptz := week_value::timestamp at time zone zone;
  week_end timestamptz := (week_value + 7)::timestamp at time zone zone;
  review_since timestamptz;
begin
  if extract(isodow from week_value) <> 1 then
    raise exception 'Choose a Monday to start the review week.' using errcode = '22023';
  end if;
  select max(r.reset_at) into review_since from routinee_internal.section_reset_receipts r
    where r.user_id = account_id and r.section = 'review';
  week_start := greatest(week_start, review_since);

  return jsonb_build_object(
    'completed', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'completed_at', o.completed_at)
        order by o.completed_at desc, o.id)
      from public.occurrences o
      where o.user_id = account_id and o.kind = 'task'
        and o.completed_at >= week_start and o.completed_at < week_end
    ), '[]'::jsonb),
    'goals', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'title', g.title, 'unit', g.unit,
        'current', greatest(0, g.manual_value + coalesce(credits.amount, 0)),
        'target', g.target, 'change', coalesce(changes.amount, 0))
        order by g.created_at, g.id)
      from public.goals g
      left join lateral (
        select sum(o.credited_amount) as amount from public.occurrences o
        where o.credited_goal_id = g.id and o.completed_at is not null
      ) credits on true
      left join (
        select c.goal_id, sum(c.amount) as amount from routinee_internal.goal_progress_changes c
        where c.user_id = account_id and c.changed_at >= week_start and c.changed_at < week_end
        group by c.goal_id
      ) changes on changes.goal_id = g.id
      where g.user_id = account_id and (review_since is null or changes.goal_id is not null
        or (g.created_at >= week_start and g.created_at < week_end))
    ), '[]'::jsonb),
    'postponed', coalesce((
      select jsonb_agg(jsonb_build_object('id', moves.occurrence_id, 'title', moves.title,
        'count', moves.move_count) order by moves.move_count desc, moves.last_move desc, moves.occurrence_id)
      from (
        select p.occurrence_id, (array_agg(p.title order by p.changed_at desc, p.id desc))[1] as title,
          count(*) as move_count, max(p.changed_at) as last_move
        from routinee_internal.task_postponements p
        where p.user_id = account_id and p.changed_at >= week_start and p.changed_at < week_end
        group by p.occurrence_id
      ) moves
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.pro_redeem(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_registered_user('Pro');
  attempt_time timestamptz;
  normalized text;
  code_row routinee_internal.pro_codes;
  expires_at timestamptz;
begin
  -- Account serialization protects both the rolling limit and entitlement
  -- stacking, including the account's very first redemption.
  perform pg_advisory_xact_lock(hashtextextended('routinee.pro:' || account_id::text, 0));
  attempt_time := clock_timestamp();
  if char_length(p_code) <= 128 then
    normalized := upper(regexp_replace(p_code, '[[:space:]-]', '', 'g'));
  end if;
  if normalized ~ '^RTN[0-9A-F]{32}$' then
    -- Every contender takes this row lock before inspecting its lifecycle.
    select * into code_row from routinee_internal.pro_codes
      where code_digest = encode(sha256(convert_to(normalized, 'UTF8')), 'hex') for update;
  end if;

  -- Successful retries are harmless even after expiry, and cannot add time.
  if code_row.redeemed_at is not null and code_row.redeemed_by = account_id then
    select pro_until into expires_at from routinee_internal.pro_memberships where user_id = account_id;
    return jsonb_build_object('ok', true, 'message', 'This code has already been applied.', 'pro_until', expires_at);
  end if;

  delete from routinee_internal.pro_redemption_attempts a
    where a.user_id = account_id and a.attempted_at <= attempt_time - interval '15 minutes';
  if (select count(*) from routinee_internal.pro_redemption_attempts where user_id = account_id) >= 10 then
    return jsonb_build_object('ok', false, 'message', 'Too many attempts. Try again in 15 minutes.');
  end if;
  insert into routinee_internal.pro_redemption_attempts (user_id, attempted_at) values (account_id, attempt_time);

  -- Return failures instead of raising: failed-code attempts must commit.
  if code_row.id is null or code_row.redeemed_at is not null or code_row.revoked_at is not null then
    return jsonb_build_object('ok', false, 'message', 'Unable to redeem this code.');
  end if;
  insert into routinee_internal.pro_memberships (user_id, pro_until)
    values (account_id, attempt_time + interval '168 hours')
  on conflict (user_id) do update set pro_until = greatest(routinee_internal.pro_memberships.pro_until, attempt_time) + interval '168 hours'
  returning pro_until into expires_at;
  update routinee_internal.pro_codes set redeemed_at = attempt_time, redeemed_by = account_id where id = code_row.id;
  return jsonb_build_object('ok', true, 'message', 'Seven days of Pro added.', 'pro_until', expires_at);
end;
$$;
