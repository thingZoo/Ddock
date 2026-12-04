"""Admin-only recovery for incomplete marker transport; baseline files stay intact."""
from __future__ import annotations

import hashlib
import json
import re
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Optional

_MARKER = re.compile(r"(?m)^\s*@@\s*(UT-\d+)\s*@@")


def recover_closed_marker_rows(text: str, expected_ids: list[str]) -> dict[str, str]:
    matches = list(_MARKER.finditer(str(text or "")))
    observed = [match.group(1) for match in matches]
    expected = set(expected_ids)
    # No positional guesses, duplicate ownership or unrelated context IDs.
    if len(set(observed)) != len(observed) or any(uid not in expected for uid in observed):
        return {}
    result = {}
    # The final row may have been truncated. A following ID closes each kept row.
    for current, following in zip(matches, matches[1:]):
        value = text[current.end():following.start()].strip()
        value = re.sub(r"^[-*•]\s*", "", value)
        value = re.sub(r"\s*```$", "", value).strip()
        if value:
            result[current.group(1)] = value
    return result


@contextmanager
def translation_transport_guard(core: Any, diagnostics_dir: Optional[Path] = None, *, resume_dir: Optional[Path] = None, cache_namespace: str = ""):
    original_parse = core._parse_translation_text_v033
    original_generate = core._generate_local_llm_text_v033
    calls = 0
    recoveries = []
    live_calls = 0
    reused = 0
    replay_limit = None
    if resume_dir is not None:
        try:
            prior = json.loads((resume_dir.parent / 'run_manifest.json').read_text())
            if prior.get('status') == 'FAILED' and prior.get('error_stage') == 'PREPROCESSING':
                indices = [int(p.stem.split('-')[-1]) for p in resume_dir.glob('response-*.json')]
                replay_limit = max(0, max(indices, default=0) - 2)
        except (OSError, ValueError, TypeError):
            pass

    def save(name: str, value: dict[str, Any]) -> None:
        if diagnostics_dir is None:
            return
        try:
            diagnostics_dir.mkdir(parents=True, exist_ok=True)
            target = diagnostics_dir / name
            temporary = target.with_suffix(target.suffix + ".tmp")
            temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
            temporary.chmod(0o600)
            temporary.replace(target)
        except OSError:
            # Diagnostic storage must not alter a successful baseline result.
            pass

    def parse(text: str, expected_ids: list[str]):
        baseline_result = original_parse(text, expected_ids)
        parsed, missing = baseline_result
        if not missing or parsed:
            return baseline_result
        recovered = recover_closed_marker_rows(text, list(expected_ids))
        if not recovered:
            return baseline_result
        remaining = [uid for uid in expected_ids if uid not in recovered]
        recoveries.append({"expected_ids": list(expected_ids), "preserved_ids": list(recovered), "retry_ids": remaining, "response_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest()})
        save("summary.json", {"generation_calls": live_calls, "request_count": calls, "reused_responses": reused, "recoveries": recoveries})
        return recovered, remaining

    def generate(*args, **kwargs):
        nonlocal calls, live_calls, reused
        calls += 1
        started = time.monotonic()
        try:
            request_hash = hashlib.sha256(json.dumps({'namespace': cache_namespace, 'args': args, 'kwargs': kwargs}, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
        except (TypeError, ValueError):
            # Optional reuse must never prevent the original generator running.
            request_hash = None
        cached = None
        if resume_dir is not None and cache_namespace and request_hash and (replay_limit is None or calls <= replay_limit):
            try:
                record = json.loads((resume_dir / f"response-{calls:03d}.json").read_text())
                if record.get('request_sha256') == request_hash and isinstance(record.get('response'), str) and hashlib.sha256(record['response'].encode('utf-8')).hexdigest() == record.get('response_sha256'):
                    cached = record['response']
            except (OSError, ValueError, TypeError):
                pass
        if cached is None:
            live_calls += 1
            response = original_generate(*args, **kwargs)
        else:
            reused += 1
            response = cached
        limit = kwargs.get("max_tokens", args[3] if len(args) > 3 else None)
        save(f"response-{calls:03d}.json", {"request_sha256": request_hash, "reused": cached is not None, "max_tokens": limit, "elapsed_seconds": round(time.monotonic() - started, 3), "response": response, "response_sha256": hashlib.sha256(str(response).encode("utf-8")).hexdigest()})
        save("summary.json", {"generation_calls": live_calls, "request_count": calls, "reused_responses": reused, "recoveries": recoveries})
        return response

    core._parse_translation_text_v033 = parse
    core._generate_local_llm_text_v033 = generate
    try:
        yield
    finally:
        core._parse_translation_text_v033 = original_parse
        core._generate_local_llm_text_v033 = original_generate
        save("summary.json", {"generation_calls": live_calls, "request_count": calls, "reused_responses": reused, "recoveries": recoveries})
