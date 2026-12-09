"""Real bare Git remote tests; no external account or network traffic."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from reusable.encrypt_native import NativeRepo,Ledger,validate_plan,git_oid,clean_env,Paused
from reusable.comic_storage_codec import encode_storage,restore_storage


def git(path,*args,data=None):
    env=clean_env();env.update(GIT_AUTHOR_NAME='test',GIT_AUTHOR_EMAIL='test@example.invalid',GIT_COMMITTER_NAME='test',GIT_COMMITTER_EMAIL='test@example.invalid')
    return subprocess.run(['git',*args],cwd=path,input=data,env=env,check=True,capture_output=True).stdout


class NativeGitTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
        self.remote=self.root/'remote.git';self.remote.mkdir();git(self.remote,'init','--bare','--initial-branch=main')
        self.work=self.root/'work';self.work.mkdir();git(self.work,'init','--initial-branch=main')
        self.rows=[];self.originals={}
        for i in range(7):
            path=f'chapters/1/{i:04d}.png';data=bytes([i])*1000+os.urandom(100)
            self.originals[path]=data;sha=hashlib.sha256(data).hexdigest();self.rows.append({'repo':'sample-vol-001','path':path,'sha':sha})
            p=self.work/path;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(encode_storage(data,sha) if i==0 else data)
        (self.work/'README.md').write_bytes(b'preserve me')
        git(self.work,'add','.');git(self.work,'commit','-m','initial archive');git(self.work,'push',str(self.remote),'main');self.initial=git(self.work,'rev-parse','HEAD').strip()
        self.ledger=Ledger(self.root/'state.sqlite');self.addCleanup(self.ledger.db.close)
    def instance(self,budget=10_000):
        r=NativeRepo(self.root/'cache','testowner','sample-vol-001',self.ledger,str(self.remote),push_bytes=budget);r.fetch('main');return r
    def assert_format(self,target):
        for row in self.rows:
            data=git(self.remote,'show','main:'+row['path']);self.assertEqual(restore_storage(data,row['sha']),self.originals[row['path']]);self.assertEqual(data!=self.originals[row['path']],target)
        self.assertEqual(git(self.remote,'show','main:README.md'),b'preserve me')
    def assert_single_snapshot(self):
        self.assertEqual(git(self.remote,'rev-list','--count','--all').strip(),b'1')
        head=git(self.remote,'rev-parse','main').strip()
        self.assertEqual(git(self.remote,'rev-list','--parents','-n','1','main').split(),[head])
        live=set(git(self.remote,'ls-tree','-r','--object-only','main').splitlines())
        reachable=git(self.remote,'rev-list','--objects','--no-object-names','--all')
        objects=git(self.remote,'cat-file','--batch-check=%(objectname) %(objecttype)',data=reachable)
        self.assertEqual({line.split()[0] for line in objects.splitlines() if line.endswith(b' blob')},live)
    def test_batch_encode_verify_restore(self):
        r=self.instance();real=r.publish;published=[]
        def observe(items):
            if len(items)>3:raise OverflowError('simulated explicit provider pack rejection')
            real(items);published.append(len(items));self.assert_single_snapshot()
        with patch.object(r,'publish',side_effect=observe):result=r.process(self.rows,True)
        self.assertEqual(result['changed'],6);self.assert_format(True);self.assertGreater(len(published),1);self.assertEqual(sum(published),6)
        r=self.instance();head=r.head;result=r.process(self.rows,True);self.assertEqual(result['reused'],7);self.assertEqual(result['changed'],0)
        self.assertEqual(r.head,head);self.assert_single_snapshot()
        self.assertEqual(r.process(self.rows,None)['encrypted'],7)
        with self.ledger.db:self.ledger.db.execute("DELETE FROM events WHERE kind='push'")
        r.process(self.rows,False);self.assert_format(False);self.assert_single_snapshot()
        self.assertNotEqual(subprocess.run(['git','merge-base','--is-ancestor',self.initial.decode(),'main'],cwd=self.remote,capture_output=True).returncode,0)
    def test_interrupted_resume_and_changed_identity(self):
        r=self.instance();real=r.publish;published=0
        def interrupt(items):
            nonlocal published
            if len(items)>3:raise OverflowError('simulated explicit provider pack rejection')
            if published:raise KeyboardInterrupt()
            real(items);published+=1;self.assert_single_snapshot()
        with patch.object(r,'publish',side_effect=interrupt),self.assertRaises(KeyboardInterrupt):r.process(self.rows,True)
        self.assert_single_snapshot()
        r=self.instance();result=r.process(self.rows,True);self.assertGreater(result['reused'],0);self.assert_format(True);self.assert_single_snapshot()
        # External writer follows current branch before changing one image.
        git(self.work,'fetch',str(self.remote),'main');git(self.work,'reset','--hard','FETCH_HEAD')
        row=self.rows[0];(self.work/row['path']).write_bytes(self.originals[row['path']]);git(self.work,'add','.');git(self.work,'commit','-m','change one file');git(self.work,'push',str(self.remote),'main')
        with self.ledger.db:self.ledger.db.execute("DELETE FROM events WHERE kind='push'")
        r=self.instance();result=r.process(self.rows,True);self.assertEqual(result['changed'],1);self.assertEqual(result['reused'],6);self.assert_format(True);self.assert_single_snapshot()
    def test_already_matching_history_compacted(self):
        row=self.rows[0];old=b'obsolete original';(self.work/row['path']).write_bytes(old);git(self.work,'add','.');git(self.work,'commit','-m','old bytes');(self.work/row['path']).write_bytes(encode_storage(self.originals[row['path']],row['sha']));git(self.work,'add','.');git(self.work,'commit','-m','restore current');git(self.work,'push',str(self.remote),'main')
        r=self.instance();before=r.tree();self.assertGreater(r.capacity(before,[row],False)['historicalOnlyBytes'],0)
        result=r.process([row],True);self.assertEqual(result['changed'],0);self.assertEqual(r.tree(),before);self.assert_single_snapshot();self.assertEqual(r.capacity(r.tree(),[row],False)['historicalOnlyBytes'],0)
        # Unreachable old objects still exist in the remote object store. Never claim GitHub GC.
        self.assertEqual(git(self.remote,'cat-file','blob',git_oid(old)),old)
    def test_extra_branch_tag_and_shared_refused(self):
        for ref in ('refs/heads/backup','refs/tags/backup','refs/notes/backup'):
            git(self.remote,'update-ref',ref,self.initial.decode());r=self.instance()
            with self.assertRaisesRegex(RuntimeError,'extra refs'):r.process(self.rows,True)
            self.assertEqual(git(self.remote,'rev-parse','main').strip(),self.initial)
            git(self.remote,'update-ref','-d',ref)
        r=self.instance();r.repo='open-reader'
        with self.assertRaisesRegex(RuntimeError,'Shared/non-volume'):r.process(self.rows,True)
        self.assertEqual(git(self.remote,'rev-parse','main').strip(),self.initial)
    def test_full_snapshot_budget_guard(self):
        r=self.instance(4500)
        with self.assertRaisesRegex(RuntimeError,'Complete snapshot exceeds configured push budget'):r.process(self.rows,True)
        self.assertEqual(git(self.remote,'rev-parse','main').strip(),self.initial)
        self.assertEqual(self.ledger.db.execute("SELECT count(*) FROM events WHERE kind='push'").fetchone()[0],0)
    def test_reported_size_guard(self):
        from reusable.encrypt_native import REPO_BYTES
        r=self.instance();r.reported_bytes=REPO_BYTES-100
        with self.assertRaisesRegex(RuntimeError,'repository capacity'):r.process(self.rows,True)
        self.assertEqual(git(self.remote,'rev-parse','main').strip(),self.initial)
    def test_conflicting_remote_ref(self):
        r=self.instance();(self.work/'README.md').write_text('external change');git(self.work,'add','.');git(self.work,'commit','-m','external update');git(self.work,'push',str(self.remote),'main')
        with self.assertRaisesRegex(RuntimeError,'Remote refs changed'):r.process(self.rows,True)
        self.assertEqual(git(self.remote,'show','main:README.md'),b'external change')
    def test_integrity_mismatch_no_push(self):
        r=self.instance();wrong=[{**self.rows[1],'sha':'a'*64}]
        with self.assertRaisesRegex(ValueError,'Storage integrity mismatch'):r.process(wrong,True)
        self.assertEqual(git(self.remote,'rev-parse','main').strip(),self.initial)
    def test_pack_rejection_splits(self):
        r=self.instance();real=r.publish;sizes=[]
        def split(items):
            sizes.append(len(items))
            if len(items)>3:raise OverflowError('simulated explicit pack-size rejection')
            return real(items)
        with patch.object(r,'publish',side_effect=split):r.process(self.rows,True)
        self.assertEqual(sizes,[6,3,3]);self.assert_format(True);self.assert_single_snapshot()
    def test_browser_receipts_and_overlapping_quota_import(self):
        import time
        row=self.rows[0];r=self.instance();entry=r.tree()[row['path']];now=time.time()*1000
        job={'id':'first','owner':'testowner','jobs':[{'slug':'sample','desired':True}],'quota':{'requests':[now,now],'writes':[now],'points':[[now,5]],'workerDay':int(now//86400000),'workerRequests':10},'receipts':[{'repo':row['repo'],'path':row['path'],'original':row['sha'],'sha':entry[2],'target':True,'size':entry[3]}]}
        self.ledger.import_browser(job);self.ledger.import_browser({**job,'id':'second'})
        self.assertEqual(self.ledger.db.execute("SELECT sum(cost) FROM events WHERE kind='api'").fetchone()[0],2)
        self.assertEqual(self.ledger.db.execute("SELECT sum(cost) FROM events WHERE kind='worker'").fetchone()[0],10)
        result=r.process(self.rows,True);self.assertEqual(result['reused'],1);self.assertEqual(result['changed'],6)
    def test_native_provider_cooldown_persists(self):
        import time
        self.assertEqual(self.ledger.throttle('git-push',delay=150),1)
        self.assertEqual(self.ledger.throttle('git-push'),2)
        self.assertGreater(self.ledger.db.execute("SELECT until FROM pauses WHERE provider='github'").fetchone()[0],time.time()+145)
        self.ledger.finish('job','sample');self.assertTrue(self.ledger.completed('job','sample'));self.assertFalse(self.ledger.completed('other','sample'))
    def test_old_completion_and_shared_block_do_not_certify_or_stop_other_comics(self):
        from reusable.encrypt_native import execute
        from unittest.mock import MagicMock
        job={'id':'legacy-job','origin':'https://reader.example','owner':'testowner','mode':'save','jobs':[{'slug':'sample','desired':True},{'slug':'other','desired':True}]}
        self.ledger.finish(job['id'],'sample')
        first=[self.rows[0],{'repo':'open-reader','path':'overrides/sample/1.png','sha':'a'*64}]
        second=[{'repo':'other-vol-001','path':'chapters/1/1.png','sha':'b'*64}]
        site=MagicMock();site.call.return_value={'owner':'testowner'};site.token.return_value={'branch':'main','repository_size_kib':12}
        repos=[]
        def make(*args,**kwargs):
            self.assertEqual(kwargs['reported_bytes'],12*1024)
            repo=MagicMock();repo.process.return_value={'verified':1,'encrypted':1};repo.receipt_only_snapshot.return_value=False;repo.head='a'*40;repo.branch='refs/heads/main';repos.append(args[2]);return repo
        with patch('reusable.encrypt_native.Site',return_value=site),patch('reusable.encrypt_native.plan',side_effect=lambda _,slug,write:(first if slug=='sample' else second,'fingerprint')),patch('reusable.encrypt_native.NativeRepo',side_effect=make):
            with self.assertRaisesRegex(RuntimeError,'shared history not rewritten for: sample'):execute(job,self.ledger,self.root)
        self.assertEqual(repos,['sample-vol-001','other-vol-001'])
        self.assertFalse(self.ledger.completed('legacy-job:snapshot-v1','sample'))
        self.assertTrue(self.ledger.completed('legacy-job:snapshot-v1','other'))
        self.assertEqual([x.args[1] for x in site.token.call_args_list],repos)
    def test_catalog_validation(self):
        self.assertEqual(validate_plan('sample',self.rows),self.rows)
        with self.assertRaises(ValueError):validate_plan('sample',[{**self.rows[0],'path':'chapters/../a.png'}])

if __name__=='__main__':unittest.main()
