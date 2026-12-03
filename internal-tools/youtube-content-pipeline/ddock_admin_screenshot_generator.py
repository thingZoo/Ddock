from __future__ import annotations

import copy
from pathlib import Path
from typing import Any, Callable

from screenshot_runtime import generate_screenshot_candidates


def review_to_screenshot_input(review: dict[str, Any]) -> dict[str, Any]:
    """Project final Admin PARTs into the existing detached screenshot workflow."""
    source = review.get("source") if isinstance(review.get("source"), dict) else {}
    script = [row for row in review.get("script") or [] if isinstance(row, dict)]
    parts = [part for part in review.get("draft_parts") or [] if isinstance(part, dict)]
    return {
        "schema_version": "admin_part_screenshot_projection_v0.1",
        "video_id": str(source.get("video_id") or ""),
        "source_url": str(source.get("source_url") or ""),
        "source_metadata": copy.deepcopy(source),
        "processed_chapter": {"chapter_id": "FULL"},
        "normalized_utterances": [
            {
                "utterance_id": str(row.get("utterance_id") or ""),
                "start_seconds": row.get("start_seconds"),
                "end_seconds": row.get("end_seconds"),
                "normalized_text": str(row.get("text") or ""),
            }
            for row in script
        ],
        "content_chapters": [
            {
                "content_chapter_id": str(part.get("part_id") or ""),
                "title": str(part.get("title") or ""),
                "summary": str(part.get("summary") or ""),
                "boundary_reason": str(part.get("action_objective") or ""),
                "start_seconds": part.get("start_seconds"),
                "end_seconds": part.get("end_seconds"),
                "source_utterance_ids": list(part.get("source_utterance_ids") or []),
                "needs_review": bool(part.get("needs_review")),
            }
            for part in parts
            if part.get("part_id") and part.get("source_utterance_ids")
        ],
        "content_chapter_generation": {"warnings": []},
    }


def generate_review_screenshot_candidates(
    review: dict[str, Any],
    candidate_directory: Path | str,
    *,
    progress_callback: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    projected = review_to_screenshot_input(review)
    return generate_screenshot_candidates(
        projected,
        candidate_directory,
        candidate_cache_directory=candidate_directory,
        progress_callback=progress_callback,
    )
