"""Publication boundary only. No acquisition or preprocessing changes."""
from __future__ import annotations
import hashlib
import json
import sys
from pathlib import Path
from decimal import Decimal
from ddock_content_validator import validate_review_for_publish, validate_ddock_content, published_projection_from_review

def _same_json_value(left, right):
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, Decimal) or isinstance(right, Decimal):
        return isinstance(left, Decimal) and isinstance(right, Decimal) and left == right
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(_same_json_value(left[k], right[k]) for k in left)
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(_same_json_value(a, b) for a, b in zip(left, right))
    return type(left) is type(right) and left == right

def validate_publication(review: dict, content: dict, preprocessed_json: str | None = None, transport_json: str | None = None) -> dict:
    report = validate_review_for_publish(review)
    final = validate_ddock_content(content)
    errors = list(report['errors']) + list(final['errors'])
    expected_source_hash = (review.get('curation_generation') or {}).get('source_preprocessed_sha256')
    if expected_source_hash:
        if not preprocessed_json:
            errors.append('publication:original_preprocessed_required')
        else:
            source = json.loads(preprocessed_json)
            raw = json.dumps(source, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
            if hashlib.sha256(raw).hexdigest() != expected_source_hash:
                # Browser transport may represent 1.0 as 1. Original bytes remain
                # archived; Decimal comparison rejects any real precision loss.
                transport = json.loads(transport_json) if transport_json else None
                equivalent = transport_json and _same_json_value(
                    json.loads(preprocessed_json, parse_int=Decimal, parse_float=Decimal),
                    json.loads(transport_json, parse_int=Decimal, parse_float=Decimal),
                )
                transported = json.dumps(transport, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
                if not equivalent or hashlib.sha256(transported).hexdigest() != expected_source_hash:
                    errors.append('publication:source_preprocessed_hash_mismatch')
    if published_projection_from_review(review) != content:
        errors.append('publication:review_projection_mismatch')
    for part in content.get('catchup_parts', []):
        if part.get('needs_review') or any(s.get('needs_review') for s in part.get('steps', [])):
            errors.append('publication:needs_review')
    digest = hashlib.sha256()
    for name in ['ddock_publication_validator.py', 'ddock_content_validator.py', 'ddock_content_contract.py']:
        digest.update((Path(__file__).parent / name).read_bytes())
    return {'errors': sorted(set(errors)), 'warnings': sorted(set(report['warnings'] + final['warnings'])), 'validator_sha256': digest.hexdigest()}

if __name__ == '__main__':
    data = json.load(sys.stdin)
    report = validate_publication(data['review'], data['content'], data.get('preprocessed_json'), data.get('preprocessed_transport_json'))
    print(json.dumps(report, ensure_ascii=False))
    sys.exit(1 if report['errors'] else 0)
