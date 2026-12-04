-- Server-only owner workspace. Demo visitors never use these tables.
create table if not exists public.ddock_admin_sources (
 id uuid primary key,
 video_id text not null check(video_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 descriptor jsonb not null,
 descriptor_hash text not null check(descriptor_hash ~ '^[a-f0-9]{64}$'),
 ready boolean not null default false,
 created_at timestamptz not null default now()
);
create table if not exists public.ddock_admin_drafts (
 video_id text primary key check(video_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 bundle_id uuid not null references public.ddock_admin_sources(id),
 draft jsonb not null,
 version integer not null default 1 check(version>0),
 updated_at timestamptz not null default now(),
 check(octet_length(draft::text)<=16777216)
);
create table if not exists public.ddock_admin_jobs (
 id uuid primary key,
 video_id text not null,
 source_url text not null,
 state text not null default 'queued' check(state in ('queued','running','completed','failed')),
 progress jsonb not null default '{}'::jsonb,
 lease uuid,
 lease_until timestamptz,
 bundle_id uuid references public.ddock_admin_sources(id),
 error text,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists ddock_admin_sources_video_created on public.ddock_admin_sources(video_id,created_at desc);
create index if not exists ddock_admin_drafts_updated on public.ddock_admin_drafts(updated_at desc);
create index if not exists ddock_admin_jobs_state_created on public.ddock_admin_jobs(state,created_at);
create unique index if not exists ddock_admin_jobs_one_active on public.ddock_admin_jobs(video_id) where state in ('queued','running');
alter table public.ddock_admin_sources enable row level security;
alter table public.ddock_admin_drafts enable row level security;
alter table public.ddock_admin_jobs enable row level security;
revoke all on public.ddock_admin_sources,public.ddock_admin_drafts,public.ddock_admin_jobs from public,anon,authenticated;
grant all on public.ddock_admin_sources,public.ddock_admin_drafts,public.ddock_admin_jobs to service_role;

create or replace function public.ddock_save_admin_draft(p_video text,p_bundle uuid,p_draft jsonb,p_expected integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.ddock_admin_drafts;
begin
 if not exists(select 1 from public.ddock_admin_sources where id=p_bundle and video_id=p_video and ready) then raise exception 'source not ready'; end if;
 if p_draft->>'schema_version'<>'ddock_content_review_v0.1' or p_draft->'source'->>'video_id'<>p_video then raise exception 'invalid draft'; end if;
 if p_expected=0 then
  insert into public.ddock_admin_drafts(video_id,bundle_id,draft) values(p_video,p_bundle,p_draft) on conflict do nothing returning * into r;
 else
  update public.ddock_admin_drafts set draft=p_draft,version=version+1,updated_at=now()
   where video_id=p_video and bundle_id=p_bundle and version=p_expected returning * into r;
 end if;
 if r.video_id is null then raise exception using errcode='PT409',message='draft version changed'; end if;
 return to_jsonb(r);
end $$;

create or replace function public.ddock_claim_admin_job(p_worker uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.ddock_admin_jobs;
begin
 select * into r from public.ddock_admin_jobs where state='queued' or (state='running' and lease_until<now()) order by created_at for update skip locked limit 1;
 if not found then return null; end if;
 update public.ddock_admin_jobs set state='running',lease=p_worker,lease_until=now()+interval '3 hours',updated_at=now() where id=r.id returning * into r;
 return to_jsonb(r);
end $$;
revoke all on function public.ddock_save_admin_draft(text,uuid,jsonb,integer),public.ddock_claim_admin_job(uuid) from public,anon,authenticated;
grant execute on function public.ddock_save_admin_draft(text,uuid,jsonb,integer),public.ddock_claim_admin_job(uuid) to service_role;

create table if not exists public.ddock_admin_publication_attempts (
 id uuid primary key,
 video_id text not null,
 fingerprint text not null,
 package jsonb not null,
 created_at timestamptz not null default now()
);
create index if not exists ddock_admin_attempts_video on public.ddock_admin_publication_attempts(video_id,created_at desc);
alter table public.ddock_admin_publication_attempts enable row level security;
revoke all on public.ddock_admin_publication_attempts from public,anon,authenticated;
grant all on public.ddock_admin_publication_attempts to service_role;

create index if not exists ddock_admin_drafts_bundle on public.ddock_admin_drafts(bundle_id);
create index if not exists ddock_admin_jobs_bundle on public.ddock_admin_jobs(bundle_id);

-- Preserve large historical review contexts; wire transport and archive chunks remain bounded.
alter table public.ddock_admin_drafts drop constraint if exists ddock_admin_drafts_draft_check;
alter table public.ddock_admin_drafts add constraint ddock_admin_drafts_draft_check check(octet_length(draft::text)<=16777216);
