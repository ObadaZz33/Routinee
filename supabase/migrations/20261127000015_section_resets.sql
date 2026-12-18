-- Receipts make a lost-response retry safe even after the account adds new data.
create table routinee_internal.section_reset_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  section text not null,
  reset_at timestamptz not null,
  primary key (user_id, request_id)
);
create index section_review_resets on routinee_internal.section_reset_receipts (user_id, reset_at desc)
  where section = 'review';
alter table routinee_internal.section_reset_receipts enable row level security;
revoke all on routinee_internal.section_reset_receipts from public, anon, authenticated, service_role;

-- Routine and habit saves upsert client-generated IDs. Keep only the IDs of
-- cleared records so a delayed edit or save cannot recreate them.
create table routinee_internal.section_reset_retired (
  collection text not null,
  record_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (collection, record_id)
);
create index section_reset_retired_by_user on routinee_internal.section_reset_retired (user_id);
alter table routinee_internal.section_reset_retired enable row level security;
revoke all on routinee_internal.section_reset_retired from public, anon, authenticated, service_role;

create function routinee_internal.reject_reset_record() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from routinee_internal.section_reset_retired
    where collection = tg_table_name and record_id = new.id) then
    raise exception 'This record was cleared. Start a new one.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function routinee_internal.reject_reset_record() from public, anon, authenticated, service_role;

create trigger reject_reset_routine before insert on routinee_internal.routine_templates
  for each row execute function routinee_internal.reject_reset_record();
create trigger reject_reset_habit before insert on routinee_internal.habits
  for each row execute function routinee_internal.reject_reset_record();

-- A reset removes the template, not the already-copied tasks or the receipt
-- used by the existing retry flow.
alter table routinee_internal.routine_applications
  alter column template_id drop not null,
  drop constraint routine_applications_template_id_fkey,
  add constraint routine_applications_template_id_fkey
    foreign key (template_id) references routinee_internal.routine_templates(id) on delete set null;

create function public.reset_section(p_section text, p_request uuid, p_expected_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  previous_section text;
  reset_time timestamptz;
  chat_id uuid;
begin
  if p_expected_user is distinct from account_id then
    raise exception 'Your account changed. Refresh and try again.' using errcode = '42501';
  end if;
  if p_request is null or p_section is null
    or p_section not in ('tasks', 'calendar', 'goals', 'routines', 'habits', 'focus', 'chats', 'review') then
    raise exception 'Choose a valid section to reset.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('routinee.section_reset:' || account_id::text, 0));
  select r.section into previous_section from routinee_internal.section_reset_receipts r
    where r.user_id = account_id and r.request_id = p_request;
  if found then
    if previous_section <> p_section then
      raise exception 'This reset request belongs to a different section.' using errcode = '22023';
    end if;
    return;
  end if;
  reset_time := clock_timestamp();

  case p_section
    when 'tasks', 'calendar' then
      -- Follow the existing delete-item behavior for completion credit and
      -- reminders. Lock series in the same order as the calendar expander.
      with selected as materialized (
        select id from public.item_series
        where user_id = account_id and deleted_at is null and (p_section = 'calendar' or kind = 'task')
        order by id for update
      )
      update public.item_series item set deleted_at = reset_time
        from selected where item.id = selected.id;

      -- A fresh snapshot includes occurrences expanded while waiting on locks.
      update public.occurrences occurrence set deleted_at = reset_time
        from public.item_series item
        where occurrence.series_id = item.id and occurrence.user_id = account_id
          and item.user_id = account_id and item.deleted_at is not null
          and occurrence.deleted_at is null and (p_section = 'calendar' or item.kind = 'task');
    when 'goals' then
      -- Existing task edits lock series first. Completion locks occurrences
      -- before their credited goals. Follow that order before the FK unlinks.
      perform id from public.item_series where user_id = account_id order by id for update;
      perform id from public.occurrences where user_id = account_id
        and (goal_id is not null or credited_goal_id is not null) order by id for update;
      update public.item_series set goal_id = null, goal_amount = null
        where user_id = account_id and goal_id is not null;
      update public.occurrences
        set goal_id = null, goal_amount = null, credited_goal_id = null, credited_amount = null
        where user_id = account_id and (goal_id is not null or credited_goal_id is not null);
      delete from public.goals where user_id = account_id;
    when 'routines' then
      perform routinee_internal.routines_guard(p_expected_user);
      with cleared as (delete from routinee_internal.routine_templates where user_id = account_id returning id)
      insert into routinee_internal.section_reset_retired (collection, record_id, user_id)
        select 'routine_templates', id, account_id from cleared;
    when 'habits' then
      perform routinee_internal.routines_guard(p_expected_user);
      with cleared as (delete from routinee_internal.habits where user_id = account_id returning id)
      insert into routinee_internal.section_reset_retired (collection, record_id, user_id)
        select 'habits', id, account_id from cleared;
    when 'focus' then
      perform pg_advisory_xact_lock(hashtextextended('routinee.focus:' || account_id::text, 0));
      delete from routinee_internal.focus_sessions where user_id = account_id;
    when 'chats' then
      perform routinee_internal.lock_coach_chat(account_id);
      for chat_id in select id from routinee_internal.coach_conversations
        where user_id = account_id and deleted_at is null
      loop
        perform public.coach_chat_delete(chat_id, account_id);
      end loop;
    when 'review' then
      -- The reset time becomes the review's new starting point. Task and
      -- goal histories still support the planner and earned credit.
      null;
  end case;

  insert into routinee_internal.section_reset_receipts (user_id, request_id, section, reset_at)
    values (account_id, p_request, p_section, reset_time);
end;
$$;

revoke all on function public.reset_section(text, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.reset_section(text, uuid, uuid) to authenticated;

create or replace function public.weekly_review(p_week date, p_timezone text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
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
