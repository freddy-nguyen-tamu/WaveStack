import hashlib, os, pathlib, subprocess, tempfile, unittest
from reusable.repository_maintenance import compact_snapshot
from reusable.comic_storage_codec import restore_storage

class MaintenanceTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=pathlib.Path(self.temp.name); self.repo=self.root/'archive.git';self.work=self.root/'work'
        self.work.mkdir();self.run_git(self.root,'init','--bare',str(self.repo));self.run_git(self.work,'init','-b','main')
        self.run_git(self.work,'remote','add','origin',str(self.repo));self.path='chapters/1/001.png';p=self.work/self.path;p.parent.mkdir(parents=True);p.write_bytes(b'old image data');self.run_git(self.work,'add','.');self.run_git(self.work,'commit','-m','old');self.raw=b'current image data';p.write_bytes(self.raw);(self.work/'manifest.json').write_text('{"title":"fixture"}');self.run_git(self.work,'add','.');self.run_git(self.work,'commit','-m','current');self.run_git(self.work,'push','origin','main');self.head=self.run_git(self.repo,'rev-parse','main');self.tree=self.run_git(self.repo,'rev-parse','main^{tree}')
    def run_git(self,cwd,*args):
        return subprocess.check_output(['git','-c','user.name=Test','-c','user.email=test@example.invalid',*args],cwd=cwd,stderr=subprocess.STDOUT).decode().strip()
    def test_compacts_current_tree(self):
        r=compact_snapshot(str(self.repo),'main',self.head,self.tree,os.environ.copy(),filter_blobs=False)
        self.assertEqual(r['tree'],self.tree);self.assertEqual(self.run_git(self.repo,'rev-list','--count','main'),'1');self.assertEqual(self.run_git(self.repo,'rev-parse','main'),r['head'])
    def test_conversion_roundtrip(self):
        rows=[{'path':self.path,'sha':hashlib.sha256(self.raw).hexdigest()}]
        r=compact_snapshot(str(self.repo),'main',self.head,self.tree,os.environ.copy(),rows=rows,desired=True)
        self.assertEqual(r['changed'],1);self.assertEqual(self.run_git(self.repo,'rev-list','--count','main'),'1');raw=subprocess.check_output(['git','show','main:'+self.path],cwd=self.repo);self.assertNotEqual(raw,self.raw);self.assertEqual(restore_storage(raw,rows[0]['sha']),self.raw)
        same=compact_snapshot(str(self.repo),'main',r['head'],r['tree'],os.environ.copy(),rows=rows,desired=True);self.assertEqual(same['head'],r['head']);self.assertEqual(same['changed'],0)
        back=compact_snapshot(str(self.repo),'main',r['head'],r['tree'],os.environ.copy(),rows=rows,desired=False);self.assertEqual(back['tree'],self.tree);self.assertEqual(self.run_git(self.repo,'rev-list','--count','main'),'1')
    def test_ref_guard(self):
        self.run_git(self.repo,'branch','backup','main')
        with self.assertRaisesRegex(RuntimeError,'Other refs'):compact_snapshot(str(self.repo),'main',self.head,self.tree,os.environ.copy(),filter_blobs=False)
        self.assertEqual(self.run_git(self.repo,'rev-parse','main'),self.head)
    def test_stale_head_refused(self):
        with self.assertRaisesRegex(RuntimeError,'branch changed'):compact_snapshot(str(self.repo),'main','a'*40,self.tree,os.environ.copy(),filter_blobs=False)
        self.assertEqual(self.run_git(self.repo,'rev-parse','main'),self.head)

    def test_already_matching_bytes_still_compact_obsolete_history(self):
        rows=[{'path':self.path,'sha':hashlib.sha256(self.raw).hexdigest()}]
        r=compact_snapshot(str(self.repo),'main',self.head,self.tree,os.environ.copy(),rows=rows,desired=False)
        self.assertEqual(r['changed'],0)
        self.assertTrue(r['compacted'])
        self.assertEqual(r['tree'],self.tree)
        self.assertEqual(self.run_git(self.repo,'rev-list','--count','main'),'1')
        again=compact_snapshot(str(self.repo),'main',r['head'],r['tree'],os.environ.copy(),rows=rows,desired=False)
        self.assertFalse(again['compacted'])
        self.assertEqual(again['head'],r['head'])
