create table if not exists public.organizations (
    id uuid primary key default gen_random_uuid(),

    name varchar(150) not null,

    slug varchar(100) not null unique,

    phone varchar(30),

    email varchar(255),

    currency varchar(3) not null default 'MAD',

    timezone varchar(50) not null default 'Africa/Casablanca',

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);