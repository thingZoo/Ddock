-- Use an explicit HTTP conflict, not a transaction serialization failure.
create or replace function public.ddock_commit_publication(p_revision uuid) returns jsonb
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
 if v.active_revision is distinct from r.expected_revision then raise exception using errcode='PT409',message='public version changed'; end if;
 if not exists(select 1 from public.ddock_content_assets where revision_id=r.id)
 or exists(select 1 from public.ddock_content_assets where revision_id=r.id and not verified) then raise exception 'assets not verified'; end if;
 update public.ddock_content_revisions set state='ready' where id=r.id;
 update public.ddock_videos set state='published',active_revision=r.id,published_at=now(),updated_at=now() where video_id=r.video_id;
 insert into public.ddock_publication_events(video_id,revision_id,previous_revision,event) values(r.video_id,r.id,v.active_revision,'published');
 return jsonb_build_object('revision_id',r.id,'state','published','active_revision',r.id);
end $$;

create or replace function public.ddock_change_publication(p_video text,p_expected uuid,p_target uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v public.ddock_videos;
begin
 select * into v from public.ddock_videos where video_id=p_video for update;
 if not found or v.active_revision is distinct from p_expected then raise exception using errcode='PT409',message='public version changed'; end if;
 if p_target is not null and not exists(select 1 from public.ddock_content_revisions where id=p_target and video_id=p_video and state='ready') then raise exception 'invalid restore target'; end if;
 update public.ddock_videos set state=case when p_target is null then 'unpublished' else 'published' end,
 active_revision=p_target,updated_at=now() where video_id=p_video;
 insert into public.ddock_publication_events(video_id,revision_id,previous_revision,event)
 values(p_video,p_target,v.active_revision,case when p_target is null then 'unpublished' else 'restored' end);
 return jsonb_build_object('video_id',p_video,'state',case when p_target is null then 'unpublished' else 'published' end,'active_revision',p_target);
end $$;
