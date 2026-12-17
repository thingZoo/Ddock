from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import traceback
from contextlib import nullcontext
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

from ddock_admin_skill_generator import (
    DEFAULT_MODEL,
    generate_admin_skill_review,
    validate_preprocessed_input,
)
from ddock_content_validator import validate_ddock_content_review
from ddock_admin_screenshot_generator import generate_review_screenshot_candidates
from youtube_acquisition_runtime import (
    AcquisitionRuntimeError,
    collect_from_youtube,
    extract_video_id,
    preprocessing_eligible,
)
from translation_transport_guard import translation_transport_guard
from preprocessing_checkpoints import checkpoint_key, json_sha, load_checkpoint, write_checkpoint


RUN_SCHEMA_VERSION = "ddock_youtube_admin_run_v0.1"
STAGES = (
    "COLLECTING",
    "PREPROCESSING",
    "ANALYZING",
    "GENERATING_STEPS",
    "GENERATING_VIDEO_DETAIL",
    "FINALIZING",
    "GENERATING_IMAGES",
    "COMPLETED",
    "COMPLETED_WITH_REVIEW",
    "FAILED",
)

Collector = Callable[[str, str, Optional[Callable[[dict[str, Any]], None]]], dict[str, Any]]
Preprocessor = Callable[[dict[str, Any], str, Callable[[str], None]], dict[str, Any]]
ReviewGenerator = Callable[
    [dict[str, Any], dict[str, Any], str, Callable[[str, dict[str, Any]], None]],
    dict[str, Any],
]
ScreenshotGenerator = Callable[
    [dict[str, Any], Path, Optional[Callable[[dict[str, Any]], None]]],
    dict[str, Any],
]


class OrchestrationError(RuntimeError):
    def __init__(self, stage: str, key: str, message: str) -> None:
        super().__init__(message)
        self.stage = stage
        self.key = key


def redact_sensitive_text(value: object, secrets: tuple[str, ...] = ()) -> str:
    text = str(value)
    for secret in secrets:
        if secret:
            text = text.replace(secret, "[REDACTED]")
    text = re.sub(r"AIza[0-9A-Za-z_-]{35}", "[REDACTED]", text)
    text = re.sub(r"(?i)([?&]key=)[^&\s]+", r"\1[REDACTED]", text)
    return text


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def atomic_write_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temporary, path)


def validate_youtube_url(value: str) -> str:
    value = str(value or "").strip()
    if not value:
        raise OrchestrationError("COLLECTING", "invalid_youtube_url", "YouTube 링크를 입력해 주세요.")
    try:
        return extract_video_id(value)
    except AcquisitionRuntimeError as exc:
        raise OrchestrationError("COLLECTING", "invalid_youtube_url", str(exc)) from exc


def require_local_runtime_enabled(environment: Mapping[str, str]) -> None:
    if environment.get("DDOCK_ENABLE_LOCAL_AI") != "1":
        raise OrchestrationError(
            "ANALYZING",
            "local_ai_disabled",
            "DDOCK_ENABLE_LOCAL_AI=1로 실행해 주세요.",
        )


def _new_manifest(video_id: str, source_url: str, model: str) -> dict[str, Any]:
    return {
        "schema_version": RUN_SCHEMA_VERSION,
        "video_id": video_id,
        "source_url": source_url,
        "started_at": utc_now(),
        "completed_at": None,
        "status": "COLLECTING",
        "stage": "COLLECTING",
        "stage_history": [{"stage": "COLLECTING", "at": utc_now()}],
        "elapsed_seconds": 0,
        "stages": {
            "collector": "running",
            "preprocessing": "pending",
            "curation": "pending",
            "video_detail": "pending",
            "images": "pending",
        },
        "model": model,
        "model_calls": 0,
        "external_api_calls": 0,
        "external_ai_api_calls": 0,
        "source_acquisition_network_used": False,
        "error_stage": None,
        "error_key": None,
        "error_message": None,
        "output_review_path": None,
        "artifacts": {},
    }


class RunState:
    def __init__(
        self,
        directory: Path,
        manifest: dict[str, Any],
        *,
        secrets: tuple[str, ...] = (),
    ) -> None:
        self.directory = directory
        self.manifest_path = directory / "run_manifest.json"
        self.started = time.monotonic()
        self.manifest = manifest
        self.secrets = secrets
        self.write()

    def write(self) -> None:
        self.manifest["elapsed_seconds"] = round(time.monotonic() - self.started, 3)
        atomic_write_json(self.manifest_path, self.manifest)

    def stage(self, stage: str) -> None:
        if stage not in STAGES:
            raise ValueError(f"unknown orchestration stage: {stage}")
        self.manifest["stage"] = stage
        self.manifest["status"] = stage
        history = self.manifest.setdefault("stage_history", [])
        if not history or history[-1].get("stage") != stage:
            history.append({"stage": stage, "at": utc_now()})
        self.write()

    def artifact(self, name: str, path: Path) -> None:
        self.manifest["artifacts"][name] = str(path.resolve())
        self.write()

    def fail(self, error: Exception) -> None:
        if isinstance(error, OrchestrationError):
            stage = error.stage
            key = error.key
        else:
            stage = str(self.manifest.get("stage") or "FAILED")
            key = type(error).__name__
        stage_key = {
            "COLLECTING": "collector",
            "PREPROCESSING": "preprocessing",
            "ANALYZING": "curation",
            "GENERATING_STEPS": "curation",
            "GENERATING_VIDEO_DETAIL": "video_detail",
            "FINALIZING": "curation",
            "GENERATING_IMAGES": "images",
        }.get(stage)
        if stage_key:
            self.manifest["stages"][stage_key] = "failed"
        self.manifest.update(
            {
                "status": "FAILED",
                "stage": "FAILED",
                "completed_at": utc_now(),
                "error_stage": stage,
                "error_key": key,
                "error_message": redact_sensitive_text(error, self.secrets),
            }
        )
        history = self.manifest.setdefault("stage_history", [])
        if not history or history[-1].get("stage") != "FAILED":
            history.append({"stage": "FAILED", "at": utc_now()})
        self.write()


def _load_preprocessing_core() -> Any:
    from v0315_1_patch import apply as apply_baseline
    from v0316_extension import apply as apply_extension

    return apply_extension(apply_baseline())


def _default_collector(
    source_url: str,
    api_key: str,
    progress: Callable[[dict[str, Any]], None] | None,
) -> dict[str, Any]:
    return collect_from_youtube(
        source_url,
        api_key,
        preferred_languages=["ko", "en"],
        progress_callback=progress,
    )


def _default_preprocessor(
    collection: dict[str, Any],
    model: str,
    progress: Callable[[Any], None],
    diagnostics_dir: Optional[Path] = None,
    resume_directory: Optional[Path] = None,
) -> dict[str, Any]:
    core = _load_preprocessing_core()
    needs_translation = bool(core.translation_required_for_source(collection))

    def preprocessing_progress(event: dict[str, Any]) -> None:
        progress(event)

    try:
        namespace = json_sha(checkpoint_key(collection, model))
    except (OSError, ValueError, TypeError):
        namespace = ""
    guard = translation_transport_guard(core, diagnostics_dir, resume_dir=(resume_directory / "02_translation_transport") if resume_directory else None, cache_namespace=namespace) if needs_translation else nullcontext()
    with guard:
        return core.build_preprocessing_draft(
            collection,
            chapter_index=0,
            translate_foreign_to_korean=needs_translation,
            translation_local_model=model,
            translation_scope="whole_video",
            progress_callback=preprocessing_progress,
        )


def _default_generator(
    preprocessed: dict[str, Any],
    collection: dict[str, Any],
    model: str,
    progress: Callable[[str, dict[str, Any]], None],
    resume_from: Path | None = None,
) -> dict[str, Any]:
    core = _load_preprocessing_core()
    return generate_admin_skill_review(
        preprocessed,
        collection,
        core=core,
        model_name=model,
        progress=progress,
        resume_from=resume_from,
    )


def _generator_stage(stage: str) -> str:
    if stage in {"writing_steps", "repairing_steps"}:
        return "GENERATING_STEPS"
    if stage == "writing_video_detail":
        return "GENERATING_VIDEO_DETAIL"
    if stage in {"finalizing", "complete"}:
        return "FINALIZING"
    return "ANALYZING"


def run_youtube_to_admin_draft(
    source_url: str,
    run_directory: Path | str,
    *,
    youtube_api_key: str,
    model_name: str = DEFAULT_MODEL,
    collector: Collector | None = None,
    preprocessor: Preprocessor | None = None,
    generator: ReviewGenerator | None = None,
    screenshot_generator: ScreenshotGenerator | None = None,
    resume_from: Path | str | None = None,
) -> dict[str, Any]:
    """Connect the accepted collector, preprocessor and local generator without merging them."""
    video_id = validate_youtube_url(source_url)
    directory = Path(run_directory).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    state = RunState(
        directory,
        _new_manifest(video_id, source_url, model_name),
        secrets=(youtube_api_key,),
    )
    log_path = directory / "run.log"
    log_path.touch(exist_ok=True)
    state.artifact("log", log_path)

    try:
        previous = Path(resume_from).resolve() if resume_from else None
        if previous and (previous.parent != directory.parent or previous == directory):
            raise OrchestrationError("COLLECTING", "invalid_resume_directory", "같은 영상의 이전 작업만 이어갈 수 있습니다.")
        if not previous and not str(youtube_api_key or "").strip():
            raise OrchestrationError(
                "COLLECTING",
                "youtube_api_key_missing",
                "YOUTUBE_DATA_API_KEY가 필요합니다.",
            )
        state.manifest["source_acquisition_network_used"] = previous is None
        state.stage("COLLECTING")
        collect_fn = collector or _default_collector
        try:
            if previous:
                prior_manifest = json.loads((previous / "run_manifest.json").read_text())
                if prior_manifest.get("status") not in {"FAILED", "COMPLETED", "COMPLETED_WITH_REVIEW"}:
                    raise ValueError("진행 중인 작업은 완료되거나 중단된 뒤 이어갈 수 있습니다.")
                collection = json.loads((previous / "01_collection.json").read_text())
                if (collection.get("metadata") or {}).get("video_id") != video_id:
                    raise ValueError("저장된 원본의 영상 ID가 다릅니다.")
                state.manifest["resumed_from_run"] = previous.name
            else:
                collection = collect_fn(source_url, youtube_api_key, lambda _event: state.write())
        except Exception as exc:
            raise OrchestrationError(
                "COLLECTING", "source_acquisition_failed", str(exc)
            ) from exc
        if not preprocessing_eligible(collection):
            raise OrchestrationError(
                "COLLECTING",
                "usable_transcript_missing",
                "사용 가능한 YouTube 스크립트를 가져오지 못했어요.",
            )
        collection_path = directory / "01_collection.json"
        atomic_write_json(collection_path, collection)
        state.artifact("collection", collection_path)
        state.manifest["stages"]["collector"] = "completed"

        state.manifest["stages"]["preprocessing"] = "running"
        state.stage("PREPROCESSING")
        try:
            key = checkpoint_key(collection, model_name)
            write_checkpoint(directory, key)
        except (OSError, ValueError, TypeError):
            key = None
            state.manifest["checkpoint_warning"] = "재사용 검증 정보를 저장하지 못해 기존 정밀 처리로 진행합니다."
        cached = load_checkpoint(previous, key) if previous and key is not None else None
        def preprocessing_progress(event: Any) -> None:
            details = event if isinstance(event, dict) else {"stage": str(event)}
            previous = state.manifest.get("preprocessing_progress") or {}
            state.manifest["preprocessing_progress"] = {**previous, **{key: details[key] for key in ("event", "stage", "batch_index", "total_batches", "completed_steps", "total_steps", "target_row_count") if key in details}}
            state.write()
        try:
            if cached is not None:
                preprocessed = cached
                state.manifest["preprocessing_cache_hit"] = True
                preprocessing_progress({"stage": "저장된 정밀 전처리 결과 재사용"})
            elif preprocessor is None:
                preprocessed = _default_preprocessor(collection, model_name, preprocessing_progress, directory / "02_translation_transport", previous)
            else:
                preprocessed = preprocessor(collection, model_name, preprocessing_progress)
            preprocessed = validate_preprocessed_input(preprocessed)
        except Exception as exc:
            raise OrchestrationError(
                "PREPROCESSING", "preprocessing_failed", str(exc)
            ) from exc
        finally:
            transport_summary = directory / "02_translation_transport" / "summary.json"
            if transport_summary.exists():
                try:
                    details = json.loads(transport_summary.read_text(encoding="utf-8"))
                    state.manifest["preprocessing_model_calls"] = int(details.get("generation_calls") or 0)
                    state.manifest["model_calls"] = state.manifest["preprocessing_model_calls"]
                    state.artifact("translation_transport", transport_summary)
                except (OSError, ValueError, TypeError):
                    pass
        preprocessing_path = directory / "02_preprocessed.json"
        atomic_write_json(preprocessing_path, preprocessed)
        if key is not None:
            try: write_checkpoint(directory, key, completed=True)
            except OSError: state.manifest["checkpoint_warning"] = "전처리 결과는 보존했지만 재사용 검증 정보를 저장하지 못했습니다."
        state.artifact("preprocessed", preprocessing_path)
        state.manifest["preprocessing_utterance_count"] = len(
            preprocessed.get("normalized_utterances") or []
        )
        preprocessing_model_calls = int(
            (preprocessed.get("runtime_generation_metrics") or {}).get(
                "total_generation_calls"
            )
            or 0
        )
        if cached is not None:
            preprocessing_model_calls = 0
        state.manifest["preprocessing_model_calls"] = preprocessing_model_calls
        state.manifest["stages"]["preprocessing"] = "completed"

        generation_directory = directory / "03_generation"
        generation_directory.mkdir(parents=True, exist_ok=True)
        state.artifact("generation", generation_directory)
        previous_dump = os.environ.get("DDOCK_ADMIN_SKILL_DUMP_RAW")
        os.environ["DDOCK_ADMIN_SKILL_DUMP_RAW"] = str(generation_directory)
        state.manifest["stages"]["curation"] = "running"
        state.stage("ANALYZING")

        def generation_progress(stage: str, _details: dict[str, Any]) -> None:
            mapped = _generator_stage(stage)
            if mapped == "GENERATING_VIDEO_DETAIL":
                state.manifest["stages"]["video_detail"] = "running"
            state.stage(mapped)

        generate_fn = generator or _default_generator
        try:
            review = generate_fn(
                preprocessed,
                collection,
                model_name,
                generation_progress,
                **({"resume_from": previous / "03_generation"} if generator is None and previous is not None and cached is not None else {}),
            )
        except Exception as exc:
            raise OrchestrationError(
                str(state.manifest.get("stage") or "ANALYZING"),
                "local_curation_failed",
                str(exc),
            ) from exc
        finally:
            if previous_dump is None:
                os.environ.pop("DDOCK_ADMIN_SKILL_DUMP_RAW", None)
            else:
                os.environ["DDOCK_ADMIN_SKILL_DUMP_RAW"] = previous_dump

        state.stage("FINALIZING")
        report = validate_ddock_content_review(review)
        if report["errors"]:
            raise OrchestrationError(
                "FINALIZING",
                "review_validation_failed",
                ";".join(report["errors"]),
            )
        review_path = directory / "04_review.json"
        atomic_write_json(review_path, review)
        state.artifact("review", review_path)
        state.manifest["stages"]["images"] = "running"
        state.stage("GENERATING_IMAGES")
        image_directory = directory / "05_screenshot_candidates"
        image_assets_path = directory / "05_screenshot_assets.json"
        try:
            if screenshot_generator is None:
                image_assets = generate_review_screenshot_candidates(
                    review,
                    image_directory,
                    progress_callback=lambda _event: state.write(),
                )
            else:
                image_assets = screenshot_generator(
                    review,
                    image_directory,
                    lambda _event: state.write(),
                )
        except Exception as exc:
            image_assets = {
                "schema_version": "content_chapter_assets_v0.1",
                "status": "failed",
                "items": [],
                "warnings": [
                    "admin_screenshot_generation_failed_nonfatally:"
                    + type(exc).__name__
                ],
            }
        atomic_write_json(image_assets_path, image_assets)
        state.artifact("screenshot_assets", image_assets_path)
        state.artifact("screenshot_candidates", image_directory)
        image_status = str(image_assets.get("status") or "failed")
        image_candidate_count = sum(
            1
            for item in image_assets.get("items") or []
            if isinstance(item, dict)
            for candidate in item.get("screenshot_candidates") or []
            if isinstance(candidate, dict) and candidate.get("status") == "completed"
        )
        state.manifest["image_candidate_count"] = image_candidate_count
        state.manifest["image_generation_status"] = image_status
        state.manifest["stages"]["images"] = (
            "completed"
            if image_status in {"completed", "partial"} and image_candidate_count
            else "failed_nonblocking"
        )
        generation = review.get("curation_generation") or {}
        video_detail = review.get("video_detail") or {}
        video_detail_failed = any(
            str(value).startswith("video_detail_generation_failed:")
            for value in generation.get("warnings") or []
        )
        state.manifest["stages"]["curation"] = "completed"
        state.manifest["stages"]["video_detail"] = (
            "completed_with_review" if video_detail_failed else "completed"
        )
        curation_model_calls = int(generation.get("total_model_calls") or 0)
        state.manifest["curation_model_calls"] = curation_model_calls
        state.manifest["model_calls"] = preprocessing_model_calls + curation_model_calls
        state.manifest["model_generation_seconds"] = float(
            generation.get("model_generation_seconds") or 0.0
        )
        state.manifest["review_part_count"] = len(review.get("draft_parts") or [])
        state.manifest["review_step_count"] = sum(
            len(part.get("steps") or []) for part in review.get("draft_parts") or []
        )
        state.manifest["video_detail_present"] = {
            "recommendation": bool(video_detail.get("recommendation")),
            "tools": bool(video_detail.get("tools")),
            "tags": bool(video_detail.get("tags")),
        }
        terminal = (
            "COMPLETED_WITH_REVIEW"
            if (
                generation.get("status") == "completed_with_review"
                or video_detail_failed
                or not image_candidate_count
            )
            else "COMPLETED"
        )
        state.manifest.update(
            {
                "status": terminal,
                "stage": terminal,
                "completed_at": utc_now(),
                "output_review_path": str(review_path.resolve()),
            }
        )
        state.manifest.setdefault("stage_history", []).append(
            {"stage": terminal, "at": utc_now()}
        )
        state.write()
        return review
    except Exception as exc:
        log_path.write_text(
            redact_sensitive_text(traceback.format_exc(), (youtube_api_key,)),
            encoding="utf-8",
        )
        state.fail(exc)
        raise


def main() -> int:
    parser = argparse.ArgumentParser(description="Run YouTube URL to D:ock Admin Review Draft")
    parser.add_argument("--url", required=True)
    parser.add_argument("--run-directory", required=True, type=Path)
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--resume-from", type=Path)
    args = parser.parse_args()
    require_local_runtime_enabled(os.environ)
    run_youtube_to_admin_draft(
        args.url,
        args.run_directory,
        youtube_api_key=str(os.environ.get("YOUTUBE_DATA_API_KEY") or ""),
        model_name=args.model,
        resume_from=args.resume_from,
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        youtube_api_key = str(os.environ.get("YOUTUBE_DATA_API_KEY") or "")
        print(
            json.dumps(
                {
                    "type": "error",
                    "error_type": type(exc).__name__,
                    "message": redact_sensitive_text(exc, (youtube_api_key,)),
                },
                ensure_ascii=False,
            ),
            file=sys.stderr,
            flush=True,
        )
        raise SystemExit(1)
