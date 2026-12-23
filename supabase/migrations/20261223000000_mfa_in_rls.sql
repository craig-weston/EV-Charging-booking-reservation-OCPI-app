-- Two-step verification, enforced by the database too.
--
-- The app's API already refuses a password-only session (aal1) for an account that has an
-- authenticator app, and for fleets that require one. But browsers also hold a key that can read a
-- fleet's rows straight from the database (live updates need it), and those policies only checked
-- membership: someone with a stolen password could have skipped the code and read that fleet's
-- trucks, drivers and bookings. Now the same rule applies in both places.
--
-- Safe to run on a live project and to run again. People without an authenticator app, in fleets
-- that don't require one, notice nothing.

create or replace function public.session_strong_enough(needs_mfa boolean) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
    or (not coalesce(needs_mfa, false)
        and not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified'));
$$;
revoke all on function public.session_strong_enough(boolean) from public, anon, authenticated;
grant execute on function public.session_strong_enough(boolean) to service_role;

create or replace function public.is_fleet_member(f uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.fleet_members m join public.fleets x on x.id = m.fleet_id
    where m.fleet_id = f and m.user_id = auth.uid() and public.session_strong_enough(x.require_mfa));
$$;

create or replace function public.is_fleet_writer(f uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.fleet_members m join public.fleets x on x.id = m.fleet_id
    where m.fleet_id = f and m.user_id = auth.uid() and m.role in ('owner', 'planner') and public.session_strong_enough(x.require_mfa));
$$;
