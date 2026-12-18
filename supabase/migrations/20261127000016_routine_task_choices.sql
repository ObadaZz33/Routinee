-- Search the member's saved tasks independently of the open calendar window.
create function public.routine_task_choices(
  p_search text, p_timezone text, p_before_end timestamptz, p_before_id uuid, p_expected_user uuid
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  zone text := routinee_internal.checked_timezone(p_timezone);
  phrase text := lower(btrim(coalesce(p_search, '')));
begin
  if p_expected_user is distinct from account_id then
    raise exception 'Your account changed. Refresh and try again.' using errcode = '42501';
  end if;
  if char_length(phrase) > 160 or (p_before_end is null) <> (p_before_id is null) then
    raise exception 'Choose a valid task search.' using errcode = '22023';
  end if;

  return (
    with matching as (
      select o.id, o.series_id, o.title, o.ends_at, o.notes, o.reminder,
        to_char(o.ends_at at time zone zone, 'HH24:MI') as end_time
      from public.occurrences o
      join public.item_series s on s.id = o.series_id and s.user_id = account_id and s.deleted_at is null
      where o.user_id = account_id and o.kind = 'task' and o.deleted_at is null and not o.is_excluded
        and (phrase = '' or strpos(lower(o.title), phrase) > 0)
    ), candidates as (
      -- Collapse repeated occurrences with the same details in the picker timezone.
      select distinct on (series_id, title, end_time, notes, reminder)
        id, title, ends_at, end_time, notes, reminder
      from matching
      order by series_id, title, end_time, notes, reminder, ends_at desc, id desc
    ), page as (
      select * from candidates
      where p_before_end is null or (ends_at, id) < (p_before_end, p_before_id)
      order by ends_at desc, id desc
      limit 26
    )
    select jsonb_build_object(
      'tasks', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', task.id, 'title', task.title, 'ends_at', task.ends_at,
          'date', (task.ends_at at time zone zone)::date,
          'end_time', task.end_time,
          'notes', task.notes, 'reminder', task.reminder
        ) order by task.ends_at desc, task.id desc)
        from (select * from page order by ends_at desc, id desc limit 25) task
      ), '[]'::jsonb),
      'has_more', (select count(*) > 25 from page)
    )
  );
end;
$$;

revoke all on function public.routine_task_choices(text, text, timestamptz, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.routine_task_choices(text, text, timestamptz, uuid, uuid) to authenticated;
