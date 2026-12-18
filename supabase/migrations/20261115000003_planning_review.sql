-- Daily priorities and the history queried by Weekly Review.
create table routinee_internal.priority_pins (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  timezone text not null,
  occurrence_id uuid not null references public.occurrences(id) on delete cascade,
  pinned_at timestamptz not null default clock_timestamp(),
  primary key (user_id, day, occurrence_id)
);
create index priority_pins_by_occurrence on routinee_internal.priority_pins (occurrence_id);

create table routinee_internal.task_postponements (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  occurrence_id uuid not null,
  title text not null,
  changed_at timestamptz not null default clock_timestamp()
);
create index task_postponements_by_user_time on routinee_internal.task_postponements (user_id, changed_at);

create table routinee_internal.goal_progress_changes (
  user_id uuid not null references auth.users(id) on delete cascade,
  goal_id uuid not null references public.goals(id) on delete cascade,
  amount numeric not null,
  changed_at timestamptz not null default clock_timestamp()
);
create index goal_progress_by_user_time on routinee_internal.goal_progress_changes (user_id, changed_at);
create index occurrences_by_completion on public.occurrences (user_id, completed_at) where completed_at is not null;

alter table routinee_internal.priority_pins enable row level security;
alter table routinee_internal.task_postponements enable row level security;
alter table routinee_internal.goal_progress_changes enable row level security;
revoke all on routinee_internal.priority_pins, routinee_internal.task_postponements,
  routinee_internal.goal_progress_changes from public, anon, authenticated;

create function routinee_internal.checked_planner_day(day date) returns date
language plpgsql immutable set search_path = '' as $$
begin
  if day is null or day not between date '1900-01-01' and date '9999-12-24' then
    raise exception 'Choose a valid planner date.' using errcode = '22023';
  end if;
  return day;
end;
$$;

create function routinee_internal.read_daily_priorities(account_id uuid, day_value date, zone text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(p.occurrence_id order by p.pinned_at, p.occurrence_id), '[]'::jsonb)
  from routinee_internal.priority_pins p
  join public.occurrences o on o.id = p.occurrence_id
  where p.user_id = account_id and p.day = day_value and o.user_id = account_id
    and o.deleted_at is null and not o.is_excluded and o.kind = 'task'
    and (o.ends_at at time zone zone)::date = day_value;
$$;

create function public.daily_priorities(p_day date, p_timezone text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  zone text := routinee_internal.checked_timezone(p_timezone);
  day_value date := routinee_internal.checked_planner_day(p_day);
begin
  return routinee_internal.read_daily_priorities(account_id, day_value, zone);
end;
$$;

create function public.set_daily_priority(p_day date, p_timezone text, p_id uuid, p_selected boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  zone text := routinee_internal.checked_timezone(p_timezone);
  day_value date := routinee_internal.checked_planner_day(p_day);
  task public.occurrences;
begin
  if p_id is null or p_selected is null then
    raise exception 'Choose a task to update.' using errcode = '22023';
  end if;

  if p_selected then
    -- Serialize the pin with date, completion, and deletion changes.
    select * into task from public.occurrences
      where id = p_id and user_id = account_id and deleted_at is null and not is_excluded
        and kind = 'task' for no key update;
    if not found or (task.ends_at at time zone zone)::date <> day_value then
      raise exception 'Choose a task due on this day.' using errcode = '22023';
    end if;
  end if;

  -- The count and insert have to serialize even for the very first pin of a day.
  perform pg_advisory_xact_lock(hashtextextended(account_id::text || ':' || (day_value - date '2000-01-01')::text, 0));
  delete from routinee_internal.priority_pins p using public.occurrences o
    where p.user_id = account_id and p.day = day_value and o.id = p.occurrence_id
      and (o.deleted_at is not null or o.is_excluded or (o.ends_at at time zone zone)::date <> day_value);

  if not p_selected then
    delete from routinee_internal.priority_pins
      where user_id = account_id and day = day_value and occurrence_id = p_id;
  elsif not exists (
    select 1 from routinee_internal.priority_pins
    where user_id = account_id and day = day_value and occurrence_id = p_id
  ) then
    if task.completed_at is not null then
      raise exception 'Choose an incomplete task as a priority.' using errcode = '22023';
    end if;
    if (select count(*) from routinee_internal.priority_pins
        where user_id = account_id and day = day_value) >= 3 then
      raise exception 'Choose up to three priorities per day.' using errcode = '22023';
    end if;
    insert into routinee_internal.priority_pins (user_id, day, timezone, occurrence_id)
      values (account_id, day_value, zone, p_id);
  end if;

  return routinee_internal.read_daily_priorities(account_id, day_value, zone);
end;
$$;

create function public.move_task(p_id uuid, p_expected_date date, p_day date, p_timezone text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  zone text := routinee_internal.checked_timezone(p_timezone);
  day_value date := routinee_internal.checked_planner_day(p_day);
  expected_date date := routinee_internal.checked_planner_day(p_expected_date);
  candidate date;
  series_key uuid;
  series public.item_series;
  task public.occurrences;
  displayed_day date;
begin
  select series_id into series_key from public.occurrences
    where id = p_id and user_id = account_id and kind = 'task'
      and deleted_at is null and not is_excluded;
  select * into series from public.item_series
    where id = series_key and user_id = account_id and deleted_at is null for update;
  select * into task from public.occurrences
    where id = p_id and user_id = account_id and kind = 'task'
      and deleted_at is null and not is_excluded for update;

  if series.id is null or task.id is null then
    raise exception 'Task unavailable.' using errcode = '42501';
  end if;
  if task.completed_at is not null then
    raise exception 'Undo completion before moving this task.' using errcode = '22023';
  end if;
  displayed_day := (task.ends_at at time zone zone)::date;
  if day_value = displayed_day then
    return;
  end if;
  if task.date <> expected_date then
    raise exception 'This task has moved. Refresh your planner and try again.' using errcode = '22023';
  end if;
  if day_value < displayed_day then
    raise exception 'Choose a day after the current deadline.' using errcode = '22023';
  end if;

  -- The displayed day and the task's local day can diverge near midnight or
  -- across the date line. Resolve a local date without changing wall time.
  select possible.day into candidate
    from (select day_value + n as day from generate_series(-2, 2) as n) as possible
    where possible.day between date '1900-01-01' and date '9999-12-24'
      and possible.day > task.date
      and (((possible.day + task.end_time) at time zone task.timezone) at time zone zone)::date = day_value
    order by abs(possible.day - (task.date + (day_value - displayed_day))), possible.day
    limit 1;
  if candidate is null then
    raise exception 'That day cannot preserve this task’s deadline in its time zone.' using errcode = '22023';
  end if;

  perform public.save_item(task.id, 'one', jsonb_build_object(
    'kind', task.kind, 'title', task.title, 'date', candidate, 'timezone', task.timezone,
    'start_time', task.start_time, 'end_time', task.end_time, 'notes', task.notes,
    'location', task.location, 'category', task.category, 'reminder', task.reminder,
    'repeat', series.repeat, 'weekdays', series.weekdays, 'repeat_until', series.repeat_until,
    'goal_id', task.goal_id, 'goal_amount', task.goal_amount
  ));
end;
$$;

create function routinee_internal.track_task_schedule() returns trigger
language plpgsql set search_path = '' as $$
begin
  delete from routinee_internal.priority_pins p
    where p.occurrence_id = new.id and (new.deleted_at is not null or new.is_excluded
      or (new.ends_at at time zone p.timezone)::date <> p.day);

  if old.date <> new.date and new.deleted_at is null and not new.is_excluded
    and (new.ends_at at time zone old.timezone)::date > (old.ends_at at time zone old.timezone)::date then
    insert into routinee_internal.task_postponements (user_id, occurrence_id, title)
      values (new.user_id, new.id, new.title);
  end if;
  return null;
end;
$$;

create trigger track_task_schedule
after update of date, ends_at, deleted_at, is_excluded on public.occurrences
for each row when (new.kind = 'task') execute function routinee_internal.track_task_schedule();

create function routinee_internal.track_manual_progress() returns trigger
language plpgsql set search_path = '' as $$
declare
  credit_total numeric;
  change_amount numeric;
begin
  select coalesce(sum(credited_amount), 0) into credit_total
    from public.occurrences where credited_goal_id = new.id and completed_at is not null;
  change_amount := greatest(0, new.manual_value + credit_total) - greatest(0, old.manual_value + credit_total);
  if change_amount <> 0 then
    insert into routinee_internal.goal_progress_changes (user_id, goal_id, amount)
      values (new.user_id, new.id, change_amount);
  end if;
  return null;
end;
$$;

create trigger track_manual_progress
after update of manual_value on public.goals
for each row when (old.manual_value is distinct from new.manual_value)
execute function routinee_internal.track_manual_progress();

create function routinee_internal.track_task_credit() returns trigger
language plpgsql set search_path = '' as $$
declare
  old_goal uuid := case when old.completed_at is not null then old.credited_goal_id end;
  new_goal uuid := case when new.completed_at is not null then new.credited_goal_id end;
  old_amount numeric := case when old_goal is not null then old.credited_amount else 0 end;
  new_amount numeric := case when new_goal is not null then new.credited_amount else 0 end;
begin
  if old_goal is not distinct from new_goal and old_amount is not distinct from new_amount then
    return null;
  end if;

  insert into routinee_internal.goal_progress_changes (user_id, goal_id, amount)
    select new.user_id, g.id, delta.amount
    from public.goals g
    cross join lateral (
      select g.manual_value + coalesce(sum(o.credited_amount), 0) as current_total
      from public.occurrences o where o.credited_goal_id = g.id and o.completed_at is not null
    ) as totals
    cross join lateral (
      select greatest(0, totals.current_total) - greatest(0, totals.current_total
        - case when g.id = new_goal then coalesce(new_amount, 0) else 0 end
        + case when g.id = old_goal then coalesce(old_amount, 0) else 0 end) as amount
    ) as delta
    where g.user_id = new.user_id and g.id in (old_goal, new_goal) and delta.amount <> 0;
  return null;
end;
$$;

create trigger track_task_credit
after update of completed_at, credited_goal_id, credited_amount on public.occurrences
for each row execute function routinee_internal.track_task_credit();

-- Existing completion timestamps and credit snapshots are the recorded activity
-- available before this migration. Omit goal histories where a negative manual
-- offset means that the full historical linked contribution is uncertain.
insert into routinee_internal.goal_progress_changes (user_id, goal_id, amount, changed_at)
select o.user_id, g.id, o.credited_amount, o.completed_at
from public.occurrences o join public.goals g on g.id = o.credited_goal_id
where o.completed_at is not null and o.credited_amount is not null and g.manual_value >= 0;

create function public.weekly_review(p_week date, p_timezone text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  zone text := routinee_internal.checked_timezone(p_timezone);
  week_value date := routinee_internal.checked_planner_day(p_week);
  week_start timestamptz := week_value::timestamp at time zone zone;
  week_end timestamptz := (week_value + 7)::timestamp at time zone zone;
begin
  if extract(isodow from week_value) <> 1 then
    raise exception 'Choose a Monday to start the review week.' using errcode = '22023';
  end if;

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
      where g.user_id = account_id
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

revoke all on all functions in schema routinee_internal from public, anon, authenticated;
revoke all on function public.daily_priorities(date, text), public.set_daily_priority(date, text, uuid, boolean),
  public.move_task(uuid, date, date, text), public.weekly_review(date, text) from public, anon, authenticated;
grant execute on function public.daily_priorities(date, text), public.set_daily_priority(date, text, uuid, boolean),
  public.move_task(uuid, date, date, text), public.weekly_review(date, text) to authenticated;
