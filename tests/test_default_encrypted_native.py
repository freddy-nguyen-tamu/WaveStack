import hashlib, sqlite3, subprocess, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from reusable import engine, open_reader
from reusable.comic_storage_codec import encode_storage, restore_storage

class DefaultStorage(unittest.TestCase):
    def test_codec(self):
        raw=bytes(range(256))*32; sha=hashlib.sha256(raw).hexdigest()
        stored=encode_storage(raw,sha)
        self.assertNotEqual(stored,raw);self.assertEqual(len(stored),len(raw))
        self.assertEqual(restore_storage(stored,sha),raw)
        self.assertEqual(encode_storage(stored,sha),stored)
    def test_native_first_push(self):
        with tempfile.TemporaryDirectory() as t, sqlite3.connect(':memory:') as db:
            d=Path(t);bare=d/'remote.git';subprocess.run(['git','init','--bare',str(bare)],check=True,capture_output=True)
            db.execute('CREATE TABLE push_events(repository TEXT,ts REAL)')
            raw=b'fixture archive page'*500;f=d/'0001.png';f.write_bytes(raw);sha=hashlib.sha256(raw).hexdigest()
            manifest={'chapter_id':'1','ordinal':0,'images':[{'sha256':sha,'bytes':len(raw)}]}
            ch=engine.Chapter('1','Chapter 1','https://example.invalid/1')
            with patch.object(engine,'ensure_remote_repo',return_value=bare.as_uri()),patch.object(engine,'get_option',return_value='testuser'),patch.object(engine,'event'):
                commit,paths=engine.stage_one_chapter(db,'demo-vol-001',ch,[f],manifest,'unused')
                again,_=engine.stage_one_chapter(db,'demo-vol-001',ch,[f],manifest,'unused')
            data=subprocess.check_output(['git','--git-dir',str(bare),'show',commit+':'+paths[0]])
            self.assertNotEqual(data,raw);self.assertEqual(restore_storage(data,sha),raw);self.assertEqual(f.read_bytes(),raw)
            self.assertEqual(commit,again);self.assertEqual(manifest['storage_at_upload'],'encoded-v1')
    def test_rotate_based_on_history_and_skip_unknown_repo(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE repositories(name TEXT PRIMARY KEY,logical_bytes INTEGER,file_count INTEGER,last_sha TEXT,updated_at TEXT)')
            db.execute('INSERT INTO repositories VALUES(?,?,?,?,?)',('demo-vol-003',10,2,'commit','now'))
            usage={'demo-vol-003':900*1024**2,'demo-vol-004':1}
            with patch.dict(engine.CONFIG,{'github_repo_target_mib':700}),patch.object(engine,'event'):
                self.assertEqual(engine.repo_for_chapter(db,'demo',200,1,remote_usage=usage.get),'demo-vol-005')
                self.assertEqual(engine.repo_for_chapter(db,'demo',200,1,remote_usage=usage.get),'demo-vol-005')
    def test_read_order_independent_of_repo(self):
        def comic(pairs):
            chapters=[]
            for n,repo in pairs:
                sha=hashlib.sha256(str(n).encode()).hexdigest()
                chapters.append({'id':str(n),'archive_ordinal':n-1,'storage_at_upload':'encoded-v1','images':[{'url':f'/api/github-image/demo/{n}/1?v={sha}','github':{'repo':repo,'path':f'chapters/{n}/0001.png'},'width':1,'height':1,'sha256':sha}]})
            return open_reader.validate_comic('demo','Demo',chapters)
        a=comic([(1,'demo-vol-001'),(4,'demo-vol-002'),(5,'demo-vol-003')]);b=comic([(2,'demo-vol-004'),(3,'demo-vol-004')])
        merged=open_reader.merge_comics(a,b)
        self.assertEqual([x['id'] for x in merged['chapters']],['1','2','3','4','5'])
        self.assertEqual(merged['chapters'][1]['images'][0]['github']['repo'],'demo-vol-004')
if __name__=='__main__':unittest.main()
