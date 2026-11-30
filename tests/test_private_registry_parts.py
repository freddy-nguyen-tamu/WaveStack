import base64
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from reusable import open_reader as r, open_reader_focused as f


def blob_id(data):
    return hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest()


def response(status, body=None):
    return SimpleNamespace(status_code=status, json=lambda: body or {})


class Fake:
    GITHUB_API = 'https://api.github.com'
    def __init__(self):
        self.old = r.canonical({'version':r.SCHEMA,'worker_url':'https://open-reader.owner.workers.dev','comics':{}})
        self.root = blob_id(self.old)
        self.blobs = {self.root:self.old}
        self.calls = []
        self.conflict = False
        self.fail_put = False
        self.entries = None
        self.unknown_success = False
    def github_http(self, method, url, token, **kw):
        self.calls.append((method,url))
        if method == 'GET' and url.endswith('/repos/owner/open-reader'):
            return response(200,{'private':True,'default_branch':'main'})
        if method == 'GET' and '/contents/registry.json?' in url:
            return response(200,{'sha':self.root,'content':base64.b64encode(self.blobs[self.root]).decode()})
        if method == 'GET' and '/git/blobs/' in url:
            return response(200,{'content':base64.b64encode(self.blobs[url.rsplit('/',1)[-1]]).decode()})
        if method == 'GET' and '/git/ref/' in url:
            return response(200,{'object':{'sha':'head'}})
        if method == 'GET' and '/git/commits/' in url:
            return response(200,{'tree':{'sha':'old-tree'}})
        if method == 'POST' and url.endswith('/git/blobs'):
            data = base64.b64decode(kw['json']['content']); ident = blob_id(data)
            self.blobs[ident] = data
            return response(201,{'sha':ident})
        if method == 'POST' and url.endswith('/git/trees'):
            assert kw['json']['base_tree'] == 'old-tree'
            self.entries = kw['json']['tree']
            return response(201,{'sha':'tree'})
        if method == 'POST' and url.endswith('/git/commits'):
            assert kw['json']['parents'] == ['head']
            return response(201,{'sha':'commit'})
        if method == 'PATCH':
            assert kw['json']['force'] is False
            if self.conflict:
                other = b'{"other":true}'; self.root = blob_id(other); self.blobs[self.root] = other
                return response(422)
            self.root = next(x['sha'] for x in self.entries if x['path']=='registry.json')
            if self.unknown_success:
                import requests
                raise requests.Timeout('lost reply')
            return response(200)
        if method == 'PUT' and self.fail_put:
            return response(422)
        raise AssertionError((method,url))


def checkpoint(fake, registry):
    r._checkpoint_shared_registry(fake,None,'owner','token',registry,fake.root,{'open-reader'})


class PartsTests(unittest.TestCase):
    def setUp(self):
        self.registry = {'worker_url':'https://open-reader.owner.workers.dev','comics':{'hive':{'metadata':'x'*44_280_800}}}
        self.data = r.canonical({'version':r.SCHEMA, **self.registry})
    def test_real_size_roundtrip_and_resume(self):
        fake = Fake(); checkpoint(fake,self.registry)
        self.assertFalse(any(m=='PUT' for m,_ in fake.calls))
        index=json.loads(fake.blobs[fake.root]); self.assertGreater(len(index['parts']),10)
        self.assertTrue(all(p['size']<=r.PRIVATE_REGISTRY_PART_BYTES for p in index['parts']))
        self.assertEqual(r._private_registry_bytes(fake,'owner','token','main'),self.data)
        restored, sha = r._remote_shared_registry(fake,'owner','token',{'open-reader'})
        self.assertEqual(restored['comics'],self.registry['comics'])
        self.assertEqual(sha,fake.root)
        fake.calls.clear(); checkpoint(fake,self.registry)
        self.assertFalse(any(m in ('PUT','POST','PATCH') for m,_ in fake.calls))
    def test_legacy_read_and_small_422(self):
        fake=Fake(); self.assertEqual(r._private_registry_bytes(fake,'owner','token','main'),fake.old)
        fake.fail_put=True
        registry={'worker_url':self.registry['worker_url'],'comics':{'hive':{}}}
        checkpoint(fake,registry)
        self.assertEqual(r._private_registry_bytes(fake,'owner','token','main'),r.canonical({'version':r.SCHEMA,**registry}))
        self.assertEqual(sum(m=='PUT' for m,_ in fake.calls),1)
    def test_conflict_never_overwritten(self):
        fake=Fake();fake.conflict=True
        with self.assertRaisesRegex(RuntimeError,'changed during publication'):
            with patch.object(r,'PRIVATE_REGISTRY_PART_BYTES',64):
                checkpoint(fake,{'worker_url':self.registry['worker_url'],'comics':{'hive':{'a':'x'*100}}})
        self.assertEqual(fake.blobs[fake.root],b'{"other":true}')
    def test_corrupt_part_rejected(self):
        fake=Fake(); registry={'worker_url':self.registry['worker_url'],'comics':{'hive':{'a':'x'*100}}}
        with patch.object(r,'PRIVATE_REGISTRY_PART_BYTES',64):
            checkpoint(fake,registry)
            part=json.loads(fake.blobs[fake.root])['parts'][0]['blob']; fake.blobs[part]=b'bad'
            with self.assertRaisesRegex(RuntimeError,'checksum mismatch'):
                r._private_registry_bytes(fake,'owner','token','main')
    def test_lost_ref_reply_readback(self):
        fake=Fake();fake.unknown_success=True
        with patch.object(r,'PRIVATE_REGISTRY_PART_BYTES',64):
            checkpoint(fake,{'worker_url':self.registry['worker_url'],'comics':{'hive':{}}})
        self.assertEqual(sum(m=='PATCH' for m,_ in fake.calls),1)

class ReceiptTests(unittest.TestCase):
    def test_checkpoint_failure_does_not_redeploy(self):
        url='https://open-reader.owner.workers.dev'
        comic={'slug':'old','title':'Old','chapters':[{'id':'1','label':'Chapter 1','title':'Chapter 1','number':'1','images':[{'url':'https://example.pages.dev/1.png','sha256':'a'*64,'height':100,'width':100}]}],'legacy_urls':[]}
        old={'version':r.SCHEMA,'frontend_hash':'old','comics':{'old':comic}}
        new={**old,'frontend_hash':'new'}
        state={'worker_url':url,'comics':old['comics']}
        with tempfile.TemporaryDirectory() as td:
            def write(path,obj):
                path.parent.mkdir(parents=True,exist_ok=True);path.write_text(json.dumps(obj))
            eng=SimpleNamespace(ROOT=Path(td),credential_for_selected=lambda db:('owner','token'),select_cloudflare_account=lambda:None,atomic_json=write)
            with patch.object(r,'load_state',return_value=state), patch.object(r,'_public_json',side_effect=[old,new]), patch.object(r,'_remote_shared_registry',return_value=({'comics':old['comics']},'sha')), patch.object(f.github_streaming,'load_mode',return_value=False), patch.object(r,'stage_worker_assets',return_value=new), patch.object(f,'_asset_inventory',return_value={'registry.json':'hash'}), patch.object(f,'_worker_signature',return_value='signature'), patch.object(r,'_assert_no_unowned_existing_worker'), patch.object(r,'_deploy',return_value=url) as deploy, patch.object(r,'_verify_published'), patch.object(r,'save_state'), patch.object(r,'_checkpoint_shared_registry',side_effect=[RuntimeError('backup failed'),None]):
                with self.assertRaisesRegex(RuntimeError,'backup failed'):
                    f.publish(eng,None,scope='site')
                self.assertTrue(f._receipt_path(eng.ROOT).exists())
                self.assertEqual(f.publish(eng,None,scope='site'),url)
                deploy.assert_called_once()

if __name__=='__main__': unittest.main()
