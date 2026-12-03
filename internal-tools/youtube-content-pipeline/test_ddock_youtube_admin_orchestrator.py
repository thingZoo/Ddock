from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from typing import Any

from ddock_youtube_admin_orchestrator import (
    OrchestrationError,
    redact_sensitive_text,
    require_local_runtime_enabled,
    run_youtube_to_admin_draft,
    validate_youtube_url,
)


VIDEO_ID = "AbCdEfGhI12"
SOURCE_URL = f"https://www.youtube.com/watch?v={VIDEO_ID}"


def collection_fixture() -> dict[str, Any]:
    return {
        "schema_version": "youtube_acquisition_validation_v0.1",
        "source_url": SOURCE_URL,
        "metadata": {
            "video_id": VIDEO_ID,
            "title": "실제 영상 제목",
            "channel_title": "실제 채널",
            "published_at": "2026-08-24T00:00:00Z",
            "duration_seconds": 12,
            "description_raw": "00:00 시작",
        },
        "creator_chapters": [
            {"timestamp_text": "00:00", "start_seconds": 0, "end_seconds": 12, "label": "시작"}
        ],
        "transcript": {
            "status": "collected",
            "language_code": "ko",
            "items": [
                {
                    "segment_id": "TR-00001",
                    "text": "설정에서 실행 버튼을 눌러요.",
                    "start_seconds": 0,
                    "duration_seconds": 8,
                    "end_seconds": 8,
                }
            ],
        },
    }


def preprocessing_fixture() -> dict[str, Any]:
    return {
        "schema_version": "script_preprocessing_v0.3.16",
        "video_id": VIDEO_ID,
        "source_url": SOURCE_URL,
        "source_metadata": collection_fixture()["metadata"],
        "creator_chapters": collection_fixture()["creator_chapters"],
        "normalized_utterances": [
            {
                "utterance_id": "UT-00001",
                "start_seconds": 0,
                "end_seconds": 8,
                "display_timestamp": "00:00",
                "normalized_text": "설정에서 실행 버튼을 눌러요.",
            }
        ],
    }


def review_fixture(*, video_detail_failed: bool = False) -> dict[str, Any]:
    warning = (
        ["video_detail_generation_failed:RuntimeError:fixture"]
        if video_detail_failed
        else []
    )
    return {
        "schema_version": "ddock_content_review_v0.1",
        "source": {
            "video_id": VIDEO_ID,
            "source_url": SOURCE_URL,
            "title": "실제 영상 제목",
            "channel_name": "실제 채널",
            "published_at": "2026-08-24T00:00:00Z",
            "duration_seconds": 12,
            "description_raw": "00:00 시작",
            "creator_chapters": collection_fixture()["creator_chapters"],
        },
        "video_detail": {
            "recommendation": None if video_detail_failed else {
                "eyebrow": "추천해요",
                "title": "설정을 따라 해요",
                "body": "실행까지 확인할 수 있어요.",
                "claims": [],
                "evidence": [],
            },
            "tools": [] if video_detail_failed else [{"name": "도구", "canonical_name": "Tool", "url": None, "description": "실행 도구", "evidence": []}],
            "tags": [] if video_detail_failed else ["설정"],
            "part_preview": [],
        },
        "script_chapters": [],
        "script": [
            {
                "utterance_id": "UT-00001",
                "start_seconds": 0,
                "end_seconds": 8,
                "timestamp": "00:00",
                "text": "설정에서 실행 버튼을 눌러요.",
                "script_chapter_id": None,
                "catchup_part_ids": ["PART-01"],
            }
        ],
        "draft_parts": [
            {
                "part_id": "PART-01",
                "order": 1,
                "title": "실행 버튼을 눌러요",
                "summary": "실행을 확인해요.",
                "action_objective": "실행 버튼을 눌러 결과를 확인한다",
                "source_utterance_ids": ["UT-00001"],
                "action_utterance_ids": ["UT-00001"],
                "source_script_chapter_ids": [],
                "start_seconds": 0,
                "end_seconds": 8,
                "start_timestamp": "00:00",
                "end_timestamp": "00:08",
                "evidence": [{"utterance_id": "UT-00001", "start_seconds": 0, "end_seconds": 8}],
                "thumbnail": None,
                "steps": [
                    {
                        "step_id": "PART-01-STEP-01",
                        "parent_part_id": "PART-01",
                        "order": 1,
                        "action_title": "실행 버튼을 눌러요",
                        "action_lines": [{"text": "실행 버튼 누르기", "segments": [{"type": "text", "text": "실행 버튼 누르기"}], "source_utterance_ids": ["UT-00001"]}],
                        "source_utterance_ids": ["UT-00001"],
                        "evidence": [{"utterance_id": "UT-00001", "start_seconds": 0, "end_seconds": 8}],
                        "playback_start_seconds": 0,
                        "playback_end_seconds": 8,
                        "prompt": None,
                        "warning": None,
                        "learn_more": [],
                        "needs_review": False,
                    }
                ],
                "needs_review": False,
                "review_reasons": [],
                "generation_warnings": [],
                "excluded_actions": [],
            }
        ],
        "action_phases": [],
        "unassigned_phases": [],
        "review_queue": [],
        "curation_generation": {
            "schema_version": "ddock_content_curation_generation_v0.2",
            "status": "completed_with_review" if video_detail_failed else "completed",
            "warnings": warning,
            "total_model_calls": 4,
            "model_generation_seconds": 2.5,
        },
    }


def screenshot_fixture(
    review: dict[str, Any],
    output_directory: Path,
    progress: Any,
) -> dict[str, Any]:
    self_part = review["draft_parts"][0]
    output_directory.mkdir(parents=True, exist_ok=True)
    (output_directory / "PART-01-01.jpg").write_bytes(b"fixture-image")
    progress({"stage": "complete"})
    return {
        "schema_version": "content_chapter_assets_v0.1",
        "status": "completed",
        "items": [
            {
                "content_chapter_id": self_part["part_id"],
                "screenshot_candidates": [
                    {
                        "candidate_index": 0,
                        "relative_path": "PART-01-01.jpg",
                        "target_seconds": 4,
                        "status": "completed",
                    }
                ],
            }
        ],
        "warnings": [],
    }


class YoutubeAdminOrchestratorTests(unittest.TestCase):
    def test_sensitive_values_are_redacted(self) -> None:
        api_key = "AIza" + ("a" * 35)
        redacted = redact_sensitive_text(
            f"request failed: {api_key} https://example.test/?key={api_key}",
            (api_key,),
        )
        self.assertNotIn(api_key, redacted)
        self.assertIn("[REDACTED]", redacted)

    def test_supported_url_forms_use_canonical_collector_validation(self) -> None:
        self.assertEqual(validate_youtube_url(SOURCE_URL), VIDEO_ID)
        self.assertEqual(validate_youtube_url(f"https://youtu.be/{VIDEO_ID}"), VIDEO_ID)
        self.assertEqual(validate_youtube_url(f"https://youtube.com/live/{VIDEO_ID}"), VIDEO_ID)

    def test_invalid_url_is_rejected_before_collector(self) -> None:
        called = False

        def collector(*_args: Any) -> dict[str, Any]:
            nonlocal called
            called = True
            return collection_fixture()

        with tempfile.TemporaryDirectory() as root:
            with self.assertRaisesRegex(OrchestrationError, "유효한 YouTube"):
                run_youtube_to_admin_draft(
                    "https://example.com/not-youtube",
                    root,
                    youtube_api_key="fixture-key",
                    collector=collector,
                )
        self.assertFalse(called)

    def test_full_chain_preserves_metadata_video_detail_and_artifacts(self) -> None:
        calls: list[str] = []

        def collector(_url: str, _key: str, _progress: Any) -> dict[str, Any]:
            calls.append("collector")
            return collection_fixture()

        def preprocessor(source: dict[str, Any], _model: str, _progress: Any) -> dict[str, Any]:
            calls.append("preprocessor")
            self.assertEqual(source["metadata"]["title"], "실제 영상 제목")
            return preprocessing_fixture()

        def generator(preprocessed: dict[str, Any], source: dict[str, Any], _model: str, progress: Any) -> dict[str, Any]:
            calls.append("generator")
            self.assertEqual(preprocessed["source_metadata"]["title"], "실제 영상 제목")
            self.assertEqual(source["creator_chapters"][0]["label"], "시작")
            for stage in ("classifying", "writing_steps", "writing_video_detail", "finalizing"):
                progress(stage, {})
            return review_fixture()

        with tempfile.TemporaryDirectory() as root:
            review = run_youtube_to_admin_draft(
                SOURCE_URL,
                root,
                youtube_api_key="fixture-key",
                collector=collector,
                preprocessor=preprocessor,
                generator=generator,
                screenshot_generator=screenshot_fixture,
            )
            manifest = json.loads(Path(root, "run_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(calls, ["collector", "preprocessor", "generator"])
            self.assertEqual(review["source"]["title"], "실제 영상 제목")
            self.assertTrue(review["video_detail"]["recommendation"])
            self.assertEqual(manifest["status"], "COMPLETED")
            self.assertEqual(manifest["stages"]["video_detail"], "completed")
            self.assertEqual(manifest["preprocessing_utterance_count"], 1)
            self.assertEqual(
                [item["stage"] for item in manifest["stage_history"]],
                [
                    "COLLECTING",
                    "PREPROCESSING",
                    "ANALYZING",
                    "GENERATING_STEPS",
                    "GENERATING_VIDEO_DETAIL",
                    "FINALIZING",
                    "GENERATING_IMAGES",
                    "COMPLETED",
                ],
            )
            for relative in ("01_collection.json", "02_preprocessed.json", "03_generation", "04_review.json", "05_screenshot_assets.json", "run_manifest.json"):
                self.assertTrue(Path(root, relative).exists())

    def test_source_failure_does_not_invoke_preprocessing_or_qwen(self) -> None:
        downstream: list[str] = []

        def collector(_url: str, _key: str, _progress: Any) -> dict[str, Any]:
            raise RuntimeError("network unavailable")

        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(OrchestrationError):
                run_youtube_to_admin_draft(
                    SOURCE_URL,
                    root,
                    youtube_api_key="fixture-key",
                    collector=collector,
                    preprocessor=lambda *_args: downstream.append("preprocessor") or {},
                    generator=lambda *_args: downstream.append("generator") or {},
                )
            manifest = json.loads(Path(root, "run_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["error_stage"], "COLLECTING")
            self.assertEqual(downstream, [])

    def test_source_failure_never_writes_api_key_to_manifest_or_log(self) -> None:
        api_key = "AIza" + ("b" * 35)

        def collector(_url: str, _key: str, _progress: Any) -> dict[str, Any]:
            raise RuntimeError(f"upstream rejected key {api_key}")

        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(OrchestrationError):
                run_youtube_to_admin_draft(
                    SOURCE_URL,
                    root,
                    youtube_api_key=api_key,
                    collector=collector,
                )
            manifest_text = Path(root, "run_manifest.json").read_text(encoding="utf-8")
            log_text = Path(root, "run.log").read_text(encoding="utf-8")
            self.assertNotIn(api_key, manifest_text)
            self.assertNotIn(api_key, log_text)
            self.assertIn("[REDACTED]", manifest_text)

    def test_preprocessing_failure_does_not_invoke_qwen(self) -> None:
        generator_calls = 0

        def failing_preprocessor(*_args: Any) -> dict[str, Any]:
            raise RuntimeError("bad transcript")

        def generator(*_args: Any) -> dict[str, Any]:
            nonlocal generator_calls
            generator_calls += 1
            return review_fixture()

        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(OrchestrationError):
                run_youtube_to_admin_draft(
                    SOURCE_URL,
                    root,
                    youtube_api_key="fixture-key",
                    collector=lambda *_args: collection_fixture(),
                    preprocessor=failing_preprocessor,
                    generator=generator,
                )
            manifest = json.loads(Path(root, "run_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["error_stage"], "PREPROCESSING")
            self.assertEqual(generator_calls, 0)

    def test_video_detail_failure_keeps_usable_review(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            review = run_youtube_to_admin_draft(
                SOURCE_URL,
                root,
                youtube_api_key="fixture-key",
                collector=lambda *_args: collection_fixture(),
                preprocessor=lambda *_args: preprocessing_fixture(),
                generator=lambda *_args: review_fixture(video_detail_failed=True),
                screenshot_generator=screenshot_fixture,
            )
            manifest = json.loads(Path(root, "run_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(len(review["draft_parts"]), 1)
            self.assertIsNone(review["video_detail"]["recommendation"])
            self.assertEqual(manifest["status"], "COMPLETED_WITH_REVIEW")
            self.assertEqual(manifest["stages"]["video_detail"], "completed_with_review")

    def test_local_ai_disabled_guard(self) -> None:
        with self.assertRaisesRegex(OrchestrationError, "DDOCK_ENABLE_LOCAL_AI=1"):
            require_local_runtime_enabled({})
        require_local_runtime_enabled({"DDOCK_ENABLE_LOCAL_AI": "1"})


if __name__ == "__main__":
    unittest.main()
