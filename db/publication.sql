-- D:ock content publication v1. Application tables are server-only.
create table public.ddock_videos (
 video_id text primary key check (video_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 state text not null default 'staging' check (state in ('staging','published','unpublished')),
 active_revision uuid, published_at timestamptz,
 updated_at timestamptz not null default now()
);
create table public.ddock_content_revisions (
 id uuid primary key, video_id text not null references public.ddock_videos(video_id),
 expected_revision uuid, manifest jsonb not null, manifest_hash text not null,
 state text not null default 'staging' check (state in ('staging','ready')),
 created_at timestamptz not null default now(), unique(video_id,id)
);
alter table public.ddock_videos add constraint ddock_videos_active_revision_fkey
 foreign key(video_id,active_revision) references public.ddock_content_revisions(video_id,id);
create table public.ddock_content_assets (
 revision_id uuid not null references public.ddock_content_revisions(id),
 asset_id text not null, logical_path text not null, sha256 text not null,
 byte_size integer not null check(byte_size>0 and byte_size<=3145728),
 verified boolean not null default false,
 primary key(revision_id,asset_id), unique(revision_id,logical_path)
);
create table public.ddock_publication_events (
 id bigint generated always as identity primary key,
 video_id text not null references public.ddock_videos(video_id),
 revision_id uuid references public.ddock_content_revisions(id),
 previous_revision uuid, event text not null,
 created_at timestamptz not null default now()
);
create index ddock_revisions_video_created on public.ddock_content_revisions(video_id,created_at desc);
create index ddock_events_video on public.ddock_publication_events(video_id,created_at desc);
create index ddock_events_revision on public.ddock_publication_events(revision_id);
create index ddock_videos_active on public.ddock_videos(video_id,active_revision);
alter table public.ddock_videos enable row level security;
alter table public.ddock_content_revisions enable row level security;
alter table public.ddock_content_assets enable row level security;
alter table public.ddock_publication_events enable row level security;
revoke all on public.ddock_videos,public.ddock_content_revisions,public.ddock_content_assets,public.ddock_publication_events from anon,authenticated;
grant all on public.ddock_videos,public.ddock_content_revisions,public.ddock_content_assets,public.ddock_publication_events to service_role;
grant usage,select on sequence public.ddock_publication_events_id_seq to service_role;

create function public.ddock_begin_publication(p_manifest jsonb,p_hash text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_video text:=p_manifest->>'video_id'; v_id uuid:=(p_manifest->>'revision_id')::uuid; v_existing public.ddock_content_revisions; a jsonb;
begin
 if p_manifest->>'schema_version'<>'ddock_publication_v1' or jsonb_array_length(p_manifest->'validation'->'errors')<>0 then raise exception 'invalid manifest'; end if;
 insert into public.ddock_videos(video_id) values(v_video) on conflict do nothing;
 -- Lock orders match commit/change and serialize concurrent attempts for this video.
 perform 1 from public.ddock_videos where video_id=v_video for update;
 select * into v_existing from public.ddock_content_revisions where id=v_id;
 if found then
  if v_existing.manifest_hash<>p_hash or v_existing.manifest<>p_manifest then raise exception using errcode='23505',message='request payload differs'; end if;
  return jsonb_build_object('revision_id',v_id,'state',v_existing.state);
 end if;
 insert into public.ddock_content_revisions(id,video_id,expected_revision,manifest,manifest_hash)
 values(v_id,v_video,(p_manifest->>'expected_revision')::uuid,p_manifest,p_hash);
 for a in select value from jsonb_array_elements(p_manifest->'assets') loop
  insert into public.ddock_content_assets(revision_id,asset_id,logical_path,sha256,byte_size)
  values(v_id,a->>'id',a->>'logical_path',a->>'sha256',(a->>'size')::integer);
 end loop;
 insert into public.ddock_publication_events(video_id,revision_id,event) values(v_video,v_id,'staged');
 return jsonb_build_object('revision_id',v_id,'state','staging');
end $$;

create function public.ddock_verify_asset(p_revision uuid,p_asset text,p_hash text) returns jsonb
language plpgsql security invoker set search_path='' as $$
begin
 update public.ddock_content_assets set verified=true where revision_id=p_revision and asset_id=p_asset and sha256=p_hash;
 if not found then raise exception 'asset mismatch'; end if;
 return jsonb_build_object('verified',true);
end $$;

create function public.ddock_commit_publication(p_revision uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.ddock_content_revisions; v public.ddock_videos;
begin
 select * into r from public.ddock_content_revisions where id=p_revision;
 if not found then raise exception 'revision missing'; end if;
 select * into v from public.ddock_videos where video_id=r.video_id for update;
 if r.state='ready' then
  -- Idempotent retry never republishes a version that has since been replaced/retracted.
  return jsonb_build_object('revision_id',r.id,'state',v.state,'active_revision',v.active_revision,'already_committed',true);
 end if;
 if v.active_revision is distinct from r.expected_revision then raise exception using errcode='40001',message='public version changed'; end if;
 if not exists(select 1 from public.ddock_content_assets where revision_id=r.id)
 or exists(select 1 from public.ddock_content_assets where revision_id=r.id and not verified) then raise exception 'assets not verified'; end if;
 update public.ddock_content_revisions set state='ready' where id=r.id;
 update public.ddock_videos set state='published',active_revision=r.id,published_at=now(),updated_at=now() where video_id=r.video_id;
 insert into public.ddock_publication_events(video_id,revision_id,previous_revision,event) values(r.video_id,r.id,v.active_revision,'published');
 return jsonb_build_object('revision_id',r.id,'state','published','active_revision',r.id);
end $$;

create function public.ddock_change_publication(p_video text,p_expected uuid,p_target uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v public.ddock_videos;
begin
 select * into v from public.ddock_videos where video_id=p_video for update;
 if not found or v.active_revision is distinct from p_expected then raise exception using errcode='40001',message='public version changed'; end if;
 if p_target is not null and not exists(select 1 from public.ddock_content_revisions where id=p_target and video_id=p_video and state='ready') then raise exception 'invalid restore target'; end if;
 update public.ddock_videos set state=case when p_target is null then 'unpublished' else 'published' end,
 active_revision=p_target,updated_at=now() where video_id=p_video;
 insert into public.ddock_publication_events(video_id,revision_id,previous_revision,event)
 values(p_video,p_target,v.active_revision,case when p_target is null then 'unpublished' else 'restored' end);
 return jsonb_build_object('video_id',p_video,'state',case when p_target is null then 'unpublished' else 'published' end,'active_revision',p_target);
end $$;

create function public.ddock_read_catalog() returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('video_id',v.video_id,'state',v.state,'active_revision',v.active_revision,'published_at',v.published_at,
 'manifest',case when v.state='published' then r.manifest else null end) order by v.published_at desc nulls last),'[]'::jsonb)
 from public.ddock_videos v left join public.ddock_content_revisions r on r.id=v.active_revision where v.state<>'staging';
$$;
revoke execute on function public.ddock_begin_publication(jsonb,text),public.ddock_verify_asset(uuid,text,text),public.ddock_commit_publication(uuid),public.ddock_change_publication(text,uuid,uuid),public.ddock_read_catalog() from public,anon,authenticated;
grant execute on function public.ddock_begin_publication(jsonb,text),public.ddock_verify_asset(uuid,text,text),public.ddock_commit_publication(uuid),public.ddock_change_publication(text,uuid,uuid),public.ddock_read_catalog() to service_role;

-- Bucket metadata creation is supported via SQL; object bytes use the Storage API.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
 ('ddock-content-images','ddock-content-images',false,3145728,array['image/jpeg']),
 ('ddock-admin-archives','ddock-admin-archives',false,3145728,array['application/json']);
