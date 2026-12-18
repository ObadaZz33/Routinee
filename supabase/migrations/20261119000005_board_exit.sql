-- Leaving removes only the caller's membership. Owners retain responsibility
-- for a board until they delete it; private planner data is never touched.
create function public.board_leave(p_board uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  board_owner uuid;
begin
  if p_board is null then
    raise exception 'Choose a leaderboard.' using errcode = '22023';
  end if;
  -- Use the same board-row serialization as joining and invite changes.
  select owner_id into board_owner from public.boards where id = p_board for update;
  if not found then return; end if;
  if board_owner = account_id then
    raise exception 'As the owner, delete the leaderboard instead of leaving it.' using errcode = '22023';
  end if;
  delete from public.board_members where board_id = p_board and user_id = account_id;
  -- An already-left membership is a harmless retry after a lost response.
end;
$$;

create function public.board_delete(p_board uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  board_owner uuid;
begin
  if p_board is null then
    raise exception 'Choose a leaderboard.' using errcode = '22023';
  end if;
  select owner_id into board_owner from public.boards where id = p_board for update;
  if not found then return; end if;
  if board_owner <> account_id then
    raise exception 'Only the owner can delete this leaderboard.' using errcode = '42501';
  end if;
  -- Existing foreign keys remove memberships and invitations together.
  delete from public.boards where id = p_board;
end;
$$;

revoke all on function public.board_leave(uuid), public.board_delete(uuid) from public, anon, authenticated;
grant execute on function public.board_leave(uuid), public.board_delete(uuid) to authenticated;
