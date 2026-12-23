alter table public.staff
  add column if not exists enabled boolean not null default true,
  add column if not exists break_until bigint;

create table if not exists public.services (
  id text primary key,
  name text not null,
  minutes integer not null check (minutes between 1 and 240),
  price_egp integer,
  active boolean not null default true,
  sort_order integer not null default 0
);

insert into public.services (id, name, minutes, price_egp, sort_order) values
  ('haircut', 'قص الشعر', 30, null, 1),
  ('beard', 'تهذيب الدقن', 30, null, 2),
  ('styling', 'تصفيف الشعر', 30, null, 3),
  ('haircut-beard', 'شعر ودقن', 30, null, 4)
on conflict (id) do nothing;

alter table public.services enable row level security;

alter table public.tickets
  add column if not exists service_id text references public.services(id);

create index if not exists completed_tickets_by_time
  on public.tickets (closed, "user")
  where closed is not null;
