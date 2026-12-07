import hashlib,json,os,subprocess,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from reusable import repository_maintenance as m
from reusable.comic_storage_codec import restore_storage

class ConversionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.remote=self.root/'archive.git';self.work=self.root/'work';self.work.mkdir()
        self.env=os.environ.copy();self.journal=self.root/'checkpoint.json'
        self.git(self.root,'init','--bare',str(self.remote));self.git(self.work,'init','-b','main')
        self.rows=[];self.raw={}
        for i in range(5):
            path=f'chapters/1/{i:03}.png';b=(f'fixture page {i} '*20).encode();p=self.work/path;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b)
            self.raw[path]=b;self.rows.append({'path':path,'sha':hashlib.sha256(b).hexdigest()})
        (self.work/'README.md').write_text('unchanged')
        self.git(self.work,'add','.');self.git(self.work,'commit','-m','initial');(self.work/'README.md').write_text('still unchanged');self.git(self.work,'commit','-am','second');self.git(self.work,'push',str(self.remote),'main')
        self.original_tree=self.git(self.remote,'rev-parse','main^{tree}').decode().strip()
    def git(self,work,*args):return subprocess.check_output(['git','-c','user.name=Test','-c','user.email=test@example.invalid',*args],cwd=work,stderr=subprocess.DEVNULL)
    def convert(self,desired=True):
        head=self.git(self.remote,'rev-parse','main').decode().strip();tree=self.git(self.remote,'rev-parse','main^{tree}').decode().strip()
        return m.convert_snapshot_batches(str(self.remote),'main',head,tree,self.env,rows=self.rows,desired=desired,journal=self.journal,batch_bytes=1024,batch_files=2,push_interval=0)
    def assert_encoded(self):
        for row in self.rows:
            b=self.git(self.remote,'show','main:'+row['path']);self.assertNotEqual(b,self.raw[row['path']]);self.assertEqual(restore_storage(b,row['sha']),self.raw[row['path']])
        self.assertEqual(self.git(self.remote,'rev-list','--count','main').strip(),b'1');self.assertEqual(self.git(self.remote,'show','main:README.md'),b'still unchanged')
    def test_batched_and_restore(self):
        real=m.git_call;pushes=[]
        def observe(work,env,*args,**kw):
            r=real(work,env,*args,**kw)
            if args[0]=='push':
                pushes.append(args);self.assertEqual(self.git(self.remote,'rev-list','--count','main').strip(),b'1')
            return r
        with patch.object(m,'git_call',observe):r=self.convert()
        self.assertEqual(len(pushes),3);self.assertEqual(r['processed'],5);self.assert_encoded();self.assertEqual(json.loads(self.journal.read_text())['next'],5)
        r2=self.convert();self.assertEqual(r2['head'],r['head']);self.assertTrue(r2['resumed'])
        r3=self.convert(False);self.assertEqual(r3['tree'],self.original_tree)
    def test_resume_after_interrupted_second_batch(self):
        real=m.git_call;count=0
        def interrupt(work,env,*args,**kw):
            nonlocal count
            if args[0]=='push':
                count+=1
                if count==2:raise RuntimeError('synthetic interruption')
            return real(work,env,*args,**kw)
        with patch.object(m,'git_call',interrupt):
            with self.assertRaisesRegex(RuntimeError,'synthetic interruption'):self.convert()
        self.assertEqual(json.loads(self.journal.read_text())['next'],2)
        r=self.convert();self.assertEqual(r['changed'],3);self.assert_encoded()
    def test_resume_after_push_response_loss(self):
        real=m._conversion_checkpoint
        def interrupt(path,value):
            if value['next']==2 and value.get('pending') is None:raise RuntimeError('crash after push')
            return real(path,value)
        with patch.object(m,'_conversion_checkpoint',interrupt):
            with self.assertRaisesRegex(RuntimeError,'crash after push'):self.convert()
        self.assertEqual(json.loads(self.journal.read_text())['pending']['next'],2)
        r=self.convert();self.assertEqual(r['changed'],3);self.assert_encoded()
    def test_size_rejection_shrinks_batch(self):
        real=m.git_call;count=0
        def reject(work,env,*args,**kw):
            nonlocal count
            if args[0]=='push':
                count+=1
                if count==1:raise RuntimeError('pack exceeds maximum allowed size')
            return real(work,env,*args,**kw)
        with patch.object(m,'git_call',reject):r=self.convert()
        self.assertEqual(r['processed'],5);self.assert_encoded();self.assertGreater(count,3)
    def test_other_refs_refused(self):
        self.git(self.remote,'branch','backup','main')
        with self.assertRaisesRegex(RuntimeError,'Other refs'):self.convert()
        self.assertEqual(self.git(self.remote,'rev-parse','main^{tree}').decode().strip(),self.original_tree)

if __name__=='__main__':unittest.main()
