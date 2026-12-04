"""Private, stateless canonical validation; never runs collection or local AI."""
import hashlib
import hmac
import json
import os
import re
import sys
import time
import zlib
from http.server import BaseHTTPRequestHandler
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'internal-tools' / 'youtube-content-pipeline'))
from ddock_publication_validator import validate_publication

MAX_BYTES = 3 * 1024 * 1024

def handle_validation(body, headers, target='/api/publication_validate', now=None, key=None):
    key = key if key is not None else os.environ.get('DDOCK_PUBLISH_KEY', '')
    if len(key) < 32:
        return 503, {'error': '검증 서버 설정이 필요합니다.'}
    timestamp = headers.get('x-ddock-timestamp', '')
    current = time.time() * 1000 if now is None else now
    if not re.fullmatch(r'\d{13}', timestamp) or abs(current - int(timestamp)) > 300000:
        return 401, {'error': '검증 요청이 만료되었습니다.'}
    proof = '\n'.join(['POST', target, timestamp, hashlib.sha256(body).hexdigest()])
    signature = hmac.new(key.encode(), proof.encode(), hashlib.sha256).hexdigest()
    actual = headers.get('x-ddock-signature', '')
    if not re.fullmatch(r'[a-f0-9]{64}', actual) or not hmac.compare_digest(signature, actual):
        return 401, {'error': '검증 서버 인증이 필요합니다.'}
    if len(body) > MAX_BYTES:
        return 413, {'error': '검증 자료가 너무 큽니다.'}
    try:
        if headers.get('Content-Encoding', headers.get('content-encoding', '')) == 'gzip':
            decoder=zlib.decompressobj(16+zlib.MAX_WBITS)
            body=decoder.decompress(body,16*1024*1024+1)
            if len(body)>16*1024*1024 or not decoder.eof:
                return 413, {'error':'검증 자료의 압축 크기를 확인해 주세요.'}
        data = json.loads(body)
        report = validate_publication(data['review'], data['content'], data.get('preprocessed_json'), data.get('preprocessed_transport_json'))
        return 200, report
    except (KeyError, ValueError, TypeError, AttributeError, zlib.error):
        return 400, {'error': '검증 자료의 형식을 확인해 주세요.'}

class handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass  # Source and authentication headers must not enter application logs.
    def do_POST(self):
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length < 1 or length > MAX_BYTES:
                status, payload = 413, {'error': '검증 자료의 크기를 확인해 주세요.'}
            else:
                status, payload = handle_validation(self.rfile.read(length), self.headers, self.path)
        except Exception:
            status, payload = 500, {'error': '최종 검증을 완료하지 못했습니다.'}
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
