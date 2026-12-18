-- Private reusable routines, versioned daily habits, and actual focus by task.
-- No habit/template data contributes to boards or points.
create table routinee_internal.routine_templates (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  tasks jsonb not null,
  archived boolean not null default false,
  updated_at timestamptz not null default clock_timestamp()
);
create index routine_templates_owner on routinee_internal.routine_templates(user_id, archived);
create table routinee_internal.routine_applications (
  request_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  template_id uuid not null references routinee_internal.routine_templates(id),
  payload_hash text not null,
  created_ids uuid[] not null check (cardinality(created_ids) between 1 and 12),
  applied_at timestamptz not null default clock_timestamp()
);
create table routinee_internal.habits (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  timezone text not null,
  archived boolean not null default false,
  updated_at timestamptz not null default clock_timestamp()
);
create index habits_owner on routinee_internal.habits(user_id, archived);
create table routinee_internal.habit_versions (
  habit_id uuid not null references routinee_internal.habits(id) on delete cascade,
  effective_day date not null,
  title text not null,
  target numeric not null check (target > 0 and target <= 1000000000),
  unit text not null check (unit in ('checkoff', 'pages', 'min')),
  weekdays integer[] not null,
  archived boolean not null default false,
  primary key (habit_id, effective_day)
);
create table routinee_internal.habit_logs (
  habit_id uuid not null references routinee_internal.habits(id) on delete cascade,
  day date not null,
  value numeric not null check (value >= 0 and value <= 1000000000),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (habit_id, day)
);
alter table routinee_internal.routine_templates enable row level security;
alter table routinee_internal.routine_applications enable row level security;
alter table routinee_internal.habits enable row level security;
alter table routinee_internal.habit_versions enable row level security;
alter table routinee_internal.habit_logs enable row level security;
revoke all on routinee_internal.routine_templates, routinee_internal.routine_applications,
  routinee_internal.habits, routinee_internal.habit_versions, routinee_internal.habit_logs
  from public, anon, authenticated, service_role;

create function routinee_internal.routines_guard(p_expected_user uuid) returns uuid
language plpgsql set search_path = '' as $$
declare account_id uuid := routinee_internal.require_user();
begin
  if p_expected_user is null or p_expected_user <> account_id then
    raise exception 'Your account changed. Refresh and try again.' using errcode = '42501';
  end if;
  -- One stable account lock serializes count limits, saves, archive and logging.
  perform pg_advisory_xact_lock(hashtextextended('routinee.routines_habits:' || account_id::text, 0));
  return account_id;
end;
$$;

create function routinee_internal.checked_routine_tasks(p_tasks jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare entry jsonb; normalized jsonb := '[]'; title text;
begin
  if jsonb_typeof(p_tasks) is distinct from 'array' then
    raise exception 'Choose between one and twelve valid tasks.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_tasks) not between 1 and 12 or octet_length(p_tasks::text) > 70000 then
    raise exception 'Choose between one and twelve valid tasks.' using errcode = '22023';
  end if;
  for entry in select value from jsonb_array_elements(p_tasks) loop
    title := btrim(entry->>'title');
    if jsonb_typeof(entry) is distinct from 'object'
      or jsonb_typeof(entry->'title') is distinct from 'string'
      or coalesce(char_length(title), 0) not between 1 and 160
      or char_length(entry->>'title') > 160 or title ~ '[[:cntrl:]]'
      or jsonb_typeof(entry->'end_time') is distinct from 'string'
      or (entry->>'end_time') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or (entry ? 'notes' and jsonb_typeof(entry->'notes') not in ('string', 'null'))
      or char_length(coalesce(entry->>'notes', '')) > 5000
      or (entry ? 'reminder' and jsonb_typeof(entry->'reminder') not in ('number', 'null'))
      or (entry->>'reminder' is not null and (entry->>'reminder') !~ '^[0-9]{1,5}$')
      or (entry - array['title', 'end_time', 'notes', 'reminder']::text[]) <> '{}'::jsonb then
      raise exception 'Check every task title, deadline, notes and reminder.' using errcode = '22023';
    end if;
    if (entry->>'reminder')::integer > 10080 then
      raise exception 'Choose a reminder up to one week before the deadline.' using errcode = '22023';
    end if;
    normalized := normalized || jsonb_build_array(jsonb_build_object('title', title,
      'end_time', entry->>'end_time', 'notes', btrim(coalesce(entry->>'notes', '')),
      'reminder', (entry->>'reminder')::integer));
  end loop;
  return normalized;
end;
$$;

create function public.routine_templates(p_archived boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare account_id uuid := routinee_internal.require_user();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'tasks', tasks,
    'archived', archived, 'updated_at', updated_at) order by updated_at desc, id)
    from routinee_internal.routine_templates where user_id = account_id and archived = coalesce(p_archived, false)), '[]'::jsonb);
end;
$$;

create function public.routine_template_save(p_id uuid, p_name text, p_tasks jsonb, p_expected_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.routines_guard(p_expected_user);
  previous routinee_internal.routine_templates;
  checked_tasks jsonb := routinee_internal.checked_routine_tasks(p_tasks);
begin
  if p_id is null or coalesce(char_length(btrim(p_name)), 0) not between 1 and 100
    or char_length(p_name) > 100 or p_name ~ '[[:cntrl:]]' then
    raise exception 'Enter a routine name of 1 to 100 characters.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('routinee.private_id:' || p_id::text, 0));
  select * into previous from routinee_internal.routine_templates where id = p_id for update;
  if found and previous.user_id <> account_id then
    raise exception 'Routine unavailable.' using errcode = '42501';
  end if;
  if previous.id is null and (select count(*) from routinee_internal.routine_templates where user_id = account_id and not archived) >= 50 then
    raise exception 'Archive a routine before adding another. The limit is 50 active routines.' using errcode = '22023';
  end if;
  insert into routinee_internal.routine_templates(id, user_id, name, tasks)
    values(p_id, account_id, btrim(p_name), checked_tasks)
    on conflict(id) do update set name = excluded.name, tasks = excluded.tasks, updated_at = clock_timestamp()
    returning * into previous;
  return jsonb_build_object('id', previous.id, 'name', previous.name, 'tasks', previous.tasks,
    'archived', previous.archived, 'updated_at', previous.updated_at);
end;
$$;

create function public.routine_template_archive(p_id uuid, p_archived boolean, p_expected_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare account_id uuid := routinee_internal.routines_guard(p_expected_user); previous routinee_internal.routine_templates;
begin
  select * into previous from routinee_internal.routine_templates where id = p_id and user_id = account_id for update;
  if not found then raise exception 'Routine unavailable.' using errcode = '42501'; end if;
  if p_archived is null then raise exception 'Choose archive or restore.' using errcode = '22023'; end if;
  if previous.archived and not p_archived and (select count(*) from routinee_internal.routine_templates where user_id = account_id and not archived) >= 50 then
    raise exception 'Archive a routine before restoring another. The limit is 50 active routines.' using errcode = '22023';
  end if;
  update routinee_internal.routine_templates set archived = p_archived, updated_at = clock_timestamp() where id = p_id;
end;
$$;

create function public.routine_template_apply(p_request uuid, p_template uuid, p_day date, p_timezone text, p_tasks jsonb, p_expected_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.routines_guard(p_expected_user);
  zone text := routinee_internal.checked_timezone(p_timezone);
  checked_tasks jsonb := routinee_internal.checked_routine_tasks(p_tasks);
  digest text;
  previous routinee_internal.routine_applications;
  created uuid[] := '{}';
  entry jsonb;
begin
  if p_request is null or p_template is null or p_day is null or p_day < date '1900-01-01'
    or p_day > ((clock_timestamp() at time zone zone)::date + interval '1 year')::date then
    raise exception 'Choose a day no more than one year ahead.' using errcode = '22023';
  end if;
  digest := encode(sha256(convert_to(jsonb_build_object('template', p_template, 'day', p_day,
    'timezone', zone, 'tasks', p_tasks)::text, 'UTF8')), 'hex');
  perform pg_advisory_xact_lock(hashtextextended('routinee.routine_request:' || p_request::text, 0));
  select * into previous from routinee_internal.routine_applications where request_id = p_request for update;
  if found then
    if previous.user_id <> account_id then raise exception 'This routine application belongs to a different account.' using errcode = '42501'; end if;
    if previous.payload_hash <> digest then raise exception 'This routine has already been applied with different tasks.' using errcode = '22023'; end if;
    return jsonb_build_object('created_ids', previous.created_ids, 'count', cardinality(previous.created_ids), 'already_applied', true);
  end if;
  if not exists(select 1 from routinee_internal.routine_templates where id = p_template and user_id = account_id and not archived) then
    raise exception 'Routine unavailable.' using errcode = '42501';
  end if;
  -- save_item owns occurrence creation and all existing reminder triggers.
  -- A failure rolls back the complete batch and its retry receipt together.
  for entry in select value from jsonb_array_elements(checked_tasks) loop
    created := array_append(created, public.save_item(null, 'series', jsonb_build_object(
      'kind', 'task', 'title', entry->>'title', 'date', p_day, 'timezone', zone,
      'start_time', null, 'end_time', entry->>'end_time', 'notes', entry->>'notes', 'location', '', 'category', '',
      'reminder', entry->'reminder', 'repeat', 'none', 'weekdays', '[]'::jsonb, 'repeat_until', null, 'goal_id', null, 'goal_amount', null)));
  end loop;
  insert into routinee_internal.routine_applications(request_id, user_id, template_id, payload_hash, created_ids)
    values(p_request, account_id, p_template, digest, created);
  return jsonb_build_object('created_ids', created, 'count', cardinality(created), 'already_applied', false);
end;
$$;

create function public.habit_save(p_id uuid, p_data jsonb, p_expected_user uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.routines_guard(p_expected_user);
  previous routinee_internal.habits;
  zone text;
  title text := btrim(p_data->>'title');
  target numeric;
  unit text := p_data->>'unit';
  weekdays integer[];
  today date;
begin
  if p_id is null or jsonb_typeof(p_data) is distinct from 'object'
    or jsonb_typeof(p_data->'title') is distinct from 'string'
    or coalesce(char_length(title), 0) not between 1 and 160 or char_length(p_data->>'title') > 160 or title ~ '[[:cntrl:]]'
    or jsonb_typeof(p_data->'target') is distinct from 'number'
    or unit is null or unit not in ('checkoff', 'pages', 'min')
    or jsonb_typeof(p_data->'weekdays') is distinct from 'array'
    or (p_data - array['title', 'target', 'unit', 'weekdays', 'timezone']::text[]) <> '{}'::jsonb then
    raise exception 'Check the habit title, target, unit and days.' using errcode = '22023';
  end if;
  target := (p_data->>'target')::numeric;
  if target <= 0 or target > 1000000000 or (unit = 'checkoff' and target <> 1)
    or jsonb_array_length(p_data->'weekdays') > 7
    or exists(select 1 from jsonb_array_elements(p_data->'weekdays') d where jsonb_typeof(d) <> 'number' or d::text !~ '^[1-7]$') then
    raise exception 'Choose a positive target and valid weekdays.' using errcode = '22023';
  end if;
  select coalesce(array_agg(d::integer order by d::integer), '{}'::integer[]) into weekdays from jsonb_array_elements_text(p_data->'weekdays') d;
  if cardinality(weekdays) <> (select count(distinct d) from unnest(weekdays) d) then
    raise exception 'Choose each weekday once.' using errcode = '22023';
  end if;
  zone := routinee_internal.checked_timezone(p_data->>'timezone');
  perform pg_advisory_xact_lock(hashtextextended('routinee.private_id:' || p_id::text, 0));
  select * into previous from routinee_internal.habits where id = p_id for update;
  if found and previous.user_id <> account_id then raise exception 'Habit unavailable.' using errcode = '42501'; end if;
  if previous.archived then
    raise exception 'Restore the habit before editing it.' using errcode = '22023';
  end if;
  if previous.id is not null and previous.timezone <> zone then
    raise exception 'Keep the saved habit timezone. Create a new habit for a different timezone.' using errcode = '22023';
  end if;
  if previous.id is not null and (select v.unit from routinee_internal.habit_versions v
    where v.habit_id = p_id order by v.effective_day limit 1) <> (p_data->>'unit') then
    raise exception 'Keep the saved habit unit. Create a new habit for a different unit.' using errcode = '22023';
  end if;
  if previous.id is null and (select count(*) from routinee_internal.habits where user_id = account_id and not archived) >= 50 then
    raise exception 'Archive a habit before adding another. The limit is 50 active habits.' using errcode = '22023';
  end if;
  today := (clock_timestamp() at time zone zone)::date;
  insert into routinee_internal.habits(id, user_id, timezone) values(p_id, account_id, zone)
    on conflict(id) do update set updated_at = clock_timestamp();
  -- Edits start today; earlier definitions and logs remain unchanged. Repeated
  -- edits on the same local day intentionally replace that day's definition.
  insert into routinee_internal.habit_versions(habit_id, effective_day, title, target, unit, weekdays, archived)
    values(p_id, today, title, target, unit, weekdays, coalesce(previous.archived, false))
    on conflict(habit_id, effective_day) do update set title = excluded.title, target = excluded.target,
      unit = excluded.unit, weekdays = excluded.weekdays;
  return p_id;
end;
$$;

create function public.habit_log(p_id uuid, p_day date, p_value numeric, p_expected_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.routines_guard(p_expected_user);
  habit routinee_internal.habits;
  definition routinee_internal.habit_versions;
  today date;
begin
  select * into habit from routinee_internal.habits where id = p_id and user_id = account_id for update;
  if not found then raise exception 'Habit unavailable.' using errcode = '42501'; end if;
  today := (clock_timestamp() at time zone habit.timezone)::date;
  if p_day is null or p_day < today - 27 or p_day > today or p_value is null or p_value < 0 or p_value > 1000000000 then
    raise exception 'Enter an absolute value for one of the last 28 local days.' using errcode = '22023';
  end if;
  select * into definition from routinee_internal.habit_versions
    where habit_id = p_id and effective_day <= p_day order by effective_day desc limit 1;
  if not found or definition.archived or habit.archived
    or (cardinality(definition.weekdays) > 0 and not extract(isodow from p_day)::integer = any(definition.weekdays))
    or (definition.unit = 'checkoff' and p_value not in (0, 1)) then
    raise exception 'Choose a scheduled day for this active habit.' using errcode = '22023';
  end if;
  insert into routinee_internal.habit_logs(habit_id, day, value) values(p_id, p_day, p_value)
    on conflict(habit_id, day) do update set value = excluded.value, updated_at = clock_timestamp();
end;
$$;

create function public.habit_archive(p_id uuid, p_archived boolean, p_expected_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.routines_guard(p_expected_user);
  habit routinee_internal.habits;
  definition routinee_internal.habit_versions;
  today date;
  transition_day date;
begin
  select * into habit from routinee_internal.habits where id = p_id and user_id = account_id for update;
  if not found then raise exception 'Habit unavailable.' using errcode = '42501'; end if;
  if p_archived is null then raise exception 'Choose archive or restore.' using errcode = '22023'; end if;
  if habit.archived = p_archived then return; end if;
  if habit.archived and not p_archived and (select count(*) from routinee_internal.habits where user_id = account_id and not archived) >= 50 then
    raise exception 'Archive a habit before restoring another. The limit is 50 active habits.' using errcode = '22023';
  end if;
  today := (clock_timestamp() at time zone habit.timezone)::date;
  select * into definition from routinee_internal.habit_versions where habit_id = p_id and effective_day <= today order by effective_day desc limit 1;
  -- Hide the habit immediately, but preserve the entire archive day's record.
  -- Future days become rest days. A same-day restore cancels that future marker.
  transition_day := case when p_archived then today + 1 else today end;
  delete from routinee_internal.habit_versions where habit_id = p_id and effective_day > today;
  insert into routinee_internal.habit_versions(habit_id, effective_day, title, target, unit, weekdays, archived)
    values(p_id, transition_day, definition.title, definition.target, definition.unit, definition.weekdays, p_archived)
    on conflict(habit_id, effective_day) do update set archived = excluded.archived;
  update routinee_internal.habits set archived = p_archived, updated_at = clock_timestamp() where id = p_id;
end;
$$;

create function routinee_internal.habit_snapshot(p_habit routinee_internal.habits, p_now timestamptz) returns jsonb
language plpgsql set search_path = '' as $$
declare
  today date := (p_now at time zone p_habit.timezone)::date;
  first_day date;
  definition routinee_internal.habit_versions;
  progress jsonb;
  current_day jsonb;
  streak bigint;
begin
  select min(effective_day) into first_day from routinee_internal.habit_versions where habit_id = p_habit.id;
  select * into definition from routinee_internal.habit_versions where habit_id = p_habit.id and effective_day <= today order by effective_day desc limit 1;
  with days as (select today - n as day from generate_series(0, 27) n), history as (
    select days.day, coalesce(log.value, 0) as value, coalesce(v.target, definition.target) as target,
      coalesce(v.unit, definition.unit) as unit,
      (v.habit_id is not null and not v.archived and (cardinality(v.weekdays) = 0 or extract(isodow from days.day)::integer = any(v.weekdays))) as scheduled
    from days left join lateral(select * from routinee_internal.habit_versions where habit_id = p_habit.id and effective_day <= days.day order by effective_day desc limit 1) v on true
    left join routinee_internal.habit_logs log on log.habit_id = p_habit.id and log.day = days.day
  ) select jsonb_agg(jsonb_build_object('day', day, 'value', value, 'target', target, 'unit', unit,
      'scheduled', scheduled, 'complete', scheduled and value >= target) order by day) into progress from history;
  select value into current_day from jsonb_array_elements(progress) where value->>'day' = today::text;
  -- Scan actual planned days throughout the lifetime, not only the visible 28.
  -- An unfinished today is still open, and does not erase yesterday's streak.
  with days as (select first_day + n as day from generate_series(0, today - first_day) n), history as (
    select days.day, coalesce(log.value, 0) >= v.target as complete,
      not v.archived and (cardinality(v.weekdays) = 0 or extract(isodow from days.day)::integer = any(v.weekdays)) as scheduled
    from days join lateral(select * from routinee_internal.habit_versions where habit_id = p_habit.id and effective_day <= days.day order by effective_day desc limit 1) v on true
    left join routinee_internal.habit_logs log on log.habit_id = p_habit.id and log.day = days.day
  ) select count(*) filter(where scheduled and complete and day > coalesce((select max(day) from history where scheduled and not complete and day < today), first_day - 1)) into streak from history;
  return jsonb_build_object('id', p_habit.id, 'title', definition.title, 'target', definition.target, 'unit', definition.unit,
    'weekdays', definition.weekdays, 'timezone', p_habit.timezone, 'archived', p_habit.archived,
    'today', current_day, 'streak', streak, 'history', progress);
end;
$$;

create function public.habits_overview(p_archived boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare account_id uuid := routinee_internal.require_user(); server_now timestamptz := clock_timestamp();
begin
  return jsonb_build_object('server_now', server_now, 'habits', coalesce((select jsonb_agg(
    routinee_internal.habit_snapshot(h, server_now) order by h.updated_at, h.id)
    from routinee_internal.habits h where h.user_id = account_id and h.archived = coalesce(p_archived, false)), '[]'::jsonb));
end;
$$;

create function public.focus_task_totals(p_from date, p_to date, p_timezone text)
returns table(task_id uuid, task_title text, focused_seconds bigint)
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  zone text := routinee_internal.checked_timezone(p_timezone);
  server_now timestamptz;
  range_start timestamptz;
  range_end timestamptz;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366
    or p_from < date '1900-01-01' or p_to > date '9999-12-24' then
    raise exception 'Choose a focus range of up to one year.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('routinee.focus:' || account_id::text, 0));
  server_now := clock_timestamp();
  perform routinee_internal.settle_focus(account_id, server_now);
  range_start := p_from::timestamp at time zone zone;
  range_end := least((p_to + 1)::timestamp at time zone zone, server_now);
  return query with intervals as (
    select s.task_id, s.task_title, segment.started_at, segment.ended_at
      from routinee_internal.focus_segments segment join routinee_internal.focus_sessions s on s.id = segment.session_id
      where s.user_id = account_id and segment.ended_at > range_start and segment.started_at < range_end
    union all
    select s.task_id, s.task_title, s.resumed_at,
      least(server_now, s.resumed_at + (s.target_seconds - s.focused_seconds) * interval '1 second')
      from routinee_internal.focus_sessions s where s.user_id = account_id and s.state = 'running' and s.resumed_at < range_end
  ), owned as (
    select i.task_id, coalesce(o.title, i.task_title) as title,
      greatest(0, extract(epoch from least(i.ended_at, range_end) - greatest(i.started_at, range_start))) as seconds
    from intervals i left join public.occurrences o on o.id = i.task_id and o.user_id = account_id and o.deleted_at is null and not o.is_excluded
  ) select owned.task_id, owned.title, floor(sum(owned.seconds))::bigint from owned
    group by owned.task_id, owned.title having sum(owned.seconds) >= 1
    order by floor(sum(owned.seconds)) desc, owned.task_id;
end;
$$;

revoke all on function routinee_internal.routines_guard(uuid), routinee_internal.checked_routine_tasks(jsonb),
  routinee_internal.habit_snapshot(routinee_internal.habits, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.routine_templates(boolean), public.routine_template_save(uuid, text, jsonb, uuid),
  public.routine_template_archive(uuid, boolean, uuid), public.routine_template_apply(uuid, uuid, date, text, jsonb, uuid),
  public.habit_save(uuid, jsonb, uuid), public.habit_log(uuid, date, numeric, uuid), public.habit_archive(uuid, boolean, uuid),
  public.habits_overview(boolean), public.focus_task_totals(date, date, text) from public, anon, authenticated, service_role;
grant execute on function public.routine_templates(boolean), public.routine_template_save(uuid, text, jsonb, uuid),
  public.routine_template_archive(uuid, boolean, uuid), public.routine_template_apply(uuid, uuid, date, text, jsonb, uuid),
  public.habit_save(uuid, jsonb, uuid), public.habit_log(uuid, date, numeric, uuid), public.habit_archive(uuid, boolean, uuid),
  public.habits_overview(boolean), public.focus_task_totals(date, date, text) to authenticated;
