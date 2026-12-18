-- Retire Study/PDF application access without deleting material metadata, stored
-- files, aggregate history, trusted owner identities or existing Pro entitlements.
revoke all on function public.study_catalog(),
  public.study_publish(uuid, text, text, text, text, bigint),
  public.study_set_published(uuid, boolean), public.study_file(uuid),
  public.study_record_access(uuid, uuid) from public, anon, authenticated, service_role;

-- Pro management has its own authenticated entitlement endpoint. The trusted
-- owner UUID and membership ledger remain the sources of authority.
create or replace function public.pro_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  owns_pro boolean;
  expires_at timestamptz;
begin
  owns_pro := exists (select 1 from routinee_internal.study_owners where user_id = account_id);
  select pro_until into expires_at from routinee_internal.pro_memberships where user_id = account_id;
  return jsonb_build_object('is_owner', owns_pro,
    'is_pro', owns_pro or coalesce(expires_at > clock_timestamp(), false), 'pro_until', expires_at);
end;
$$;

-- Preserve the owner-only membership and code dashboard, with no PDF fields.
create or replace function public.owner_dashboard() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_study_owner();
  server_now timestamptz := clock_timestamp();
  result jsonb;
begin
  with members as (
    select u.id, s.display_name, u.raw_user_meta_data, p.pro_until
    from auth.users u
    left join public.settings s on s.user_id = u.id
    left join routinee_internal.pro_memberships p on p.user_id = u.id
    where u.email_confirmed_at is not null
      and not exists (select 1 from routinee_internal.study_owners o where o.user_id = u.id)
  )
  select jsonb_build_object(
    'verified_members', (select count(*) from members),
    'active_pro', (select count(*) from members where pro_until > server_now),
    'expiring_7_days', (select count(*) from members where pro_until > server_now and pro_until <= server_now + interval '7 days'),
    'codes', (select jsonb_build_object('created', count(*), 'used', count(*) filter (where redeemed_at is not null),
      'unused', count(*) filter (where redeemed_at is null and revoked_at is null),
      'revoked', count(*) filter (where revoked_at is not null)) from routinee_internal.pro_codes),
    'expiring', coalesce((select jsonb_agg(jsonb_build_object('display_name',
      coalesce(nullif(btrim(display_name), ''), nullif(left(btrim(raw_user_meta_data->>'display_name'), 60), ''), 'Member'),
      'pro_until', pro_until) order by pro_until, id) from (select * from members
        where pro_until > server_now and pro_until <= server_now + interval '7 days'
        order by pro_until, id limit 25) upcoming), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;

revoke all on function public.pro_status(), public.owner_dashboard() from public, anon, authenticated, service_role;
grant execute on function public.pro_status(), public.owner_dashboard() to authenticated;
