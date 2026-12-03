# 구현 및 검증 결과 — 2026-12-03

## 완료 범위

관리자 승인 → Python 최종 검증 → 인증된 서비스 발행 API → 실제 Supabase JSON·JPG·원본 보관 → 공개 포인터 전환 → 홈·발견·동일 영상 상세 → 캐치업·스크립트를 구현했다. 수정 발행, 요청 재시도, 게시 취소, 이전 버전 복구를 포함한다. 기존 JSON 다운로드와 운영 사용자 화면의 컴포넌트를 유지했다.

## 코드·기존 작업 보존

- 구현 브랜치: `codex/content-publication`.
- 운영 기준: `b234194d721f724c8318793f4e079135c50a1086`.
- 기존 로컬 브랜치: `feature/local-ai-admin-draft`, `f0153bd808ffe47a8b0ce7a77b93ba6b49c53667`.
- 기존 체크아웃의 변경·미추적 파일 29개를 SHA-256으로 대조하여 보존을 확인했다. 원본 체크아웃은 수정하지 않았다.
- Ddock의 `preprocessor.py`, `v0315_1_patch.py`, `run.command`, `v0316_extension.py`는 원본 Ddock 체크아웃과 동일하다.
- 운영 브랜치 병합·push·Vercel 운영 배포는 하지 않았다.

## 검증

| 검사 | 결과 |
| --- | --- |
| v0.3.15/15.1 기존 회귀 4개 스크립트 | 45개 통과 |
| 기존 관리자·사용자 변환·JSON 가져오기 + 새 발행 검사 | 77개 통과 |
| Python curation·orchestrator·generator | 236개 실행, 235개 통과, 기존 선택 검사 1개 skip |
| 새 발행 코드 ESLint | 오류·경고 없음 |
| Next.js 프로덕션 빌드·TypeScript | 통과 |
| DB 트랜잭션 검증 | staging 격리, 미완료 업로드, 중복 요청, 수정 충돌, 취소, 재시도, 복구, 영상 유일성 통과; 검증 행 롤백 |
| 실제 Supabase + 브라우저 통합 검사 | 16개 통과 |
| 관리자 서버 종료 후 독립 조회 | 사용자 목록·상세·JPG 모두 HTTP 200 |
| 배포 파일 추적 검사 | 환경변수 파일·내부 실행 결과·발행 스냅샷·로컬 생성 이미지 포함 0개 |
| 브라우저 JavaScript 검사 | 실제 비밀키 값 포함 0개 |

통합 검사는 실제 비공개 bucket에 JPG를 전송하고 저장된 바이트를 대조했다. 익명 public Storage URL로 해당 JPG를 가져올 수 없는 것도 확인했다. 전체 원본·provenance 보관 자료를 다시 조회해 일치 여부를 확인했다. 브라우저에서 홈·발견 카드, 상세 라우트와 플레이어에 전달된 영상 ID가 일치하며 캐치업·스크립트가 표시되는지 검사했다. 외부 YouTube SDK는 테스트 대역으로 교체했으므로 실제 YouTube 재생 가능 여부를 검증했다고 주장하지 않는다. 새 AI 생성 실행은 이번 발행·조회 검증 범위에 포함하지 않았다.

실제 Supabase 프로젝트에는 `ddock_` 테이블 4개와 private bucket 2개를 구성했다. 익명 내부 데이터 조회·발행 함수 실행 권한은 없다. 테스트용 콘텐츠는 모두 게시 취소했고 이력과 비공개 자산은 남겼다. 실제 서비스용 영상은 발행하지 않았다.

Supabase Advisor의 보안 알림은 서버 전용 테이블의 RLS 정책 없음 INFO 4개이며, `anon`·`authenticated` 권한을 회수한 의도된 구성이다. [해당 INFO 설명](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy). 성능 알림은 새 이벤트 인덱스의 미사용 INFO 2개다. [해당 INFO 설명](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).

## 검토 자료

- `artifacts/publication/admin.png`: 관리자 발행·승인·게시 상태.
- `artifacts/publication/catchup.png`: 게시된 콘텐츠의 모바일 상세.
- `artifacts/publication/script.png`: 같은 revision의 스크립트.
- `artifacts/publication/e2e-result.json`: 통합 검사와 관리자 종료 후 조회 결과.
- `docs/CONTENT_PUBLICATION_V1.md`: 저장·인증·원본 보존·캐시·실패 처리·실행 안내.

관리자 캡처의 영상은 테스트 fixture다. 운영 콘텐츠의 실제 생성·검수 결과를 임의로 승인하지 않았다.

## 운영 반영 전 남은 작업

이 결과를 사용자에게 보여준 뒤, 구현 커밋의 운영 반영과 `DDOCK_PUBLISH_KEY` 서버 Secret 등록, 로컬의 `DDOCK_PUBLISH_ORIGIN` 전환을 진행한다. 첫 실제 콘텐츠의 발행은 사람이 검수한 자료로 실행해야 한다. 게시 이후 콘텐츠 추가·수정에는 재배포가 필요하지 않다.

댓글 본문·채널 프로필 이미지 수집·통계 자동 갱신은 후속 범위다. 댓글 수는 수집기에 있으나 기존 최종 JSON 계약에서 제외되는 상태를 유지했다. 단일 파일 3MB 및 revision당 자산 200개 제한과 Supabase Free의 비활동 일시 중지는 별도 운영 조건이다.

## 자동 승인 검토 기록

대상이 확정되지 않은 최신 staging revision에 commit 함수를 호출하는 진단이 자동 승인 검토에서 거부됐다. 해당 진단은 실행하지 않았다. 이후 로컬 실패 기록과 읽기 전용 DB 조회로 검증용 revision과 거부 조건을 먼저 증명한 뒤, 그 특정 테스트 대상에 한정해 응답 처리를 수정·검증했다. 이 사유로 남은 차단 작업은 없다.
