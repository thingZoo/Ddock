"""Exact-input checkpoints for the existing precise preprocessing pipeline."""
from __future__ import annotations
import hashlib
import inspect
import json
import os
from importlib import metadata
from pathlib import Path
from typing import Any, Optional
from translation_transport_guard import recover_closed_marker_rows


def json_sha(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()


def runtime_signature(root: Optional[Path] = None) -> str:
    base = root or Path(__file__).parent
    names = {'preprocessor.py', 'v0315_1_patch.py', 'v0316_extension.py', 'runtime_generation_metrics.py'}
    for pattern in ['korean_*.py', 'content_chapter*.py', '*.json', 'data/**/*.json']:
        names.update(str(p.relative_to(base)) for p in base.glob(pattern) if p.is_file())
    hashes = {name: hashlib.sha256((base / name).read_bytes()).hexdigest() for name in sorted(names) if (base / name).is_file()}
    hashes['marker_recovery'] = hashlib.sha256(inspect.getsource(recover_closed_marker_rows).encode('utf-8')).hexdigest()
    for package in ['mlx', 'mlx-lm', 'transformers']:
        try: hashes['package:' + package] = metadata.version(package)
        except metadata.PackageNotFoundError: hashes['package:' + package] = 'not-installed'
    hashes['processing_options'] = json_sha({name: os.environ.get(name, '') for name in ['KOREAN_AUDIO_ASR_MODEL_PATH', 'KOREAN_AUDIO_REVIEW_BUDGET_SECONDS']})
    return json_sha(hashes)


def checkpoint_key(collection: dict[str, Any], model: str) -> dict[str, str]:
    revision = 'unresolved-local-cache'
    try:
        from huggingface_hub import try_to_load_from_cache
        cached = try_to_load_from_cache(model, 'config.json')
        if isinstance(cached, str): revision = Path(cached).parent.name
    except (ImportError, ValueError, OSError):
        pass
    return {'source_sha256': json_sha(collection), 'model': model, 'model_revision': revision, 'scope': 'whole_video', 'runtime_sha256': runtime_signature()}


def write_checkpoint(directory: Path, key: dict[str, str], *, completed: bool = False) -> None:
    result = directory / '02_preprocessed.json'
    receipt = {'schema_version': 'ddock_preprocessing_checkpoint_v1', 'key': key, 'completed': completed}
    if completed:
        receipt['result_sha256'] = hashlib.sha256(result.read_bytes()).hexdigest()
    target = directory / '02_preprocessing_checkpoint.json'
    temporary = target.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.chmod(0o600)
    temporary.replace(target)


def load_checkpoint(directory: Path, key: dict[str, str]) -> Optional[dict[str, Any]]:
    try:
        receipt = json.loads((directory / '02_preprocessing_checkpoint.json').read_text())
        if not isinstance(receipt, dict): return None
        if receipt.get('schema_version') != 'ddock_preprocessing_checkpoint_v1' or receipt.get('key') != key:
            return None
        data = (directory / '02_preprocessed.json').read_bytes()
        expected_hash = receipt.get('result_sha256')
        if receipt.get('completed') is not True or not isinstance(expected_hash, str):
            return None
        if hashlib.sha256(data).hexdigest() != expected_hash:
            return None
        result = json.loads(data)
        source = json.loads((directory / '01_collection.json').read_text())
        if not isinstance(result, dict) or not isinstance(source, dict) or not isinstance(source.get('metadata'), dict): return None
        if json_sha(source) != key['source_sha256'] or result.get('video_id') != (source.get('metadata') or {}).get('video_id'):
            return None
        return result
    except (OSError, ValueError, TypeError):
        return None
