import hashlib
import hmac
import importlib.util
import json
import unittest
from pathlib import Path

spec=importlib.util.spec_from_file_location('private_validator',Path(__file__).resolve().parents[1]/'api/publication_validate.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class BoundaryTests(unittest.TestCase):
    key='private-test-key-with-at-least-32-characters'
    now=1800000000000
    def headers(self,body,target='/api/publication_validate',timestamp=None):
        stamp=str(timestamp or self.now)
        proof='\n'.join(['POST',target,stamp,hashlib.sha256(body).hexdigest()])
        return {'x-ddock-timestamp':stamp,'x-ddock-signature':hmac.new(self.key.encode(),proof.encode(),hashlib.sha256).hexdigest()}
    def call(self,body,headers):return m.handle_validation(body,headers,now=self.now,key=self.key)
    def test_unsigned_and_changed_bytes_rejected(self):
        self.assertEqual(self.call(b'{}',{})[0],401)
        self.assertEqual(self.call(b'{"changed":1}',self.headers(b'{}'))[0],401)
    def test_expiry_and_target_binding(self):
        self.assertEqual(self.call(b'{}',self.headers(b'{}',timestamp=self.now-300001))[0],401)
        self.assertEqual(self.call(b'{}',self.headers(b'{}','/different'))[0],401)
    def test_bad_signature_and_payload_size(self):
        self.assertEqual(self.call(b'{}',{'x-ddock-timestamp':str(self.now),'x-ddock-signature':'잘못된 서명'})[0],401)
        body=b'x'*(m.MAX_BYTES+1)
        self.assertEqual(self.call(body,self.headers(body))[0],413)
    def test_authenticated_json_errors_stay_private(self):
        code,value=self.call(b'{}',self.headers(b'{}'))
        self.assertEqual(code,400);self.assertEqual(set(value),{'error'})
    def test_authenticated_compression(self):
        import gzip
        body=gzip.compress(b'{}');headers=self.headers(body);headers['content-encoding']='gzip'
        self.assertEqual(self.call(body,headers)[0],400)
        body=gzip.compress(b'x'*(17*1024*1024));headers=self.headers(body);headers['content-encoding']='gzip'
        self.assertEqual(self.call(body,headers)[0],413)
    def test_same_canonical_report(self):
        # Synthetic fixture, never an actual video's special runtime case.
        fixture=Path('/private/tmp/ddock-cloud-validator-fixture.json')
        if not fixture.exists():self.skipTest('create synthetic TS fixture first')
        body=fixture.read_bytes();code,report=self.call(body,self.headers(body))
        data=json.loads(body)
        self.assertEqual(code,200)
        self.assertEqual(report,m.validate_publication(data['review'],data['content']))
        self.assertEqual(report['errors'],[])
if __name__=='__main__':unittest.main()
