-- Multiple task selection uses the existing routine payload size boundary.
create or replace function routinee_internal.checked_routine_tasks(p_tasks jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare entry jsonb; normalized jsonb := '[]'; title text;
begin
  if jsonb_typeof(p_tasks) is distinct from 'array' then
    raise exception 'Choose at least one valid task.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_tasks) < 1 or octet_length(p_tasks::text) > 70000 then
    raise exception 'Choose at least one valid task.' using errcode = '22023';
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

alter table routinee_internal.routine_applications
  drop constraint routine_applications_created_ids_check,
  add constraint routine_applications_created_ids_check check (cardinality(created_ids) >= 1);
