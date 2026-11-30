import hashlib,json,sqlite3,subprocess,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from reusable import deployment_partitions as p, open_reader as reader, engine

class DeploymentPartitionTests(unittest.TestCase):
    def test_all_growth_metadata_and_legacy_urls(self):
        with tempfile.TemporaryDirectory() as td, patch.object(p,'PART_BYTES',128), patch.object(p,'LOOKUP_BYTES',256):
            stage=Path(td)
            payload={'chapters':[{'id':str(i),'images':[{'url':'x'*70}]} for i in range(9)],'title':'漢字'}
            for rel in ['library.json','source-issues.json','upload-catalog.json','comics/test/manifest.json']:
                f=stage/rel;f.parent.mkdir(parents=True,exist_ok=True);raw=p.canonical(payload);f.write_bytes(raw)
                if rel.endswith('manifest.json'):p.stage_chapter_lookup(stage,rel)
                self.assertTrue(p.partition(stage,rel,threshold=100))
                self.assertFalse(f.exists()); self.assertEqual(p.logical_bytes(stage,rel),raw)
                self.assertEqual(dict(reader._verification_assets(stage))[rel],p.digest(raw))
            index=json.loads((stage/'comics/test/chapter-lookup/index.json').read_bytes())
            self.assertEqual(index['order'],list(map(str,range(9))))
            self.assertTrue(index['complete'])
            for k,g in index['chapters'].items():
                x=json.loads((stage/f'comics/test/chapter-lookup/{g:06d}.json').read_bytes())
                self.assertEqual(x[k]['id'],k)
            part=stage/'library.json.parts/part-000000.bin';part.write_bytes(b'bad')
            with self.assertRaisesRegex(ValueError,'Corrupted'):p.logical_bytes(stage,'library.json')
    def test_duplicate_assets_not_metadata_or_distinct_bytes(self):
        with tempfile.TemporaryDirectory() as td:
            stage=Path(td)
            for slug,css in [('a',b'same'),('b',b'same'),('c',b'other')]:
                f=stage/'comics'/slug;f.mkdir(parents=True);(f/'style.css').write_bytes(css);(f/'manifest.json').write_bytes(b'{}')
            aliases=p.consolidate(stage)
            self.assertEqual(len(aliases),2);self.assertTrue((stage/'comics/c/style.css').exists())
            for slug in ('a','b','c'):self.assertTrue((stage/'comics'/slug/'manifest.json').exists())
            self.assertEqual(dict(reader._verification_assets(stage))['comics/a/style.css'],p.digest(b'same'))
    def test_real_over_25mib_json_roundtrip(self):
        with tempfile.TemporaryDirectory() as td:
            stage=Path(td);raw=p.canonical({'large':'x'*(26*1024**2)})
            (stage/'library.json').write_bytes(raw)
            self.assertTrue(p.partition(stage,'library.json'))
            self.assertEqual(p.logical_bytes(stage,'library.json'),raw)
            reader._validate_worker_asset_sizes(stage)
    def test_adaptive_registry_blob_budget(self):
        import base64
        from types import SimpleNamespace
        def response(status,data):return SimpleNamespace(status_code=status,json=lambda:data)
        attempts=[];blobs={};state={}
        def http(method,url,token,**kw):
            tail=url.split('/repos/owner/open-reader')[1]
            if tail.startswith('/git/ref/') and method=='GET':return response(200,{'object':{'sha':'head'}})
            if tail.startswith('/contents/registry.json'):return response(200,{'sha':'old'})
            if tail=='/git/commits/head':return response(200,{'tree':{'sha':'tree'}})
            if tail=='/git/blobs':
                b=base64.b64decode(kw['json']['content']);attempts.append(len(b))
                if len(b)>150000:return response(413,{'message':'payload too large'})
                h=hashlib.sha1(f'blob {len(b)}\0'.encode()+b).hexdigest();blobs[h]=b;return response(201,{'sha':h})
            if tail=='/git/trees':state['entries']=kw['json']['tree'];return response(201,{'sha':'newtree'})
            if tail=='/git/commits':return response(201,{'sha':'commit'})
            if tail.startswith('/git/refs/'):self.assertFalse(kw['json']['force']);return response(200,{})
            self.fail(tail)
        data=b'abcdef'*90000
        with patch.object(reader,'PRIVATE_REGISTRY_PART_BYTES',400000):
            reader._registry_parts_commit(SimpleNamespace(GITHUB_API='https://api.example',github_http=http),'owner','token','main','old',data)
        index=json.loads(blobs[next(x['sha'] for x in state['entries'] if x['path']=='registry.json')])
        self.assertEqual(b''.join(blobs[x['blob']] for x in index['parts']),data)
        self.assertEqual(attempts[:3],[400000,200000,100000])
    def test_count_guard(self):
        with tempfile.TemporaryDirectory() as td,patch.object(p,'ASSET_COUNT',2):
            stage=Path(td)
            for i in range(3):(stage/str(i)).write_bytes(b'x')
            with self.assertRaises(p.DeploymentCapacityBlocked):reader._validate_worker_asset_sizes(stage)
    def test_single_chapter_multiple_commits_and_manifest_last(self):
        with tempfile.TemporaryDirectory() as td,sqlite3.connect(':memory:') as db:
            root=Path(td);bare=root/'remote.git';subprocess.run(['git','init','--bare',str(bare)],check=True,capture_output=True)
            files=[];images=[]
            for i in range(5):
                f=root/f'{i:04d}.png';raw=bytes([i+1])*100;f.write_bytes(raw);files.append(f);images.append({'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest()})
            db.execute('CREATE TABLE push_events(repository TEXT, ts REAL)')
            def git(*args):return subprocess.check_output(['git','--git-dir',str(bare),*args]).decode().strip()
            with patch.object(engine,'ensure_remote_repo',return_value=bare.as_uri()),patch.object(engine,'get_option',return_value='testuser'),patch.object(engine,'event'),patch.object(engine,'paced_push'),patch.object(engine,'github_push_payload_budget',return_value=230):
                ch=engine.Chapter('1','Chapter 1','https://example.invalid/1');meta={'chapter_id':'1','images':images}
                commit,_=engine.stage_one_chapter(db,'test-vol-001',ch,files,meta,'unused')
                self.assertEqual(git('rev-list','--count','main'),'4')
                self.assertNotIn('manifest.json',git('ls-tree','-r','--name-only','main^'))
                self.assertIn('chapters/1/manifest.json',git('ls-tree','-r','--name-only',commit))
                self.assertEqual(engine.stage_one_chapter(db,'test-vol-001',ch,files,meta,'unused')[0],commit)
                self.assertEqual(git('rev-list','--count','main'),'4')
                for f in files:self.assertEqual(subprocess.check_output(['git','--git-dir',str(bare),'show','main:chapters/1/'+f.name]),f.read_bytes())
if __name__=='__main__':unittest.main()
