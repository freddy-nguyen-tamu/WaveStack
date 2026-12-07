import hashlib, json, sqlite3, subprocess, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from reusable import engine, archive_inventory, open_reader_focused
from reusable.volume_spanning import archive_spanning, locations, partition
from reusable.comic_storage_codec import restore_storage

class SpanningTest(unittest.TestCase):
    def test_partition(self):
        self.assertEqual(partition([400000,400000,400000],5*1024**2),[(0,2),(2,3)])
        with self.assertRaises(ValueError):partition([100*1024**2],700*1024**2)
        self.assertEqual(partition([1]*9,5*1024**2,max_files=8),[(0,4),(4,8),(8,9)])
    def test_native_real_git_retry_and_reader(self):
        with tempfile.TemporaryDirectory() as tmp, sqlite3.connect(':memory:') as db:
            root=Path(tmp);raw=[];files=[];images=[];remotes={}
            db.executescript('CREATE TABLE options(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE push_events(repository TEXT,ts REAL);CREATE TABLE repositories(name TEXT PRIMARY KEY,logical_bytes INTEGER,file_count INTEGER,last_sha TEXT,updated_at TEXT);CREATE TABLE chapters(chapter_id TEXT PRIMARY KEY,repository TEXT,commit_sha TEXT,bytes INTEGER,pages_json TEXT,label TEXT,status TEXT,updated_at TEXT,ordinal INTEGER);CREATE TABLE deployments(project TEXT,production_url TEXT);')
            for k,v in [('github_owner','testuser'),('series_slug','demo'),('series_title','Demo')]:engine.set_option(db,k,v)
            db.execute("INSERT INTO chapters(chapter_id,status,ordinal) VALUES('2','PENDING',1)")
            db.execute("INSERT INTO repositories(name,logical_bytes,file_count) VALUES('demo-vol-003',10,1)")
            for i in range(3):
                b=bytes([i+1])*400000;f=root/f'{i+1:04d}.png';f.write_bytes(b);raw.append(b);files.append(f);images.append({'sha256':hashlib.sha256(b).hexdigest(),'bytes':len(b),'width':1,'height':1})
            manifest={'chapter_id':'2','ordinal':1,'images':images,'label':'Chapter 2'}
            ch=engine.Chapter('2','Chapter 2','https://example.invalid/2')
            def ensure(repo,*args):
                if repo not in remotes:
                    p=root/(repo+'.git');subprocess.run(['git','init','--bare',str(p)],check=True,capture_output=True);remotes[repo]=p
                return remotes[repo].as_uri()
            original=engine.stage_one_chapter
            def interrupted(*args,**kwargs):
                if kwargs.get('canonical_manifest') is not None:raise RuntimeError('simulated connection loss')
                return original(*args,**kwargs)
            with patch.dict(engine.CONFIG,{'github_repo_target_mib':5}),patch.object(engine,'ensure_remote_repo',side_effect=ensure),patch.object(engine,'event'),patch('reusable.github_streaming.load_mode',return_value={'owner':'testuser'}),patch('reusable.reader_issue_feed.write_issue_feed'),patch.object(engine,'ensure_cleanup'),patch.object(engine,'stage_one_chapter',side_effect=interrupted):
                with self.assertRaisesRegex(RuntimeError,'simulated'):archive_spanning(engine,db,'demo',ch,files,manifest,root,'token',lambda r:None,{})
                self.assertEqual(db.execute('SELECT status FROM chapters').fetchone()[0],'PENDING')
                old_commit=subprocess.check_output(['git','--git-dir',str(remotes['demo-vol-004']),'rev-parse','main']).strip()
                self.assertNotIn(b'manifest.json',subprocess.check_output(['git','--git-dir',str(remotes['demo-vol-004']),'ls-tree','-r','main']))
            with patch.dict(engine.CONFIG,{'github_repo_target_mib':5}),patch.object(engine,'ensure_remote_repo',side_effect=ensure),patch.object(engine,'event'),patch('reusable.github_streaming.load_mode',return_value={'owner':'testuser'}),patch('reusable.reader_issue_feed.write_issue_feed'),patch.object(engine,'ensure_cleanup'):
                final=archive_spanning(engine,db,'demo',ch,files,manifest,root,'token',lambda r:None,{})
                comic=open_reader_focused.current_comic(engine,db)
            self.assertEqual(subprocess.check_output(['git','--git-dir',str(remotes['demo-vol-004']),'rev-parse','main']).strip(),old_commit)
            self.assertEqual([i['github']['repo'] for i in comic['chapters'][0]['images']],['demo-vol-004','demo-vol-004','demo-vol-005'])
            anchor='demo-vol-005';canonical=subprocess.check_output(['git','--git-dir',str(remotes[anchor]),'show','main:chapters/2/manifest.json']);self.assertEqual(json.loads(canonical),final)
            for (repo,path,im),b in zip(locations(final,anchor),raw):
                stored=subprocess.check_output(['git','--git-dir',str(remotes[repo]),'show','main:'+path]);self.assertEqual(restore_storage(stored,im['sha256']),b)
            oldgit=archive_inventory._git
            def localgit(work,env,*args,**kwargs):
                if args[:3]==('remote','add','origin') and args[3].startswith('https://github.com/'):
                    args=(*args[:3],remotes[Path(args[3]).stem].as_uri())
                return oldgit(work,env,*args,**kwargs)
            with patch.object(archive_inventory,'_git',side_effect=localgit):
                recovered=archive_inventory.read_remote_chapters('testuser',anchor,engine.isolated_git_environment(),remote_url=remotes[anchor].as_uri())
            self.assertEqual(recovered[0]['manifest'],final)
            self.assertEqual(db.execute('SELECT status FROM chapters').fetchone()[0],'ARCHIVED_PENDING_DEPLOYMENT')
    def test_reject_external(self):
        with self.assertRaises(ValueError):locations({'remote_files':['chapters/2/a.png','chapters/2/b.png'],'remote_repositories':['demo-vol-001','other-vol-002'],'images':[{},{}]},'demo-vol-001')
if __name__=='__main__':unittest.main()
