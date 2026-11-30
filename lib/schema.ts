// Idempotent: applied on start whenever this text has changed (see lib/db.ts). Row level security is switched on with no policies so
// that hosts which expose tables over an HTTP API (e.g. Supabase) deny that route entirely;
// the app connects as the table owner, which is not affected.
export const SCHEMA = `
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
`;
