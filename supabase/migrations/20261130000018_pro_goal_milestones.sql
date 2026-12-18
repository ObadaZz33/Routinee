-- Keep a stable starting point for each goal's weekly Pro checkpoints.
alter table public.goals add column milestone_started_on date;
alter table public.goals add column milestone_start_value numeric;

update public.goals g set
  milestone_started_on = (clock_timestamp() at time zone coalesce(s.timezone, 'UTC'))::date,
  milestone_start_value = greatest(0, g.manual_value + coalesce((
    select sum(o.credited_amount) from public.occurrences o
    where o.credited_goal_id = g.id and o.completed_at is not null
  ), 0))
from public.settings s where s.user_id = g.user_id;

update public.goals g set
  milestone_started_on = current_date,
  milestone_start_value = greatest(0, g.manual_value + coalesce((
    select sum(o.credited_amount) from public.occurrences o
    where o.credited_goal_id = g.id and o.completed_at is not null
  ), 0))
where g.milestone_started_on is null;

alter table public.goals alter column milestone_started_on set not null;
alter table public.goals alter column milestone_start_value set not null;

create or replace function public.save_goal(p_id uuid, p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  new_title text := btrim(p_data->>'title');
  new_target numeric := (p_data->>'target')::numeric;
  new_unit text := btrim(p_data->>'unit');
  new_current numeric := coalesce((p_data->>'current')::numeric, 0);
  new_date date := nullif(p_data->>'target_date', '')::date;
  local_today date := (clock_timestamp() at time zone coalesce((select timezone from public.settings where user_id = account_id), 'UTC'))::date;
  previous_goal public.goals;
  credits numeric;
  restart_plan boolean;
begin
  if new_title is null or char_length(new_title) not between 1 and 160
    or new_unit is null or char_length(new_unit) not between 1 and 40
    or new_target is null or not (new_target > 0 and new_target <= 1000000000)
    or not (new_current between 0 and 1000000000) then
    raise exception 'Enter a goal title, target above zero, unit, and valid progress.' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.goals (user_id, title, target, unit, manual_value, target_date,
      milestone_started_on, milestone_start_value)
    values (account_id, new_title, new_target, new_unit, new_current, new_date, local_today, new_current)
    returning id into p_id;
  else
    select * into previous_goal from public.goals where id = p_id and user_id = account_id for update;
    if previous_goal.id is null then
      raise exception 'Goal unavailable.' using errcode = '42501';
    end if;

    select coalesce(sum(credited_amount), 0) into credits from public.occurrences
      where credited_goal_id = p_id and completed_at is not null;
    restart_plan := previous_goal.target is distinct from new_target
      or previous_goal.target_date is distinct from new_date
      or previous_goal.unit is distinct from new_unit;
    update public.goals set title = new_title, target = new_target, unit = new_unit,
      manual_value = new_current - credits, target_date = new_date,
      milestone_started_on = case when restart_plan then local_today else previous_goal.milestone_started_on end,
      milestone_start_value = case when restart_plan then new_current else previous_goal.milestone_start_value end
    where id = p_id;
  end if;

  return p_id;
end;
$$;

create function public.goal_milestone_state()
returns table(goal_id uuid, started_on date, start_value numeric)
language plpgsql stable security definer set search_path = '' as $$
declare account_id uuid := routinee_internal.require_user();
begin
  if not exists (select 1 from routinee_internal.study_owners where user_id = account_id)
    and not exists (select 1 from routinee_internal.pro_memberships
      where user_id = account_id and pro_until > clock_timestamp()) then
    raise exception 'Pro plan required.' using errcode = '42501';
  end if;
  return query select g.id, g.milestone_started_on, g.milestone_start_value
    from public.goals g where g.user_id = account_id order by g.created_at, g.id;
end;
$$;

revoke all on function public.goal_milestone_state() from public, anon, authenticated, service_role;
grant execute on function public.goal_milestone_state() to authenticated;
