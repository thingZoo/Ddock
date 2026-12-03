-- Rolled-back integration checks. Leaves no content or test rows behind.
begin;
set local role service_role;
do $$
declare
 video text:='verification-'||gen_random_uuid()::text;
 first_id uuid:=gen_random_uuid(); second_id uuid:=gen_random_uuid(); third_id uuid:=gen_random_uuid();
 m jsonb; result jsonb; blocked boolean;
begin
 m:=jsonb_build_object('schema_version','ddock_publication_v1','video_id',video,'revision_id',first_id,'expected_revision',null,
 'validation',jsonb_build_object('errors','[]'::jsonb),'assets',jsonb_build_array(jsonb_build_object('id','asset-0','logical_path','images/PART-01.jpg','sha256',repeat('a',64),'size',123)));
 perform public.ddock_begin_publication(m,repeat('a',64));
 if exists(select 1 from jsonb_array_elements(public.ddock_read_catalog()) r where r->>'video_id'=video) then raise exception 'staging leaked into catalog'; end if;
 blocked:=false;
 begin perform public.ddock_commit_publication(first_id); exception when others then blocked:=true; end;
 if not blocked then raise exception 'unverified assets committed'; end if;
 perform public.ddock_begin_publication(m,repeat('a',64));
 blocked:=false;
 begin perform public.ddock_begin_publication(m||jsonb_build_object('changed',true),repeat('b',64)); exception when unique_violation then blocked:=true; end;
 if not blocked then raise exception 'idempotency mismatch accepted'; end if;
 perform public.ddock_verify_asset(first_id,'asset-0',repeat('a',64));
 perform public.ddock_commit_publication(first_id);
 if not exists(select 1 from public.ddock_videos where video_id=video and state='published' and active_revision=first_id) then raise exception 'first commit failed'; end if;
 m:=m||jsonb_build_object('revision_id',second_id,'expected_revision',first_id);
 perform public.ddock_begin_publication(m,repeat('b',64));
 perform public.ddock_verify_asset(second_id,'asset-0',repeat('a',64));
 perform public.ddock_commit_publication(second_id);
 m:=m||jsonb_build_object('revision_id',third_id,'expected_revision',first_id);
 perform public.ddock_begin_publication(m,repeat('c',64));
 perform public.ddock_verify_asset(third_id,'asset-0',repeat('a',64));
 blocked:=false;
 begin perform public.ddock_commit_publication(third_id); exception when sqlstate 'PT409' then blocked:=true; end;
 if not blocked then raise exception 'stale edit overwrote public version'; end if;
 perform public.ddock_change_publication(video,second_id,null);
 perform public.ddock_commit_publication(second_id);
 if not exists(select 1 from public.ddock_videos where video_id=video and state='unpublished' and active_revision is null) then raise exception 'retry resurrected withdrawn content'; end if;
 perform public.ddock_change_publication(video,null,first_id);
 if not exists(select 1 from public.ddock_videos where video_id=video and state='published' and active_revision=first_id) then raise exception 'restore failed'; end if;
 if (select count(*) from public.ddock_videos where video_id=video)<>1 then raise exception 'duplicate video'; end if;
end $$;
rollback;
select 'passed: staging isolation, incomplete upload, idempotency, commit, revision conflict, withdrawal, retry safety, restore, uniqueness' as verification;
