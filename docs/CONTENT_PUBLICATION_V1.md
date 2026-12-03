# D:ock 콘텐츠 발행·조회 연결

운영 기준은 `b234194d721f724c8318793f4e079135c50a1086`이다. 로컬 관리자 브랜치의 기존 기능과 미커밋 작업을 별도 체크아웃에 복사해 보존했다. 운영 브랜치 병합·push·Vercel 배포는 수행하지 않는다.

## 구성

로컬 관리자 → 인증된 `/api/admin/publication` → Python 최종 검증 → HMAC 인증 `/api/publications` → Supabase 비공개 저장 → DB 공개 포인터 전환 순서다. 사용자 목록 `/api/videos`, 상세 `/videos/{video_id}`, JPG `/api/content-assets/{video_id}/{revision}/{asset_id}`는 로컬 생성 서버를 호출하지 않는다.

기존 `ddock_content_v0.1`, `toPublishedCandidate`, 사용자 화면 변환기와 다운로드 기능을 재사용한다. 사용자 화면에는 `Course`와 목록용 데이터만 전달하며, 검수자·생성 로그·원본 자료·검수 큐를 전달하지 않는다. AI 생성 상태, 승인 기록, 서비스 게시 상태는 각각 별도 필드로 유지한다. 레거시 slug는 기존 코스의 `id → youtubeId` 데이터 관계로 호환한다.

## 데이터와 이미지

- `ddock_videos`: 영상당 한 행, 현재 공개 포인터와 게시 상태.
- `ddock_content_revisions`: 수정 불가한 발행 manifest 및 JSON, 승인·검증 증명.
- `ddock_content_assets`: revision별 파일 해시·크기·검증 여부.
- `ddock_publication_events`: 발행·취소·복구 이력.
- private bucket `ddock-content-images`: 실제 JPG.
- private bucket `ddock-admin-archives`: 검수본·전처리·수집·생성 자료 및 검증 기록.

전송 파일은 각각 3MB 이하, 한 revision의 자산은 200개 이하로 제한한다. 제한을 초과하면 기존 공개본과 로컬 결과를 유지한 채 발행을 중단한다. 대규모 원본 자료 분할 전송은 별도 확장 대상이다.

콘텐츠 내부의 `images/PART-01.jpg`를 manifest의 Storage object key에 연결한다. 화면 변환 단계에서만 사용자 이미지 API 주소로 해석한다. `/generated-content/...`는 로컬 파일을 읽는 호환 입력이며, URL로 치환하거나 원래 초안을 덮어쓰지 않는다. 새 이미지 선택은 파일 해시를 포함한 이름을 사용하여 기존 선택 파일을 보존하고 승인을 무효화한다.

원본 수집·전처리 파일은 실행 폴더에서 원래 바이트로 보관한다. 수동으로 가져온 전처리 JSON도 원문 텍스트를 유지한다. 생성기에 `source_preprocessed_sha256`가 있으면 Python에서 같은 원본인지 확인한다. 발화 ID·시간 참조는 전처리 자료와 대조한다. 원문·raw segment·provenance·creator chapter를 정규화 결과로 덮어쓰지 않는다.

브라우저 JSON 전송이 `1.0`을 `1`로 표현한 경우에는 원본 바이트를 그대로 보관하면서 Decimal로 모든 값의 수치 동등성을 확인한 전송 해시만 허용한다. 숫자 정밀도 손실이나 Boolean·숫자 교환은 허용하지 않는다.

## 인증과 검증

로컬 관리자 세션과 동일 출처 검사를 통과해야 발행할 수 있다. 서버 사이 요청에는 시간·메서드·경로·본문 해시를 묶은 HMAC 서명을 사용한다. `DDOCK_PUBLISH_KEY`는 최소 32자이며 브라우저와 AI 생성 자식 프로세스에 전달하지 않는다. Supabase 키·Postgres 환경변수도 생성 프로세스에서 제거한다.

Python의 기존 검수·발행 validator를 그대로 호출하고, 전송할 후보가 검수본의 정확한 발행 투영인지 비교한다. 해소한 검수 항목은 검증용 복사본에서만 제외하고 원래 큐와 해결 기록은 관리자 보관 자료에 남긴다. 사용자 구조 guard와 화면 변환 검사도 실행한다. 검증기와 계약의 SHA-256을 서버 코드에 고정해 다른 버전의 검증 증명을 거부한다.

테이블은 RLS를 켜고 `anon`·`authenticated`의 권한을 회수했다. RPC는 `security invoker`이며 `service_role`만 실행할 수 있다. 정책 없음에 대한 Supabase의 INFO는 서버 전용 테이블 설계에 해당한다. JPG도 public bucket에 두지 않는다.

## 실패·수정·취소·복구

관리자 승인 내용은 로컬 `publication-snapshots`에 원자적으로 저장한다. 같은 요청 ID의 재전송은 같은 스냅샷을 사용하며, 다른 본문으로 재사용하면 거부한다. 준비 중 장애의 임시 자료도 이 비공개 폴더에 남는다.

각 파일은 변경 없이 업로드하고 다시 내려받아 SHA-256을 대조한다. 업로드 응답이 유실됐으면 기존 object를 읽어 일치하는지 확인한다. JSON·이미지·필수 보관 자료가 모두 확인된 후에만 DB 트랜잭션으로 공개 포인터를 전환한다. 새 staging 상태는 기존 코스의 공개 여부를 바꾸지 않는다.

수정은 새 revision을 추가한다. 예상 공개 포인터와 실제 포인터가 다르면 `409`로 거부한다. 게시 취소는 포인터를 비우고 tombstone을 유지하므로 정적 fallback이 영상을 다시 노출하지 않는다. 이전 버전 복구는 자산과 현재 검증기 호환성을 확인하고 포인터만 바꾼다. 이미 완료된 옛 요청 재시도는 취소·교체된 콘텐츠를 재게시하지 않는다.

목록·상세·게시 상태 조회는 `no-store`이고 상세는 동적 라우트다. 목록과 상세는 창 포커스·페이지 복귀 시 갱신한다. 상세 내부 캐치업과 스크립트는 하나의 revision으로 묶으며 revision이 바뀌면 화면 상태를 초기화한다. 진행률은 영상·revision으로 구분하되 기존 레거시 저장 키는 유지한다. 이미지 API는 영상이 게시 중인지 확인하고 승인된 revision의 이미지에만 접근을 허용한다. 이미 내려받은 데이터의 소급 회수는 보장하지 않는다.

## 환경 설정과 실행

서버 환경: `SUPABASE_URL`, `SUPABASE_SECRET_KEY` 또는 기존 `SUPABASE_SERVICE_ROLE_KEY`, `DDOCK_PUBLISH_KEY`.

로컬 발행 환경: `DDOCK_PUBLISH_ORIGIN`, 위와 동일한 `DDOCK_PUBLISH_KEY`, `DDOCK_PUBLICATION_PYTHON` 또는 기존 `DDOCK_LOCAL_PYTHON`, 기존 `DDOCK_ADMIN_ACCESS_CODE`.

로컬 검증에서는 사용자 서버를 `127.0.0.1:3121`, 관리자 서버를 `127.0.0.1:3120`으로 분리했다. 운영 연결 시 `DDOCK_PUBLISH_ORIGIN`을 실제 사용자 사이트의 HTTPS origin으로 바꾸고 같은 발행 키를 Vercel 서버 Secret으로 등록해야 한다. 키를 채팅·Git·명령행 인자로 전달하지 않는다. 기존 Supabase 운영 Secret을 읽어 로컬로 복사하지 않는다.

```sh
npm run build
node scripts/start-user-test.mjs
# 별도 터미널
npx next dev -p 3120 --hostname 127.0.0.1
```

검증 스크립트는 로컬 검증 서버를 대상으로 한다. 실제 운영 주소로 변경하여 실행하지 않는다.

```sh
node --import ./scripts/typescript-loader.mjs --test src/lib/admin-content-review/admin-content-review.test.ts src/lib/published-content/adapter.test.ts src/lib/publication/publication.test.ts scripts/import-published-content.test.mjs
node --import ./scripts/typescript-loader.mjs scripts/test-publication-e2e.mjs
node --import ./scripts/typescript-loader.mjs scripts/test-publisher-independence.mjs
```

DB 재현 순서는 `db/publication.sql` → `db/publication-conflict.sql`이다. 이미 해당 migration이 적용된 DB에는 초기 SQL을 중복 실행하지 않는다. `db/verify-publication.sql`은 임시 검증 행을 트랜잭션에서 롤백한다.

## 범위와 운영 배포 전 확인

댓글 본문·채널 프로필 이미지 수집·통계 자동 갱신은 구현 범위에서 제외한다. 수집기에 있는 `comment_count`는 기존 최종 콘텐츠 계약에 없으므로 이번에는 추가하지 않는다. 사용자 화면에 없는 숫자를 만들지 않는다.

운영 배포 전 코드·검증 결과를 사용자에게 보여주고, 발행 키 등록·대상 커밋·최종 브랜치를 확인한다. 운영 main에 push하거나 배포한 뒤 검증하는 방식으로 진행하지 않는다. Supabase Free의 비활동 일시 중지와 용량 한도는 별도 운영 조건이며, 로컬 서버 종료와는 무관하다.
