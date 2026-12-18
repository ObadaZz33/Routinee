-- Keep the existing planner context and add a bounded summary of private activity.
alter function public.coach_context() set schema routinee_internal;
alter function routinee_internal.coach_context() rename to coach_planner_context;
revoke all on function routinee_internal.coach_planner_context()
  from public, anon, authenticated, service_role;

create function public.coach_context() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  planner jsonb := routinee_internal.coach_planner_context();
  server_now timestamptz := clock_timestamp();
  window_days constant integer := 7;
  habit_limit constant integer := 8;
  task_limit constant integer := 5;
  planner_zone text := planner->>'timezone';
  focus_to date := (planner->>'today')::date;
  focus_from date := focus_to - (window_days - 1);
  range_start timestamptz := focus_from::timestamp at time zone planner_zone;
  range_end timestamptz := least((focus_to + 1)::timestamp at time zone planner_zone, server_now);
  habits jsonb;
  habits_limited boolean;
  focus_seconds bigint;
  focus_tasks jsonb;
  focus_limited boolean;
begin
  with candidates as (
    select h.id, h.updated_at, (server_now at time zone h.timezone)::date as today
    from routinee_internal.habits h where h.user_id = account_id and not h.archived
    order by h.updated_at, h.id limit habit_limit + 1
  ), selected as (
    select * from candidates order by updated_at, id limit habit_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'title', summary.title, 'unit', summary.unit, 'target', summary.target,
    'scheduled_days', summary.scheduled_days, 'completed_days', summary.completed_days,
    'today_value', summary.today_value, 'today_scheduled', summary.today_scheduled,
    'today_complete', summary.today_complete
  ) order by h.updated_at, h.id), '[]'::jsonb),
    (select count(*) > habit_limit from candidates)
  into habits, habits_limited
  from selected h
  cross join lateral (
    select max(title) filter (where day = h.today) as title,
      max(unit) filter (where day = h.today) as unit,
      max(target) filter (where day = h.today) as target,
      count(*) filter (where scheduled) as scheduled_days,
      count(*) filter (where scheduled and value >= target) as completed_days,
      max(value) filter (where day = h.today) as today_value,
      bool_or(scheduled) filter (where day = h.today) as today_scheduled,
      bool_or(scheduled and value >= target) filter (where day = h.today) as today_complete
    from (
      select days.day, v.title, v.unit, v.target, coalesce(log.value, 0) as value,
        v.habit_id is not null and not v.archived
          and (cardinality(v.weekdays) = 0 or extract(isodow from days.day)::integer = any(v.weekdays)) as scheduled
      from (select h.today - n as day from generate_series(0, window_days - 1) n) days
      left join lateral (
        select v.habit_id, v.title, v.unit, v.target, v.weekdays, v.archived
        from routinee_internal.habit_versions v where v.habit_id = h.id and v.effective_day <= days.day
        order by v.effective_day desc limit 1
      ) v on true
      left join routinee_internal.habit_logs log on log.habit_id = h.id and log.day = days.day
    ) history
  ) summary
  where summary.title is not null;

  -- Closed focus segments omit pauses. Read the running interval through its
  -- deadline without settling the timer or taking its advisory lock.
  with intervals as (
    select s.task_id, s.task_title, segment.started_at, segment.ended_at
    from routinee_internal.focus_sessions s join routinee_internal.focus_segments segment on segment.session_id = s.id
    where s.user_id = account_id and segment.ended_at > range_start and segment.started_at < range_end
      and (s.ended_at is null or s.ended_at > range_start)
    union all
    select s.task_id, s.task_title, s.resumed_at,
      s.resumed_at + (s.target_seconds - s.focused_seconds) * interval '1 second'
    from routinee_internal.focus_sessions s
    where s.user_id = account_id and s.state = 'running' and s.resumed_at < range_end
  ), task_totals as (
    select i.task_id, coalesce(o.title, i.task_title) as title,
      sum(greatest(0, extract(epoch from least(i.ended_at, range_end) - greatest(i.started_at, range_start)))) as seconds
    from intervals i
    left join public.occurrences o on o.id = i.task_id and o.user_id = account_id and o.deleted_at is null and not o.is_excluded
    group by i.task_id, coalesce(o.title, i.task_title)
  ), named_tasks as (
    select task_id, title, floor(seconds)::bigint as seconds
    from task_totals where title is not null and seconds >= 1
    order by floor(seconds) desc, title, task_id limit task_limit + 1
  ), selected_tasks as (
    select * from named_tasks order by seconds desc, title, task_id limit task_limit
  )
  select (select floor(coalesce(sum(seconds), 0))::bigint from task_totals),
    coalesce(jsonb_agg(jsonb_build_object('title', title, 'seconds', seconds)
      order by seconds desc, title, task_id), '[]'::jsonb),
    (select count(*) > task_limit from named_tasks)
  into focus_seconds, focus_tasks, focus_limited
  from selected_tasks;

  return planner || jsonb_build_object('activity', jsonb_build_object(
    'window_days', window_days, 'habits', habits,
    'focus', jsonb_build_object('from', focus_from, 'to', focus_to, 'seconds', focus_seconds, 'by_task', focus_tasks),
    'limited', habits_limited or focus_limited
  ));
end;
$$;

revoke all on function public.coach_context() from public, anon, authenticated, service_role;
grant execute on function public.coach_context() to authenticated;
