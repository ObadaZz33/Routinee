-- Saved conversations are account-private. Retired rows retain only identifiers
-- and timestamps; question text, its original digest and results are erased.
create table routinee_internal.coach_conversations (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  pinned boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz,
  check ((deleted_at is null and char_length(title) between 1 and 80)
    or (deleted_at is not null and title = '' and not pinned))
);
create index coach_chats_by_user on routinee_internal.coach_conversations (user_id, pinned desc, updated_at desc)
  where deleted_at is null;

create table routinee_internal.coach_conversation_turns (
  id uuid primary key,
  conversation_id uuid not null references routinee_internal.coach_conversations(id) on delete cascade,
  ordinal bigint generated always as identity unique,
  question text not null,
  question_hash text not null check (question_hash ~ '^[0-9a-f]{64}$'),
  retry_of uuid,
  state text not null check (state in ('pending', 'complete', 'failed')),
  result jsonb,
  created_at timestamptz not null default clock_timestamp(),
  retired_at timestamptz,
  check ((state = 'complete') = (result is not null)),
  check ((retired_at is null and char_length(question) between 1 and 1500)
    or (retired_at is not null and question = '' and question_hash = repeat('0', 64)
      and state = 'failed' and result is null))
);
create index coach_turns_by_chat on routinee_internal.coach_conversation_turns (conversation_id, ordinal)
  where retired_at is null;
create unique index coach_one_pending_per_chat on routinee_internal.coach_conversation_turns (conversation_id)
  where state = 'pending' and retired_at is null;

alter table routinee_internal.coach_conversations enable row level security;
alter table routinee_internal.coach_conversation_turns enable row level security;
revoke all on routinee_internal.coach_conversations, routinee_internal.coach_conversation_turns
  from public, anon, authenticated, service_role;
revoke all on sequence routinee_internal.coach_conversation_turns_ordinal_seq
  from public, anon, authenticated, service_role;

-- Account serialization protects the 50-chat cap and pending transitions. Global
-- chat/turn locks also bind client-generated UUIDs against cross-account races.
create function routinee_internal.lock_coach_chat(p_user uuid, p_chat uuid default null, p_turn uuid default null)
returns void language plpgsql set search_path = '' as $$
begin
  if p_user is null or not exists (select 1 from auth.users where id = p_user) then
    raise exception 'Account unavailable.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('routinee.chats.account:' || p_user::text, 0));
  if p_chat is not null then
    perform pg_advisory_xact_lock(hashtextextended('routinee.chats.chat:' || p_chat::text, 0));
  end if;
  if p_turn is not null then
    perform pg_advisory_xact_lock(hashtextextended('routinee.chats.turn:' || p_turn::text, 0));
  end if;
end;
$$;

create function routinee_internal.expire_coach_turns(p_user uuid, p_now timestamptz)
returns void language sql set search_path = '' as $$
  update routinee_internal.coach_conversation_turns t set state = 'failed'
  from routinee_internal.coach_conversations c
  where c.id = t.conversation_id and c.user_id = p_user and c.deleted_at is null
    and t.retired_at is null and t.state = 'pending' and t.created_at < p_now - interval '5 minutes';
$$;

create function routinee_internal.coach_turn_history(p_chat uuid, p_before bigint)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('role', message.role, 'content', message.content)
    order by recent.ordinal, message.position), '[]'::jsonb)
  from (select ordinal, question, result from routinee_internal.coach_conversation_turns
    where conversation_id = p_chat and retired_at is null and state = 'complete' and ordinal < p_before
    order by ordinal desc limit 3) recent
  cross join lateral (values ('user', recent.question, 0), ('assistant', recent.result->>'reply', 1)) message(role, content, position);
$$;

create function routinee_internal.coach_valid_day(p_day text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare parsed date;
begin
  if p_day is null or p_day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return false; end if;
  parsed := p_day::date;
  return parsed >= date '1900-01-01' and to_char(parsed, 'YYYY-MM-DD') = p_day;
exception when invalid_datetime_format or datetime_field_overflow then return false;
end;
$$;

-- Only the known public reply metadata is persisted; planner snapshots, input
-- history, credentials and arbitrary extra fields cannot enter the result.
create function routinee_internal.validate_coach_result(p_result jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  context_data jsonb;
  task jsonb;
  parsed_uuid uuid;
  reset_time timestamptz;
begin
  if jsonb_typeof(p_result) is distinct from 'object' or octet_length(p_result::text) > 32768 then
    raise exception 'Choose a valid saved reply up to 32 KiB.' using errcode = '22023';
  end if;
  context_data := p_result->'context';
  if jsonb_typeof(p_result->'reply') is distinct from 'string' or char_length(btrim(p_result->>'reply')) < 1
    or jsonb_typeof(p_result->'remaining') is distinct from 'number' or (p_result->>'remaining') !~ '^(0|[1-9]|10)$'
    or jsonb_typeof(p_result->'resets_at') is distinct from 'string' or char_length(p_result->>'resets_at') not between 1 and 64
    or (p_result - array['reply','remaining','resets_at','context','plan']::text[]) <> '{}'::jsonb
    or jsonb_typeof(context_data) is distinct from 'object' then
    raise exception 'Choose a valid saved reply.' using errcode = '22023';
  end if;
  if not routinee_internal.coach_valid_day(context_data->>'from') or not routinee_internal.coach_valid_day(context_data->>'to')
    or context_data->>'from' > context_data->>'to'
    or jsonb_typeof(context_data->'timezone') is distinct from 'string'
    or jsonb_typeof(context_data->'limited') is distinct from 'boolean'
    or (context_data - array['from','to','timezone','limited']::text[]) <> '{}'::jsonb then
    raise exception 'Choose valid saved reply context.' using errcode = '22023';
  end if;
  perform routinee_internal.checked_timezone(context_data->>'timezone');
  begin
    reset_time := (p_result->>'resets_at')::timestamptz;
    if not isfinite(reset_time) then raise exception 'Invalid reset time.' using errcode = '22023'; end if;
  exception when invalid_datetime_format or datetime_field_overflow then
    raise exception 'Choose a valid allowance reset time.' using errcode = '22023';
  end;
  if p_result ? 'plan' then
    if jsonb_typeof(p_result->'plan') is distinct from 'object'
      or jsonb_typeof(p_result#>'{plan,id}') is distinct from 'string'
      or jsonb_typeof(p_result#>'{plan,tasks}') is distinct from 'array'
      or ((p_result->'plan') - array['id','tasks']::text[]) <> '{}'::jsonb then
      raise exception 'Choose a valid saved plan.' using errcode = '22023';
    end if;
    begin parsed_uuid := (p_result#>>'{plan,id}')::uuid;
    exception when invalid_text_representation then
      raise exception 'Choose a valid saved plan identifier.' using errcode = '22023';
    end;
    if parsed_uuid is null or jsonb_array_length(p_result#>'{plan,tasks}') not between 1 and 6 then
      raise exception 'Choose one to six saved plan tasks.' using errcode = '22023';
    end if;
    for task in select value from jsonb_array_elements(p_result#>'{plan,tasks}') loop
      if jsonb_typeof(task) is distinct from 'object' or jsonb_typeof(task->'title') is distinct from 'string'
        or char_length(btrim(task->>'title')) not between 1 and 140 or char_length(task->>'title') > 140
        or task->>'title' ~ '[[:cntrl:]]' or not routinee_internal.coach_valid_day(task->>'date')
        or jsonb_typeof(task->'end_time') is distinct from 'string' or task->>'end_time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        or (task - array['title','date','end_time']::text[]) <> '{}'::jsonb then
        raise exception 'Choose valid saved plan tasks.' using errcode = '22023';
      end if;
    end loop;
  end if;
end;
$$;

create function public.coach_chats() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare account_id uuid := routinee_internal.require_user();
begin
  perform routinee_internal.lock_coach_chat(account_id);
  perform routinee_internal.expire_coach_turns(account_id, clock_timestamp());
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'pinned', c.pinned,
    'created_at', c.created_at, 'updated_at', c.updated_at, 'turn_count',
      (select count(*) from routinee_internal.coach_conversation_turns t where t.conversation_id = c.id and t.retired_at is null))
    order by c.pinned desc, c.updated_at desc, c.id)
    from routinee_internal.coach_conversations c where c.user_id = account_id and c.deleted_at is null), '[]'::jsonb);
end;
$$;

create function public.coach_chat(p_chat uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  conversation routinee_internal.coach_conversations;
begin
  perform routinee_internal.lock_coach_chat(account_id, p_chat);
  select * into conversation from routinee_internal.coach_conversations where id = p_chat and user_id = account_id and deleted_at is null;
  if not found then raise exception 'Chat unavailable.' using errcode = '42501'; end if;
  perform routinee_internal.expire_coach_turns(account_id, clock_timestamp());
  return jsonb_build_object('id', conversation.id, 'title', conversation.title, 'pinned', conversation.pinned,
    'created_at', conversation.created_at, 'updated_at', conversation.updated_at, 'limit', 100,
    'turns', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'question', t.question, 'state', t.state,
      'result', t.result, 'created_at', t.created_at, 'applied_count',
        (select cardinality(a.created_ids) from routinee_internal.coach_plan_applications a
          where a.user_id = account_id and a.request_id = (t.result#>>'{plan,id}')::uuid)) order by t.ordinal)
      from routinee_internal.coach_conversation_turns t where t.conversation_id = p_chat and t.retired_at is null), '[]'::jsonb));
end;
$$;

create function public.coach_chat_pin(p_chat uuid, p_pinned boolean, p_expected_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare account_id uuid := routinee_internal.require_user();
begin
  if p_expected_user is null or p_expected_user <> account_id then
    raise exception 'Your account changed. Refresh and try again.' using errcode = '42501';
  end if;
  if p_pinned is null then raise exception 'Choose a valid pin state.' using errcode = '22023'; end if;
  perform routinee_internal.lock_coach_chat(account_id, p_chat);
  update routinee_internal.coach_conversations set pinned = p_pinned where id = p_chat and user_id = account_id and deleted_at is null;
  if not found then raise exception 'Chat unavailable.' using errcode = '42501'; end if;
end;
$$;

create function public.coach_chat_delete(p_chat uuid, p_expected_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  conversation routinee_internal.coach_conversations;
  server_now timestamptz;
begin
  if p_expected_user is null or p_expected_user <> account_id then
    raise exception 'Your account changed. Refresh and try again.' using errcode = '42501';
  end if;
  if p_chat is null then raise exception 'Choose a valid chat.' using errcode = '22023'; end if;
  perform routinee_internal.lock_coach_chat(account_id, p_chat);
  server_now := clock_timestamp();
  select * into conversation from routinee_internal.coach_conversations where id = p_chat;
  if found and conversation.user_id <> account_id then raise exception 'Chat unavailable.' using errcode = '42501'; end if;
  -- Unknown own IDs also receive a tombstone: delete may arrive before begin.
  if not found then
    insert into routinee_internal.coach_conversations (id, user_id, title, created_at, updated_at, deleted_at)
      values (p_chat, account_id, '', server_now, server_now, server_now);
  else
    -- Retired IDs are rejected outright; their original question digest is unnecessary.
    update routinee_internal.coach_conversation_turns set question = '', question_hash = repeat('0', 64), result = null, state = 'failed',
      retired_at = coalesce(retired_at, server_now) where conversation_id = p_chat;
    update routinee_internal.coach_conversations set title = '', pinned = false,
      deleted_at = coalesce(deleted_at, server_now) where id = p_chat;
  end if;
end;
$$;

create function public.coach_chat_begin(p_user uuid, p_chat uuid, p_turn uuid, p_question text,
  p_retry_turn uuid default null, p_allow_new boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  conversation routinee_internal.coach_conversations;
  existing_turn routinee_internal.coach_conversation_turns;
  retry_turn routinee_internal.coach_conversation_turns;
  normalized text;
  digest text;
  server_now timestamptz;
begin
  if p_chat is null or p_turn is null or p_question is null or octet_length(p_question) > 12000 then
    raise exception 'Write a question of up to 1,500 characters.' using errcode = '22023';
  end if;
  normalized := regexp_replace(p_question, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  if char_length(normalized) not between 1 and 1500 or octet_length(normalized) > 6000 then
    raise exception 'Write a question of up to 1,500 characters.' using errcode = '22023';
  end if;
  digest := encode(sha256(convert_to(normalized, 'UTF8')), 'hex');
  perform routinee_internal.lock_coach_chat(p_user, p_chat, p_turn);
  server_now := clock_timestamp();
  select * into conversation from routinee_internal.coach_conversations where id = p_chat;
  if found and (conversation.user_id <> p_user or conversation.deleted_at is not null) then
    raise exception 'Chat unavailable.' using errcode = '42501';
  end if;
  perform routinee_internal.expire_coach_turns(p_user, server_now);
  select * into existing_turn from routinee_internal.coach_conversation_turns where id = p_turn;
  if found then
    if existing_turn.conversation_id <> p_chat then raise exception 'Question unavailable.' using errcode = '42501'; end if;
    if existing_turn.retired_at is not null then raise exception 'Question unavailable.' using errcode = '42501'; end if;
    if existing_turn.question_hash <> digest or existing_turn.retry_of is distinct from p_retry_turn then
      raise exception 'This request was already used for a different question.' using errcode = '22023';
    end if;
    return jsonb_build_object('state', existing_turn.state, 'result', existing_turn.result,
      'history', routinee_internal.coach_turn_history(p_chat, existing_turn.ordinal));
  end if;
  -- Cached requests remain readable even when inference is unavailable or the
  -- allowance is exhausted. A fresh denied request stores no question or chat.
  if p_allow_new is not true then return jsonb_build_object('state', 'blocked', 'result', null, 'history', '[]'::jsonb); end if;

  if p_retry_turn is not null then
    select * into retry_turn from routinee_internal.coach_conversation_turns where id = p_retry_turn;
    if not found or retry_turn.conversation_id <> p_chat then raise exception 'Question unavailable.' using errcode = '42501'; end if;
    if retry_turn.state <> 'failed' or retry_turn.retired_at is not null or retry_turn.question_hash <> digest then
      raise exception 'Retry the same failed question with a new request.' using errcode = '22023';
    end if;
  end if;
  if exists (select 1 from routinee_internal.coach_conversation_turns where conversation_id = p_chat and state = 'pending' and retired_at is null) then
    return jsonb_build_object('state', 'pending', 'result', null,
      'history', routinee_internal.coach_turn_history(p_chat, 9223372036854775807));
  end if;
  if conversation.id is null then
    if (select count(*) from routinee_internal.coach_conversations where user_id = p_user and deleted_at is null) >= 50 then
      raise exception 'You have reached the limit of 50 saved chats. Delete a chat to start another.' using errcode = '22023';
    end if;
    insert into routinee_internal.coach_conversations (id, user_id, title, created_at, updated_at)
      values (p_chat, p_user, left(regexp_replace(normalized, '[[:space:]]+', ' ', 'g'), 80), server_now, server_now);
  end if;
  if p_retry_turn is null and (select count(*) from routinee_internal.coach_conversation_turns where conversation_id = p_chat and retired_at is null) >= 100 then
    raise exception 'This chat has reached the limit of 100 questions. Start a new chat to continue.' using errcode = '22023';
  end if;
  if p_retry_turn is not null then
    -- Replacement erases the original digest along with the retired question text.
    update routinee_internal.coach_conversation_turns set question = '', question_hash = repeat('0', 64),
      result = null, retired_at = server_now where id = p_retry_turn;
  end if;
  insert into routinee_internal.coach_conversation_turns (id, conversation_id, question, question_hash, retry_of, state, created_at)
    values (p_turn, p_chat, normalized, digest, p_retry_turn, 'pending', server_now);
  update routinee_internal.coach_conversations set updated_at = server_now where id = p_chat;
  return jsonb_build_object('state', 'new', 'result', null,
    'history', routinee_internal.coach_turn_history(p_chat, 9223372036854775807));
end;
$$;

create function public.coach_chat_finish(p_user uuid, p_chat uuid, p_turn uuid, p_result jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  conversation routinee_internal.coach_conversations;
  existing_turn routinee_internal.coach_conversation_turns;
  server_now timestamptz;
begin
  perform routinee_internal.lock_coach_chat(p_user, p_chat, p_turn);
  server_now := clock_timestamp();
  select * into conversation from routinee_internal.coach_conversations where id = p_chat;
  if found and conversation.user_id <> p_user then raise exception 'Chat unavailable.' using errcode = '42501'; end if;
  select * into existing_turn from routinee_internal.coach_conversation_turns where id = p_turn;
  if found and existing_turn.conversation_id <> p_chat then raise exception 'Question unavailable.' using errcode = '42501'; end if;
  if conversation.id is null or conversation.deleted_at is not null or existing_turn.id is null or existing_turn.retired_at is not null then return false; end if;
  perform routinee_internal.expire_coach_turns(p_user, server_now);
  select * into existing_turn from routinee_internal.coach_conversation_turns where id = p_turn;
  if existing_turn.state = 'failed' then return false; end if;
  if existing_turn.state = 'complete' then
    if existing_turn.result = p_result then return true; end if;
    raise exception 'This answer has already been saved with different content.' using errcode = '22023';
  end if;
  perform routinee_internal.validate_coach_result(p_result);
  update routinee_internal.coach_conversation_turns set state = 'complete', result = p_result where id = p_turn;
  update routinee_internal.coach_conversations set updated_at = server_now where id = p_chat;
  return true;
end;
$$;

create function public.coach_chat_fail(p_user uuid, p_chat uuid, p_turn uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  conversation routinee_internal.coach_conversations;
  existing_turn routinee_internal.coach_conversation_turns;
begin
  perform routinee_internal.lock_coach_chat(p_user, p_chat, p_turn);
  select * into conversation from routinee_internal.coach_conversations where id = p_chat;
  if found and conversation.user_id <> p_user then raise exception 'Chat unavailable.' using errcode = '42501'; end if;
  select * into existing_turn from routinee_internal.coach_conversation_turns where id = p_turn;
  if found and existing_turn.conversation_id <> p_chat then raise exception 'Question unavailable.' using errcode = '42501'; end if;
  if conversation.id is null or conversation.deleted_at is not null then return; end if;
  update routinee_internal.coach_conversation_turns set state = 'failed'
    where id = p_turn and state = 'pending' and retired_at is null;
end;
$$;

revoke all on function routinee_internal.lock_coach_chat(uuid, uuid, uuid),
  routinee_internal.expire_coach_turns(uuid, timestamptz), routinee_internal.coach_turn_history(uuid, bigint),
  routinee_internal.coach_valid_day(text), routinee_internal.validate_coach_result(jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.coach_chats(), public.coach_chat(uuid), public.coach_chat_pin(uuid, boolean, uuid),
  public.coach_chat_delete(uuid, uuid), public.coach_chat_begin(uuid, uuid, uuid, text, uuid, boolean),
  public.coach_chat_finish(uuid, uuid, uuid, jsonb), public.coach_chat_fail(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.coach_chats(), public.coach_chat(uuid), public.coach_chat_pin(uuid, boolean, uuid),
  public.coach_chat_delete(uuid, uuid) to authenticated;
grant execute on function public.coach_chat_begin(uuid, uuid, uuid, text, uuid, boolean),
  public.coach_chat_finish(uuid, uuid, uuid, jsonb), public.coach_chat_fail(uuid, uuid, uuid) to service_role;
