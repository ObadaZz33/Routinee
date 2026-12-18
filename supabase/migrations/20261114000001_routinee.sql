-- Routinee's private planner data and transactional browser API.
create schema routinee_internal;
revoke all on schema routinee_internal from public, anon, authenticated;

create table public.settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  timezone text not null,
  sound boolean not null default false
);

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  target numeric not null check (target > 0 and target <= 1000000000),
  unit text not null check (char_length(unit) between 1 and 40),
  manual_value numeric not null default 0,
  target_date date,
  created_at timestamptz not null default clock_timestamp()
);
create index goals_by_user on public.goals (user_id, created_at);

create table public.item_series (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('task', 'event')),
  title text not null check (char_length(title) between 1 and 160),
  anchor_date date not null,
  timezone text not null,
  start_time time without time zone,
  end_time time without time zone not null,
  notes text not null default '',
  location text not null default '',
  category text not null default '',
  reminder integer check (reminder between 0 and 10080),
  repeat text not null check (repeat in ('none', 'daily', 'weekly')),
  weekdays integer[] not null default '{}',
  repeat_until date,
  goal_id uuid references public.goals(id) on delete set null,
  goal_amount numeric check (goal_amount > 0 and goal_amount <= 1000000000),
  deleted_at timestamptz
);
create index series_by_user on public.item_series (user_id) where deleted_at is null;

create table public.occurrences (
  id uuid primary key default gen_random_uuid(),
  series_id uuid not null references public.item_series(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('task', 'event')),
  occurrence_date date not null,
  date date not null,
  title text not null,
  timezone text not null,
  start_time time without time zone,
  end_time time without time zone not null,
  starts_at timestamptz,
  ends_at timestamptz not null,
  notes text not null default '',
  location text not null default '',
  category text not null default '',
  reminder integer check (reminder between 0 and 10080),
  goal_id uuid references public.goals(id) on delete set null,
  goal_amount numeric check (goal_amount > 0 and goal_amount <= 1000000000),
  is_override boolean not null default false,
  is_excluded boolean not null default false,
  deleted_at timestamptz,
  completed_at timestamptz,
  earned_at timestamptz,
  credited_goal_id uuid references public.goals(id) on delete set null,
  credited_amount numeric check (credited_amount > 0 and credited_amount <= 1000000000),
  unique (series_id, occurrence_date)
);
create index occurrences_by_user_date on public.occurrences (user_id, date)
  where deleted_at is null and not is_excluded;
create index active_goal_credits on public.occurrences (credited_goal_id) where completed_at is not null;
create index active_points on public.occurrences (user_id, earned_at) where completed_at is not null;

create table public.boards (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  timezone text not null
);
create table public.board_members (
  board_id uuid not null references public.boards(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default clock_timestamp(),
  primary key (board_id, user_id)
);
create index memberships_by_user on public.board_members (user_id);
create table public.board_invites (
  board_id uuid primary key references public.boards(id) on delete cascade,
  token text not null unique check (char_length(token) = 64)
);

alter table public.settings enable row level security;
alter table public.goals enable row level security;
alter table public.item_series enable row level security;
alter table public.occurrences enable row level security;
alter table public.boards enable row level security;
alter table public.board_members enable row level security;
alter table public.board_invites enable row level security;

create policy read_own_settings on public.settings for select to authenticated
  using (user_id = (select auth.uid()));
create policy read_own_goals on public.goals for select to authenticated
  using (user_id = (select auth.uid()));
create policy read_own_series on public.item_series for select to authenticated
  using (user_id = (select auth.uid()));
create policy read_own_occurrences on public.occurrences for select to authenticated
  using (user_id = (select auth.uid()));
create policy read_own_membership on public.board_members for select to authenticated
  using (user_id = (select auth.uid()));
create policy read_joined_boards on public.boards for select to authenticated
  using (exists (select 1 from public.board_members m
    where m.board_id = boards.id and m.user_id = (select auth.uid())));
create policy owner_invite_capability on public.board_invites for select to authenticated
  using (exists (select 1 from public.boards b
    where b.id = board_invites.board_id and b.owner_id = (select auth.uid())));

revoke all on public.settings, public.goals, public.item_series, public.occurrences,
  public.boards, public.board_members, public.board_invites from public, anon, authenticated;
grant select on public.settings, public.goals, public.item_series, public.occurrences,
  public.board_members to authenticated;
grant select (id, name, timezone) on public.boards to authenticated;

create function routinee_internal.require_user() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  account_id uuid := auth.uid();
begin
  if account_id is null then
    raise exception 'Sign in to continue.' using errcode = '28000';
  end if;
  return account_id;
end;
$$;

create function routinee_internal.checked_timezone(zone text) returns text
language plpgsql stable set search_path = '' as $$
begin
  if zone is null or not exists (
    select from pg_catalog.pg_timezone_names where name = zone
  ) then
    raise exception 'Choose a valid time zone.' using errcode = '22023';
  end if;
  return zone;
end;
$$;

create function routinee_internal.repeats_on(
  repeat_rule text, days integer[], anchor date, until_date date, day date
) returns boolean
language sql immutable strict set search_path = '' as $$
  select day >= anchor and day <= until_date
    and (day = anchor and repeat_rule = 'none' or repeat_rule = 'daily'
      or repeat_rule = 'weekly' and extract(isodow from day)::integer = any(days));
$$;

create function routinee_internal.occurrence_end(
  item_kind text, day date, start_clock time, end_clock time, zone text
) returns timestamptz
language sql immutable set search_path = '' as $$
  with wall_times as (
    select day + start_clock as start_wall,
      day + end_clock + case when item_kind = 'event' and end_clock < start_clock
        then interval '1 day' else interval '0' end as end_wall
  ), resolved_times as (
    select start_wall at time zone zone as start_instant, end_wall at time zone zone as end_instant,
      end_wall - start_wall as wall_duration
    from wall_times
  )
  select case when item_kind = 'event' and end_instant <= start_instant
    then start_instant + wall_duration else end_instant end
  from resolved_times;
$$;

create function routinee_internal.expand_series(item public.item_series, from_date date, to_date date)
returns void language plpgsql set search_path = '' as $$
begin
  if item.deleted_at is not null or from_date > to_date then
    return;
  end if;

  insert into public.occurrences as o
    (series_id, user_id, kind, occurrence_date, date, title, timezone, start_time,
      end_time, starts_at, ends_at, notes, location, category, reminder, goal_id, goal_amount)
  select item.id, item.user_id, item.kind, dates.day, dates.day, item.title,
    item.timezone, item.start_time, item.end_time,
    (dates.day + item.start_time) at time zone item.timezone,
    routinee_internal.occurrence_end(item.kind, dates.day, item.start_time, item.end_time, item.timezone),
    item.notes, item.location, item.category, item.reminder, item.goal_id, item.goal_amount
  from (
    select from_date + n as day
    from pg_catalog.generate_series(
      greatest(0, item.anchor_date - from_date),
      least(to_date, coalesce(item.repeat_until, to_date), case when item.repeat = 'none'
        then item.anchor_date else to_date end) - from_date
    ) as steps(n)
  ) as dates
  where routinee_internal.repeats_on(item.repeat, item.weekdays, item.anchor_date,
    coalesce(item.repeat_until, 'infinity'::date), dates.day)
  on conflict (series_id, occurrence_date) do nothing;

end;
$$;

create function public.save_settings(p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  new_name text := btrim(p_data->>'display_name');
  new_zone text := routinee_internal.checked_timezone(p_data->>'timezone');
begin
  if new_name is null or char_length(new_name) not between 1 and 60 then
    raise exception 'Enter a display name of 1 to 60 characters.' using errcode = '22023';
  end if;

  insert into public.settings (user_id, display_name, timezone, sound)
  values (account_id, new_name, new_zone, coalesce((p_data->>'sound')::boolean, false))
  on conflict (user_id) do update
    set display_name = excluded.display_name, timezone = excluded.timezone, sound = excluded.sound;
end;
$$;

create function public.save_goal(p_id uuid, p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  new_title text := btrim(p_data->>'title');
  new_target numeric := (p_data->>'target')::numeric;
  new_unit text := btrim(p_data->>'unit');
  new_current numeric := coalesce((p_data->>'current')::numeric, 0);
  new_date date := nullif(p_data->>'target_date', '')::date;
  credits numeric;
begin
  if new_title is null or char_length(new_title) not between 1 and 160
    or new_unit is null or char_length(new_unit) not between 1 and 40
    or new_target is null or not (new_target > 0 and new_target <= 1000000000)
    or not (new_current between 0 and 1000000000) then
    raise exception 'Enter a goal title, target above zero, unit, and valid progress.' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.goals (user_id, title, target, unit, manual_value, target_date)
    values (account_id, new_title, new_target, new_unit, new_current, new_date)
    returning id into p_id;
  else
    perform 1 from public.goals where id = p_id and user_id = account_id for update;
    if not found then
      raise exception 'Goal unavailable.' using errcode = '42501';
    end if;

    select coalesce(sum(credited_amount), 0) into credits from public.occurrences
      where credited_goal_id = p_id and completed_at is not null;
    update public.goals set title = new_title, target = new_target, unit = new_unit,
      manual_value = new_current - credits, target_date = new_date where id = p_id;
  end if;

  return p_id;
end;
$$;

create function public.save_item(p_id uuid, p_scope text, p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  previous public.occurrences;
  conflicting public.occurrences;
  item public.item_series;
  new_kind text := p_data->>'kind';
  new_title text := btrim(p_data->>'title');
  new_date date := (p_data->>'date')::date;
  new_start time := nullif(p_data->>'start_time', '')::time;
  new_end time := nullif(p_data->>'end_time', '')::time;
  new_zone text := routinee_internal.checked_timezone(p_data->>'timezone');
  new_notes text := btrim(coalesce(p_data->>'notes', ''));
  new_location text := btrim(coalesce(p_data->>'location', ''));
  new_category text := btrim(coalesce(p_data->>'category', ''));
  new_reminder integer := case when p_data ? 'reminder'
    then nullif(p_data->>'reminder', '')::integer else 15 end;
  new_repeat text := coalesce(p_data->>'repeat', 'none');
  new_weekdays integer[];
  new_until date := nullif(p_data->>'repeat_until', '')::date;
  new_goal uuid := nullif(p_data->>'goal_id', '')::uuid;
  new_amount numeric := nullif(p_data->>'goal_amount', '')::numeric;
  new_anchor date;
  local_today date;
  affected_series uuid;
begin
  if new_kind is null or new_kind not in ('task', 'event')
    or new_title is null or char_length(new_title) not between 1 and 160
    or new_date is null or new_date not between date '1900-01-01' and date '9999-12-24'
    or new_end is null
    or new_kind = 'event' and (new_start is null or new_start = new_end)
    or new_kind = 'task' and new_start > new_end
    or new_start = time '24:00' or new_end = time '24:00'
    or char_length(new_notes) > 5000 or char_length(new_location) > 2000
    or char_length(new_category) > 60
    or new_reminder not between 0 and 10080
    or p_scope is null or p_scope not in ('one', 'series')
    or new_repeat not in ('none', 'daily', 'weekly') then
    raise exception 'Check the title, date, times, and reminder.' using errcode = '22023';
  end if;

  if new_kind = 'event' or new_goal is null then
    new_goal := null;
    new_amount := null;
  elsif new_amount is null or not (new_amount > 0 and new_amount <= 1000000000)
    or not exists (select 1 from public.goals where id = new_goal and user_id = account_id) then
    raise exception 'Choose one of your goals and enter a positive contribution.' using errcode = '22023';
  end if;

  local_today := (clock_timestamp() at time zone new_zone)::date;

  if p_id is not null then
    select series_id into affected_series from public.occurrences
      where id = p_id and user_id = account_id and deleted_at is null and not is_excluded;
    select * into item from public.item_series
      where id = affected_series and user_id = account_id and deleted_at is null for update;
    select * into previous from public.occurrences
      where id = p_id and user_id = account_id and deleted_at is null and not is_excluded for update;

    if item.id is null or previous.id is null or previous.kind <> new_kind then
      raise exception 'Item unavailable.' using errcode = '42501';
    end if;

    if item.repeat <> 'none' and p_scope = 'one' then
      update public.occurrences set
        date = new_date, title = new_title, timezone = new_zone,
        start_time = new_start, end_time = new_end,
        starts_at = (new_date + new_start) at time zone new_zone,
        ends_at = routinee_internal.occurrence_end(new_kind, new_date, new_start, new_end, new_zone),
        notes = new_notes, location = new_location, category = new_category,
        reminder = new_reminder, goal_id = new_goal, goal_amount = new_amount,
        is_override = true
      where id = p_id;
      return p_id;
    end if;
  end if;

  new_anchor := case when item.repeat <> 'none' and previous.date = new_date
    then item.anchor_date else new_date end;

  if new_repeat = 'weekly' then
    if jsonb_typeof(p_data->'weekdays') is distinct from 'array' then
      raise exception 'Choose at least one weekday.' using errcode = '22023';
    end if;
    select array_agg(distinct d::integer order by d::integer) into new_weekdays
      from jsonb_array_elements_text(p_data->'weekdays') as days(d);
    if new_weekdays is null or array_position(new_weekdays, null) is not null
      or not new_weekdays <@ array[1,2,3,4,5,6,7] then
      raise exception 'Choose at least one weekday.' using errcode = '22023';
    end if;
  else
    new_weekdays := array[]::integer[];
  end if;

  if new_repeat = 'none' then
    new_until := null;
    if item.repeat <> 'none' then
      new_anchor := new_date;
    end if;
  end if;
  if new_until < new_anchor or new_until > date '9999-12-24' then
    raise exception 'Choose an end date on or after the series begins.' using errcode = '22023';
  end if;
  if new_repeat = 'weekly' and new_until is not null
    and not exists (
      select 1 from generate_series(0, least(6, new_until - new_anchor)) as n
      where extract(isodow from new_anchor + n)::integer = any(new_weekdays)
    ) then
    raise exception 'The series end date must allow at least one occurrence.' using errcode = '22023';
  end if;

  if item.id is null then
    insert into public.item_series
      (user_id, kind, title, anchor_date, timezone, start_time, end_time, notes, location,
        category, reminder, repeat, weekdays, repeat_until, goal_id, goal_amount)
    values (account_id, new_kind, new_title, new_anchor, new_zone, new_start, new_end,
      new_notes, new_location, new_category, new_reminder, new_repeat, new_weekdays,
      new_until, new_goal, new_amount)
    returning * into item;
  else
    -- Keep the edited occurrence when converting to or from a standalone item.
    -- A tombstone on the target date owns the same unique series/date key.
    if (item.repeat = 'none' or new_repeat = 'none') and previous.occurrence_date <> new_anchor then
      select * into conflicting from public.occurrences
        where series_id = item.id and occurrence_date = new_anchor for update;
      if conflicting.earned_at is not null then
        raise exception 'Choose a different date. An occurrence on this date has earned points.'
          using errcode = '22023';
      end if;
      delete from public.occurrences where id = conflicting.id;
      update public.occurrences set occurrence_date = new_anchor where id = p_id;
    end if;
    update public.item_series set title = new_title, anchor_date = new_anchor, timezone = new_zone,
      start_time = new_start, end_time = new_end, notes = new_notes, location = new_location,
      category = new_category, reminder = new_reminder, repeat = new_repeat,
      weekdays = new_weekdays, repeat_until = new_until, goal_id = new_goal, goal_amount = new_amount
      where id = item.id returning * into item;

    update public.occurrences o set
      date = o.occurrence_date, title = item.title, timezone = item.timezone,
      start_time = item.start_time, end_time = item.end_time,
      starts_at = (o.occurrence_date + item.start_time) at time zone item.timezone,
      ends_at = routinee_internal.occurrence_end(item.kind, o.occurrence_date,
        item.start_time, item.end_time, item.timezone),
      notes = item.notes, location = item.location, category = item.category,
      reminder = item.reminder, goal_id = item.goal_id, goal_amount = item.goal_amount,
      is_override = false
      where o.series_id = item.id and o.deleted_at is null
        and (not o.is_override or new_repeat = 'none' and o.occurrence_date = new_anchor)
        and (o.completed_at is null or o.id = p_id);

    update public.occurrences o set is_excluded = not routinee_internal.repeats_on(
      item.repeat, item.weekdays, item.anchor_date, coalesce(item.repeat_until, 'infinity'::date),
      o.occurrence_date
    ) where o.series_id = item.id and o.deleted_at is null and o.completed_at is null;
  end if;

  -- Only materialize a small initial window. Paging the calendar and the reminder
  -- scheduler expand any other dates as needed.
  perform routinee_internal.expand_series(item, new_date, new_date + 7);
  perform routinee_internal.expand_series(item, local_today - 1, local_today + 8);
  return (
    select o.id from public.occurrences o where o.series_id = item.id and o.deleted_at is null
      and not o.is_excluded
    order by (o.id = p_id) desc nulls last, (o.date >= new_date) desc, abs(o.date - new_date)
    limit 1
  );
end;
$$;

create function public.delete_item(p_id uuid, p_scope text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  affected_series uuid;
  recurrence text;
  deleted_at_value timestamptz := clock_timestamp();
begin
  if p_scope is null or p_scope not in ('one', 'series') then
    raise exception 'Choose an occurrence or the entire series.' using errcode = '22023';
  end if;

  select series_id into affected_series from public.occurrences
    where id = p_id and user_id = account_id;
  select repeat into recurrence from public.item_series
    where id = affected_series and user_id = account_id for update;
  if not found then
    raise exception 'Item unavailable.' using errcode = '42501';
  end if;

  if p_scope = 'series' or recurrence = 'none' then
    update public.item_series set deleted_at = deleted_at_value
      where id = affected_series and deleted_at is null;
    update public.occurrences set deleted_at = deleted_at_value
      where series_id = affected_series and deleted_at is null;
  else
    update public.occurrences set deleted_at = deleted_at_value
      where id = p_id and deleted_at is null;
  end if;
end;
$$;

create function public.complete_task(p_id uuid, p_complete boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  task public.occurrences;
  score_time timestamptz;
begin
  if p_complete is null then
    raise exception 'Choose complete or undo.' using errcode = '22023';
  end if;

  select * into task from public.occurrences
    where id = p_id and user_id = account_id and kind = 'task'
      and deleted_at is null and not is_excluded for update;
  if not found then
    raise exception 'Task unavailable.' using errcode = '42501';
  end if;
  if p_complete = (task.completed_at is not null) then
    return;
  end if;

  if p_complete then
    perform 1 from public.goals where id = task.goal_id for update;
    score_time := clock_timestamp();
    update public.occurrences set completed_at = score_time,
      earned_at = coalesce(task.earned_at, score_time),
      credited_goal_id = task.goal_id, credited_amount = task.goal_amount
      where id = p_id;
  else
    perform 1 from public.goals where id = task.credited_goal_id for update;
    update public.occurrences set completed_at = null,
      credited_goal_id = null, credited_amount = null where id = p_id;
  end if;
end;
$$;

create function public.workspace(p_from date, p_to date) returns jsonb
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
      select jsonb_build_object('display_name', s.display_name, 'timezone', s.timezone, 'sound', s.sound)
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

create function public.board_create(p_name text, p_timezone text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  board_id_value uuid;
  clean_name text := btrim(p_name);
  clean_zone text := routinee_internal.checked_timezone(p_timezone);
begin
  if clean_name is null or char_length(clean_name) not between 1 and 100 then
    raise exception 'Enter a leaderboard name of 1 to 100 characters.' using errcode = '22023';
  end if;

  insert into public.boards (owner_id, name, timezone) values (account_id, clean_name, clean_zone)
    returning id into board_id_value;
  insert into public.board_members (board_id, user_id) values (board_id_value, account_id);
  insert into public.board_invites (board_id, token) values (
    board_id_value, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
  );
  return board_id_value;
end;
$$;

create function public.board_scores(p_board uuid, p_weekly boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  board_zone text;
  week_start_local timestamp;
  since_time timestamptz;
  until_time timestamptz;
begin
  select b.timezone into board_zone
  from public.boards b join public.board_members m on m.board_id = b.id
  where b.id = p_board and m.user_id = account_id;
  if not found then
    raise exception 'Join this leaderboard to view scores.' using errcode = '42501';
  end if;

  if p_weekly then
    week_start_local := date_trunc('week', clock_timestamp() at time zone board_zone);
    since_time := week_start_local at time zone board_zone;
    until_time := (week_start_local + interval '1 week') at time zone board_zone;
  end if;

  return coalesce((
    with scores as (
      select coalesce(s.display_name, case
        when jsonb_typeof(u.raw_user_meta_data->'display_name') = 'string'
          and char_length(btrim(u.raw_user_meta_data->>'display_name')) between 1 and 60
        then btrim(u.raw_user_meta_data->>'display_name')
      end, 'Member') as display_name,
        m.user_id = account_id as is_me,
        (
          select count(*) * 10 from public.occurrences o
          where o.user_id = m.user_id and o.completed_at is not null
            and o.earned_at >= m.joined_at
            and (since_time is null or o.earned_at >= since_time and o.earned_at < until_time)
        ) as score
      from public.board_members m
      join auth.users u on u.id = m.user_id
      left join public.settings s on s.user_id = m.user_id
      where m.board_id = p_board
    ), rankings as (
      select rank() over (order by score desc) as rank, display_name, score, is_me from scores
    )
    select jsonb_agg(to_jsonb(rankings) order by rank, display_name, is_me desc) from rankings
  ), '[]'::jsonb);
end;
$$;

create function public.board_invite(p_board uuid, p_action text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  new_token text;
begin
  perform 1 from public.boards where id = p_board and owner_id = account_id for update;
  if not found then
    raise exception 'Only the owner can manage this invite.' using errcode = '42501';
  end if;

  case p_action
    when 'get' then
      select token into new_token from public.board_invites where board_id = p_board;
    when 'revoke' then
      delete from public.board_invites where board_id = p_board;
    when 'regenerate' then
      new_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
      insert into public.board_invites (board_id, token) values (p_board, new_token)
        on conflict (board_id) do update set token = excluded.token;
    else
      raise exception 'Invalid invite action.' using errcode = '22023';
  end case;
  return new_token;
end;
$$;

create function public.invite_preview(p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', b.name)
  from public.board_invites i join public.boards b on b.id = i.board_id
  where i.token = p_token;
$$;

create function public.invite_join(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  board_id_value uuid;
begin
  select i.board_id into board_id_value from public.board_invites i where i.token = p_token;
  perform 1 from public.boards where id = board_id_value for share;
  -- Invite revocation and joining serialize on the board row.
  if not found or not exists (
    select 1 from public.board_invites where board_id = board_id_value and token = p_token
  ) then
    raise exception 'This invite is unavailable.' using errcode = '22023';
  end if;

  insert into public.board_members (board_id, user_id) values (board_id_value, account_id)
    on conflict (board_id, user_id) do nothing;
  return board_id_value;
end;
$$;

revoke all on all functions in schema routinee_internal from public, anon, authenticated;
revoke all on function
  public.save_settings(jsonb), public.save_goal(uuid, jsonb), public.save_item(uuid, text, jsonb),
  public.delete_item(uuid, text), public.complete_task(uuid, boolean), public.workspace(date, date),
  public.board_create(text, text), public.board_scores(uuid, boolean), public.board_invite(uuid, text),
  public.invite_preview(text), public.invite_join(text)
  from public, anon, authenticated;
grant execute on function
  public.save_settings(jsonb), public.save_goal(uuid, jsonb), public.save_item(uuid, text, jsonb),
  public.delete_item(uuid, text), public.complete_task(uuid, boolean), public.workspace(date, date),
  public.board_create(text, text), public.board_scores(uuid, boolean), public.board_invite(uuid, text),
  public.invite_join(text)
  to authenticated;
grant execute on function public.invite_preview(text) to anon, authenticated;
