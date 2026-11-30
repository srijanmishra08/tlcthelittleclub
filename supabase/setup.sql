-- Generated from lib/schema.ts by `npm run setup-sql`. Do not edit by hand.
-- Run all of it in Supabase: SQL Editor > New query > paste > Run. Run it again whenever it changes.
begin;
select pg_advisory_xact_lock(727274);
create table if not exists users (
  id serial primary key,
  name text not null,
  email text not null unique,
  password_hash text not null,
  role text not null check (role in ('staff','manager')),
  active boolean not null default true
);
create table if not exists sessions (
  token_hash text primary key,
  user_id int not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists login_attempts (
  email text not null,
  at timestamptz not null default now()
);
create table if not exists booking_requests (
  client text not null,
  at timestamptz not null default now()
);
create table if not exists schema_version (hash text not null);
create table if not exists weekly_availability (
  user_id int not null references users(id) on delete cascade,
  weekday int not null check (weekday between 0 and 6),
  start_min int not null,
  end_min int not null check (end_min > start_min),
  primary key (user_id, weekday)
);
create table if not exists time_off (
  user_id int not null references users(id) on delete cascade,
  day text not null,
  primary key (user_id, day)
);
create table if not exists bookings (
  id serial primary key,
  token text not null unique,
  status text not null default 'requested' check (status in
    ('requested','staff_accepted','manager_accepted','confirmed','completed','declined','cancelled')),
  location text not null,
  child_names text not null,
  terms_version text not null,
  day text not null,
  start_min int not null,
  end_min int not null,
  child_ages int[] not null,
  parent_name text not null,
  phone text not null,
  email text not null default '',
  emergency_name text not null,
  emergency_phone text not null,
  address text not null default '',
  notes text not null default '',
  total int not null,
  advance int not null,
  consent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists bookings_day on bookings (day);
create table if not exists assignments (
  booking_id int not null references bookings(id) on delete cascade,
  staff_id int not null references users(id),
  primary key (booking_id, staff_id)
);
create table if not exists passes (
  booking_id int not null references bookings(id) on delete cascade,
  staff_id int not null references users(id) on delete cascade,
  primary key (booking_id, staff_id)
);
create table if not exists booking_events (
  id serial primary key,
  booking_id int not null references bookings(id) on delete cascade,
  actor_id int references users(id),
  action text not null,
  at timestamptz not null default now()
);
-- Added after the first release of these tables; everything before it was Raipur.
alter table users add column if not exists city text not null default 'Raipur';
alter table bookings add column if not exists city text not null default 'Raipur';
alter table bookings add column if not exists event_type text not null default 'Other';
-- Day service: end_day is the last date (the same hours every day); null means just the start date.
alter table bookings add column if not exists end_day text;
alter table bookings add column if not exists service_type text not null default 'hourly';
alter table users add column if not exists deleted boolean not null default false;
alter table login_attempts add column if not exists client text not null default '';
alter table users enable row level security;
alter table sessions enable row level security;
alter table login_attempts enable row level security;
alter table weekly_availability enable row level security;
alter table time_off enable row level security;
alter table bookings enable row level security;
alter table assignments enable row level security;
alter table passes enable row level security;
alter table booking_events enable row level security;
alter table booking_requests enable row level security;
alter table schema_version enable row level security;

-- Runs one statement for the Supabase adapter, which can only reach the database over HTTP, and
-- returns its rows as JSON. Parameters arrive already inlined as quoted literals (lib/db.ts).
-- Literals are stripped before looking for RETURNING, so a value containing the word cannot match.
create or replace function tlc_sql(q text) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  bare text := regexp_replace(q, '''([^'']|'''')*''', '', 'g');
  result jsonb;
begin
  perform set_config('standard_conforming_strings', 'on', true);
  if bare ~* '^[[:space:]]*(select|with)[[:>:]]' or bare ~* '[[:<:]]returning[[:>:]]' then
    execute format('with r as (%s) select coalesce(jsonb_agg(to_jsonb(r)), ''[]'') from r', q) into result;
    return result;
  end if;
  execute q;
  return '[]';
end $$;

-- Caregivers of a city who work at that time on that day, are not off, and are not on another
-- live booking that overlaps it. The one definition, used by the app and by the functions below.
create or replace function tlc_free_staff_range(
  p_city text, p_day text, p_end_day text, p_start int, p_end int, p_live text[])
returns table (id int, name text)
language sql stable set search_path = public as $$
  with dates as (select to_char(d, 'YYYY-MM-DD') as day, extract(dow from d)::int as dow
                 from generate_series(p_day::date, p_end_day::date, interval '1 day') as d)
  select u.id, u.name from users u
  where u.role = 'staff' and u.active and u.city = p_city
    and not exists (select 1 from dates d where not exists (
      select 1 from weekly_availability w where w.user_id = u.id and w.weekday = d.dow
        and w.start_min <= p_start and w.end_min >= p_end))
    and not exists (select 1 from time_off t where t.user_id = u.id and t.day between p_day and p_end_day)
    and not exists (
      select 1 from assignments a join bookings b on b.id = a.booking_id
      where a.staff_id = u.id and b.status = any(p_live)
        and b.day <= p_end_day and coalesce(b.end_day, b.day) >= p_day
        and b.start_min < p_end and b.end_min > p_start)
  order by u.name
$$;

create or replace function tlc_free_staff(p_city text, p_day text, p_start int, p_end int, p_live text[])
returns table (id int, name text)
language sql stable set search_path = public as $$
  select * from tlc_free_staff_range(p_city, p_day, p_day, p_start, p_end, p_live)
$$;

-- Replaces a caregiver's weekly hours. Returns how many days were saved.
create or replace function tlc_set_weekly(p_staff int, p_weekdays int[], p_starts int[], p_ends int[])
returns int language plpgsql set search_path = public as $$
declare saved int;
begin
  delete from weekly_availability where user_id = p_staff;
  insert into weekly_availability (user_id, weekday, start_min, end_min)
    select p_staff, d.weekday, d.start_min, d.end_min from unnest(p_weekdays, p_starts, p_ends) as d(weekday, start_min, end_min);
  get diagnostics saved = row_count;
  return saved;
end $$;

-- Records a request within the limits per phone and per address. Returns the new booking's id.
create or replace function tlc_create_booking(
  p_token text, p_location text, p_day text, p_start int, p_end int, p_child_ages int[], p_parent_name text,
  p_phone text, p_email text, p_emergency_name text, p_emergency_phone text, p_address text, p_notes text,
  p_total int, p_advance int, p_child_names text, p_terms_version text, p_city text, p_event_type text,
  p_client text, p_today text, p_max_open_per_phone int, p_max_requests_per_hour int,
  p_end_day text, p_service_type text)
returns int language plpgsql set search_path = public as $$
declare
  n int;
  new_id int;
begin
  -- Locked so parallel requests are counted one after another. Always phone first, then address.
  perform pg_advisory_xact_lock(2, hashtext(p_phone));
  if p_client <> '' then
    perform pg_advisory_xact_lock(3, hashtext(p_client));
    select count(*)::int into n from booking_requests where client = p_client and at > now() - interval '1 hour';
    if n >= p_max_requests_per_hour then
      raise exception 'USER:%', 'Too many requests from your connection. Try again in an hour, or message us on WhatsApp.';
    end if;
  end if;
  select count(*)::int into n from bookings
    where phone = p_phone and coalesce(end_day, day) >= p_today and status in ('requested','staff_accepted');
  if n >= p_max_open_per_phone then
    raise exception 'USER:%', 'You already have open requests with us. We will be in touch.';
  end if;
  insert into bookings (token, location, day, start_min, end_min, child_ages, parent_name, phone, email,
      emergency_name, emergency_phone, address, notes, total, advance, child_names, terms_version, city, event_type,
      end_day, service_type)
    values (p_token, p_location, p_day, p_start, p_end, p_child_ages, p_parent_name, p_phone, p_email,
      p_emergency_name, p_emergency_phone, p_address, p_notes, p_total, p_advance, p_child_names, p_terms_version,
      p_city, p_event_type, p_end_day, p_service_type)
    returning id into new_id;
  insert into booking_events (booking_id, actor_id, action) values (new_id, null, 'requested');
  if p_client <> '' then
    insert into booking_requests (client) values (p_client);
  end if;
  return new_id;
end $$;

-- The earlier signature, kept while an older deployment may still be running.
create or replace function tlc_create_booking(
  p_token text, p_location text, p_day text, p_start int, p_end int, p_child_ages int[], p_parent_name text,
  p_phone text, p_email text, p_emergency_name text, p_emergency_phone text, p_address text, p_notes text,
  p_total int, p_advance int, p_child_names text, p_terms_version text, p_city text, p_event_type text,
  p_client text, p_today text, p_max_open_per_phone int, p_max_requests_per_hour int)
returns int language sql set search_path = public as $$
  select tlc_create_booking(p_token, p_location, p_day, p_start, p_end, p_child_ages, p_parent_name, p_phone,
    p_email, p_emergency_name, p_emergency_phone, p_address, p_notes, p_total, p_advance, p_child_names,
    p_terms_version, p_city, p_event_type, p_client, p_today, p_max_open_per_phone, p_max_requests_per_hour,
    p_day, 'hourly')
$$;

-- Puts a caregiver on a booking. Caregivers accept for themselves while it is still a request; a
-- manager (p_actor differs) may also fill a gap while it is live. Returns the booking's status.
create or replace function tlc_accept_booking(p_booking int, p_staff int, p_actor int, p_children_per_staff int, p_live text[])
returns text language plpgsql set search_path = public as $$
declare
  bk bookings;
  by_manager boolean := p_actor <> p_staff;
  need int;
begin
  -- Row locks: one change per booking, and per caregiver, at a time, so nobody is double booked.
  select * into bk from bookings where id = p_booking for update;
  if not found or not (bk.status = any(case when by_manager then p_live else array['requested'] end)) then
    raise exception 'USER:%', 'This booking cannot take a caregiver now.';
  end if;
  perform 1 from users where id = p_staff for update;
  need := ceil(cardinality(bk.child_ages)::numeric / p_children_per_staff);
  if (select count(*) from assignments where booking_id = p_booking) >= need then
    raise exception 'USER:%', 'This booking already has enough caregivers.';
  end if;
  if not exists (select 1 from tlc_free_staff_range(bk.city, bk.day, coalesce(bk.end_day, bk.day), bk.start_min, bk.end_min, p_live) f where f.id = p_staff) then
    raise exception 'USER:%', 'That caregiver is not free at this time.';
  end if;
  insert into assignments (booking_id, staff_id) values (p_booking, p_staff);
  insert into booking_events (booking_id, actor_id, action)
    values (p_booking, p_actor, case when by_manager then 'assigned' else 'accepted' end);
  if bk.status = 'requested' and (select count(*) from assignments where booking_id = p_booking) >= need then
    update bookings set status = 'staff_accepted' where id = p_booking;
    return 'staff_accepted';
  end if;
  return bk.status;
end $$;

-- Takes a caregiver off a live booking; before approval that reopens the request.
-- Returns whether that caregiver was on it.
create or replace function tlc_unassign(p_booking int, p_staff int, p_actor int, p_live text[])
returns boolean language plpgsql set search_path = public as $$
declare bk bookings;
begin
  select * into bk from bookings where id = p_booking and status = any(p_live) for update;
  if not found then
    raise exception 'USER:%', 'This booking cannot be changed now.';
  end if;
  delete from assignments where booking_id = p_booking and staff_id = p_staff;
  if not found then
    return false;
  end if;
  insert into booking_events (booking_id, actor_id, action) values (p_booking, p_actor, 'unassigned');
  if bk.status = 'staff_accepted' then
    update bookings set status = 'requested' where id = p_booking;
  end if;
  return true;
end $$;

-- Takes a caregiver off every upcoming booking and removes the account. Someone who appears in a
-- booking's history is kept as a nameless-login record (inactive, email freed) so history still reads.
-- Returns the bookings that now need another caregiver.
create or replace function tlc_delete_staff(p_staff int, p_actor int, p_today text, p_live text[])
returns jsonb language plpgsql set search_path = public as $$
declare bk record; freed jsonb := '[]';
begin
  perform 1 from users where id = p_staff and role = 'staff' and not deleted for update;
  if not found then raise exception 'USER:%', 'That caregiver no longer exists.'; end if;
  for bk in
    select b.id, b.day, b.status from assignments a join bookings b on b.id = a.booking_id
    where a.staff_id = p_staff and coalesce(b.end_day, b.day) >= p_today and b.status = any(p_live)
    order by b.day, b.start_min for update of b
  loop
    delete from assignments where booking_id = bk.id and staff_id = p_staff;
    insert into booking_events (booking_id, actor_id, action) values (bk.id, p_actor, 'unassigned');
    if bk.status = 'staff_accepted' then
      update bookings set status = 'requested' where id = bk.id;
    end if;
    freed := freed || jsonb_build_object('id', bk.id, 'day', bk.day);
  end loop;
  delete from sessions where user_id = p_staff;
  delete from weekly_availability where user_id = p_staff;
  delete from time_off where user_id = p_staff;
  delete from passes where staff_id = p_staff;
  if exists (select 1 from assignments where staff_id = p_staff)
     or exists (select 1 from booking_events where actor_id = p_staff) then
    update users set deleted = true, active = false, password_hash = '-',
      email = 'deleted-' || id || '@removed.invalid' where id = p_staff;
  else
    delete from users where id = p_staff;
  end if;
  return freed;
end $$;

-- Moves a booking from one of p_from to p_to. With p_children_per_staff, also refuses when the
-- booking is short of caregivers (marking the advance received). Returns the new status.
create or replace function tlc_transition(p_booking int, p_actor int, p_from text[], p_to text, p_action text, p_children_per_staff int)
returns text language plpgsql set search_path = public as $$
declare bk bookings;
begin
  update bookings set status = p_to where id = p_booking and status = any(p_from) returning * into bk;
  if not found then
    raise exception 'USER:%', format('This booking cannot be marked %s from its current state.', p_action);
  end if;
  -- After the update, which locks the row as assigning and removing do. Raising undoes it.
  if p_children_per_staff is not null
    and (select count(*) from assignments where booking_id = p_booking)
      < ceil(cardinality(bk.child_ages)::numeric / p_children_per_staff) then
    raise exception 'USER:%', 'Assign enough caregivers before marking the advance received.';
  end if;
  insert into booking_events (booking_id, actor_id, action) values (p_booking, p_actor, p_action);
  return p_to;
end $$;

-- Counts and records a sign-in or password-change attempt in one locked step, before the password
-- is looked at, so that parallel requests cannot all slip under the limit. Returns this client's
-- attempts so far, this one included.
create or replace function tlc_reserve_attempt(p_key text, p_client text, p_max_failures int, p_max_per_account int)
returns int language plpgsql set search_path = public as $$
declare
  mine int;
  everyone int;
begin
  perform pg_advisory_xact_lock(1, hashtext(p_key));
  select count(*) filter (where client = p_client)::int, count(*)::int into mine, everyone
    from login_attempts where email = p_key and at > now() - interval '15 minutes';
  if mine >= p_max_failures or everyone >= p_max_per_account then
    raise exception 'USER:%', 'Too many attempts. Try again in 15 minutes.';
  end if;
  insert into login_attempts (email, client) values (p_key, p_client);
  return mine + 1;
end $$;

-- Sets a new password only while the old one is still the one just checked, ends every session
-- but p_keep_token_hash, and clears the attempts under p_attempts_key. Returns true.
create or replace function tlc_change_password(p_user int, p_new_hash text, p_old_hash text, p_keep_token_hash text, p_attempts_key text)
returns boolean language plpgsql set search_path = public as $$
begin
  update users set password_hash = p_new_hash where id = p_user and password_hash = p_old_hash;
  if not found then
    raise exception 'USER:%', 'Current password is wrong.';
  end if;
  delete from sessions where user_id = p_user and token_hash <> p_keep_token_hash;
  delete from login_attempts where email = p_attempts_key;
  return true;
end $$;

revoke execute on function tlc_sql(text), tlc_free_staff(text, text, int, int, text[]), tlc_free_staff_range(text, text, text, int, int, text[]), tlc_create_booking(text, text, text, int, int, int[], text, text, text, text, text, text, text, int, int, text, text, text, text, text, text, int, int, text, text), tlc_set_weekly(int, int[], int[], int[]), tlc_create_booking(text, text, text, int, int, int[], text, text, text, text, text, text, text, int, int, text, text, text, text, text, text, int, int), tlc_accept_booking(int, int, int, int, text[]), tlc_unassign(int, int, int, text[]), tlc_transition(int, int, text[], text, text, int), tlc_reserve_attempt(text, text, int, int), tlc_change_password(int, text, text, text, text), tlc_delete_staff(int, int, text, text[]) from public;
-- Supabase grants new functions to its API roles by default: take them back from the publishable
-- key's roles, and give the secret key's role what tlc_sql calls. Skipped where the roles do not exist.
do $$
begin
  if exists (select from pg_roles where rolname = 'anon') then
    revoke execute on function tlc_sql(text), tlc_free_staff(text, text, int, int, text[]), tlc_free_staff_range(text, text, text, int, int, text[]), tlc_create_booking(text, text, text, int, int, int[], text, text, text, text, text, text, text, int, int, text, text, text, text, text, text, int, int, text, text), tlc_set_weekly(int, int[], int[], int[]), tlc_create_booking(text, text, text, int, int, int[], text, text, text, text, text, text, text, int, int, text, text, text, text, text, text, int, int), tlc_accept_booking(int, int, int, int, text[]), tlc_unassign(int, int, int, text[]), tlc_transition(int, int, text[], text, text, int), tlc_reserve_attempt(text, text, int, int), tlc_change_password(int, text, text, text, text), tlc_delete_staff(int, int, text, text[]) from anon;
  end if;
  if exists (select from pg_roles where rolname = 'authenticated') then
    revoke execute on function tlc_sql(text), tlc_free_staff(text, text, int, int, text[]), tlc_free_staff_range(text, text, text, int, int, text[]), tlc_create_booking(text, text, text, int, int, int[], text, text, text, text, text, text, text, int, int, text, text, text, text, text, text, int, int, text, text), tlc_set_weekly(int, int[], int[], int[]), tlc_create_booking(text, text, text, int, int, int[], text, text, text, text, text, text, text, int, int, text, text, text, text, text, text, int, int), tlc_accept_booking(int, int, int, int, text[]), tlc_unassign(int, int, int, text[]), tlc_transition(int, int, text[], text, text, int), tlc_reserve_attempt(text, text, int, int), tlc_change_password(int, text, text, text, text), tlc_delete_staff(int, int, text, text[]) from authenticated;
  end if;
  if exists (select from pg_roles where rolname = 'service_role') then
    grant execute on function tlc_sql(text), tlc_free_staff(text, text, int, int, text[]), tlc_free_staff_range(text, text, text, int, int, text[]), tlc_create_booking(text, text, text, int, int, int[], text, text, text, text, text, text, text, int, int, text, text, text, text, text, text, int, int, text, text), tlc_set_weekly(int, int[], int[], int[]), tlc_create_booking(text, text, text, int, int, int[], text, text, text, text, text, text, text, int, int, text, text, text, text, text, text, int, int), tlc_accept_booking(int, int, int, int, text[]), tlc_unassign(int, int, int, text[]), tlc_transition(int, int, text[], text, text, int), tlc_reserve_attempt(text, text, int, int), tlc_change_password(int, text, text, text, text), tlc_delete_staff(int, int, text, text[]) to service_role;
    -- The functions run as their caller, and newer Supabase projects no longer grant these by default.
    grant usage on schema public to service_role;
    grant select, insert, update, delete on all tables in schema public to service_role;
    grant usage, select on all sequences in schema public to service_role;
  end if;
end $$;
delete from schema_version;
insert into schema_version (hash) values ('8e1ac13312e739fa7e15af3e455b5f6cbc7f987f83e17d86f9a5516ab7e063b0');
notify pgrst, 'reload schema';
commit;
