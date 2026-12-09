"""Shared archive opt-in: actual Git graph rewrite, scoped to selected image paths."""
import hashlib, json, os, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from reusable import encrypt_native as n
from reusable.comic_storage_codec import restore_storage, encode_storage
from test_encrypt_native import git

class SharedHistoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.remote=self.root/'remote.git';self.remote.mkdir();git(self.remote,'init','--bare','--initial-branch=main');git(self.remote,'config','uploadpack.allowFilter','true')
        self.work=self.root/'work';self.work.mkdir();git(self.work,'init','--initial-branch=main')
        self.a='overrides/sample/1/1.png';self.b='partial/sample/2/2.jpg';self.other='overrides/other/1/1.png'
        self.data={self.a:os.urandom(128),self.b:os.urandom(97)}
        for name,data in ((self.a,b'old a'),(self.b,b'old b'),(self.other,b'other image'),('README.md',b'v1')):
            self.write(name,data)
        git(self.work,'add','.');git(self.work,'commit','-m','initial archive')
        self.first=git(self.work,'rev-parse','HEAD').decode().strip()
        git(self.work,'checkout','-b','side');self.write('side.txt',b'other side');git(self.work,'add','.');git(self.work,'commit','-m','side changes')
        git(self.work,'checkout','main');self.write('README.md',b'v2');self.write(self.a,b'previous a');git(self.work,'add','.');git(self.work,'commit','-m','main changes')
        git(self.work,'merge','--no-ff','side','-m','merge both branches')
        for name,data in self.data.items():self.write(name,data)
        git(self.work,'add','.');git(self.work,'commit','-m','current panels');git(self.work,'push',str(self.remote),'main')
        self.old=git(self.remote,'rev-parse','main').decode().strip();self.ledger=n.Ledger(self.root/'state.sqlite');self.addCleanup(self.ledger.db.close)
        self.rows=[{'repo':'open-reader','path':path,'sha':hashlib.sha256(data).hexdigest()} for path,data in self.data.items()]
    def write(self,name,data):
        p=self.work/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(data)
    def repo(self,budget=100000,authorize=True):
        r=n.NativeRepo(self.root/'cache','testowner','open-reader',self.ledger,str(self.remote),push_bytes=budget);r.fetch('main')
        if authorize:r.authorize_shared('sample',self.rows)
        return r
    def graph(self,head):
        result={}
        for oid in git(self.remote,'rev-list',head).decode().splitlines():
            msg=git(self.remote,'show','-s','--format=%s',oid).decode().strip()
            parent=git(self.remote,'show','-s','--format=%P',oid).decode().split()
            parent_msgs=tuple(git(self.remote,'show','-s','--format=%s',p).decode().strip() for p in parent)
            raw=git(self.remote,'ls-tree','-r','-z',oid)
            tree={path:meta for meta,path in (x.split(b'\t',1) for x in raw.split(b'\0') if x)}
            result[msg]=(parent_msgs,tree,oid)
        return result
    def test_shared_path_rewrite_preserves_merge_topology_and_other_history(self):
        original=self.graph(self.old);r=self.repo();result=r.process(self.rows,True)
        self.assertEqual(result['changed'],2);self.assertEqual(result['verified'],2)
        after=self.graph('main');self.assertEqual(set(after),set(original));wanted={p.encode() for p in self.data}
        for name,(parents,tree,oid) in after.items():
            before_parents,before_tree,_=original[name];self.assertEqual(parents,before_parents)
            self.assertEqual({k:v for k,v in tree.items() if k not in wanted},{k:v for k,v in before_tree.items() if k not in wanted})
            if oid!=r.head:self.assertFalse(wanted.intersection(tree))
        for row in self.rows:
            data=git(self.remote,'show','main:'+row['path']);self.assertNotEqual(data,self.data[row['path']]);self.assertEqual(restore_storage(data,row['sha']),self.data[row['path']])
        # Second run uses receipts and does not publish another commit.
        head=r.head;result=self.repo().process(self.rows,True);self.assertEqual(result['reused'],2);self.assertEqual(git(self.remote,'rev-parse','main').decode().strip(),head)
        # Restoring selected images does not affect unrelated history either.
        result=self.repo().process(self.rows,False);self.assertEqual(result['changed'],2);self.assertEqual(git(self.remote,'show','main:'+self.a),self.data[self.a]);self.assertEqual(set(self.graph('main')),set(original))
    def test_unchanged_images_still_scrubbed(self):
        for row in self.rows:self.write(row['path'],encode_storage(self.data[row['path']],row['sha']))
        git(self.work,'add','.');git(self.work,'commit','-m','encoded already');git(self.work,'push',str(self.remote),'main')
        r=self.repo();result=r.process(self.rows,True);self.assertEqual(result['changed'],0);self.assertFalse(r.has_history())
    def test_no_consent_and_extra_refs_refused(self):
        with self.assertRaisesRegex(RuntimeError,'Shared/non-volume'):self.repo(authorize=False).process(self.rows,True)
        git(self.remote,'update-ref','refs/tags/backup',self.old)
        with self.assertRaisesRegex(RuntimeError,'extra refs'):self.repo().process(self.rows,True)
        self.assertEqual(git(self.remote,'rev-parse','main').decode().strip(),self.old)
    def test_signed_affected_commit_rewritten_unsigned(self):
        raw=git(self.remote,'cat-file','commit',self.old);header,body=raw.split(b'\n\n',1)
        signature=(b'\ngpgsig -----BEGIN PGP SIGNATURE-----\n fake\n -----END PGP SIGNATURE-----'
                   b'\ngpgsig-sha256 -----BEGIN SSH SIGNATURE-----\n fake2\n -----END SSH SIGNATURE-----')
        extra=b'\nencoding UTF-8'
        oid=git(self.remote,'hash-object','-t','commit','-w','--stdin',data=header+signature+extra+b'\n\n'+body).decode().strip()
        git(self.remote,'update-ref','refs/heads/main',oid)
        before=self.graph(oid)
        with patch.object(n,'note') as note:
            result=self.repo().process(self.rows,True)
        self.assertEqual(result['changed'],2)
        self.assertTrue(any('1 rewritten signed commits become unsigned (2 signature headers removed)' in str(c) for c in note.call_args_list))
        after=self.graph('main');self.assertEqual(set(after),set(before))
        new=git(self.remote,'cat-file','commit','main');h,body2=new.split(b'\n\n',1)
        self.assertEqual(body2,body);self.assertIn(extra,h);self.assertNotIn(b'gpgsig',h);self.assertNotIn(b' fake',h)
        self.assertEqual([x for x in h.splitlines() if not x.startswith((b'tree ',b'parent '))], [x for x in (header+extra).splitlines() if not x.startswith((b'tree ',b'parent '))])
        for name,(parents,tree,_) in after.items():
            self.assertEqual(parents,before[name][0]);self.assertEqual({k:v for k,v in tree.items() if k not in {p.encode() for p in self.data}}, {k:v for k,v in before[name][1].items() if k not in {p.encode() for p in self.data}})
        self.assertFalse(self.repo().has_history())
    def test_unchanged_signed_parent_and_affected_merge_tag(self):
        # A signed parent with no selected paths stays byte-identical. A
        # mergetag referring to a rewritten parent must be removed; another
        # mergetag referring to an untouched parent remains byte-identical.
        empty=git(self.remote,'mktree',data=b'').strip()
        root_raw=git(self.remote,'cat-file','commit',self.first)
        header,body=root_raw.split(b'\n\n',1)
        header=b'\n'.join([b'tree '+empty]+header.splitlines()[1:])
        signed=git(self.remote,'hash-object','-t','commit','-w','--stdin',data=header+b'\ngpgsig -----BEGIN PGP SIGNATURE-----\n unchanged\n -----END PGP SIGNATURE-----\n\n'+body).strip()
        raw=git(self.remote,'cat-file','commit',self.old);header,body=raw.split(b'\n\n',1)
        parent=next(x[7:] for x in header.splitlines() if x.startswith(b'parent '))
        def tag(target):return b'\nmergetag object '+target+b'\n type commit\n tag example\n tagger test <test@example.invalid> 1000000000 +0000\n \n tag message\n -----BEGIN PGP SIGNATURE-----\n fake\n -----END PGP SIGNATURE-----'
        # Insert second parent before author (standard commit header order).
        lines=header.splitlines();lines.insert(2,b'parent '+signed)
        old=git(self.remote,'hash-object','-t','commit','-w','--stdin',data=b'\n'.join(lines)+tag(parent)+tag(signed)+b'\n\n'+body).decode().strip()
        git(self.remote,'update-ref','refs/heads/main',old)
        original_signed=git(self.remote,'cat-file','commit',signed.decode())
        r=self.repo();r.process(self.rows,True)
        new=git(self.remote,'cat-file','commit','main');h=new.split(b'\n\n',1)[0]
        self.assertIn(b'parent '+signed,h);self.assertIn(tag(signed),h);self.assertNotIn(tag(parent),h)
        self.assertEqual(git(self.remote,'cat-file','commit',signed.decode()),original_signed)
        self.assertIn(signed,git(self.remote,'rev-list','main').splitlines());self.assertFalse(r.has_history())
    def test_large_unrelated_history_fits_bitmap_transfer(self):
        # Divergent histories make a normal negative walk report redundant
        # remote-known objects. Receiver enforces the same actual byte limit.
        for i in range(3):
            self.write('unrelated.bin',os.urandom(128*1024))
            git(self.work,'add','.');git(self.work,'commit','-m',f'unrelated large revision {i}')
        git(self.work,'push',str(self.remote),'main')
        self.old=git(self.remote,'rev-parse','main').decode().strip()
        before=self.graph(self.old);limit=16000
        git(self.remote,'config','receive.maxInputSize',str(limit))
        r=self.repo(budget=limit)
        # Reproduce the actual false refusal in the old implementation.
        candidate=r.rewrite_shared([])
        old_ids=set(r.output('rev-list','--objects','--no-object-names',self.old).splitlines())
        negative=set(r.output('rev-list','--objects','--no-object-names',candidate,'^'+self.old).splitlines())
        self.assertTrue(negative & old_ids)
        with patch.object(r,'measure_shared_pack',wraps=r.measure_shared_pack) as measured:
            result=r.process(self.rows,True)
        self.assertTrue(measured.called)
        self.assertEqual(result['changed'],2);self.assertEqual(result['verified'],2)
        after=self.graph('main');self.assertEqual(set(before),set(after))
        for name,(parents,tree,_) in after.items():
            old_parents,old_tree,_=before[name];self.assertEqual(parents,old_parents)
            self.assertEqual({k:v for k,v in tree.items() if k not in {p.encode() for p in self.data}}, {k:v for k,v in old_tree.items() if k not in {p.encode() for p in self.data}})
        self.assertFalse(r.has_history())
        self.assertEqual(git(self.remote,'show','main:unrelated.bin'),git(self.work,'show','main:unrelated.bin'))
        for row in self.rows:self.assertEqual(restore_storage(git(self.remote,'show','main:'+row['path']),row['sha']),self.data[row['path']])

    def test_bitmap_preflight_stays_under_budget_and_detects_count_mismatch(self):
        r=self.repo(budget=16000);old=r.head
        r.output('repack','-a','-b');commit=r.rewrite_shared([])
        all_ids=lambda head:set(r.output('rev-list','--objects','--no-object-names',head).splitlines())
        expected=len(all_ids(commit)-all_ids(old))
        self.assertLess(r.measure_shared_pack(old,commit,expected),r.push_bytes)
        with self.assertRaisesRegex(RuntimeError,'Bitmap pack inventory'):
            r.measure_shared_pack(old,commit,expected+1)
        r.push_bytes=50
        with self.assertRaisesRegex(OverflowError,'exceeds configured push budget'):
            r.measure_shared_pack(old,commit,expected)
        self.assertEqual(git(self.remote,'rev-parse','main').decode().strip(),old)

    def test_capacity_guard_before_push(self):
        with self.assertRaisesRegex(RuntimeError,'Shared history rewrite pack exceeds'):self.repo(budget=500).process(self.rows,True)
        self.assertEqual(git(self.remote,'rev-parse','main').decode().strip(),self.old)
    def test_wrong_checksum_and_unapproved_paths_refused(self):
        r=self.repo()
        with self.assertRaisesRegex(RuntimeError,'Unapproved'):r.rewrite_shared([(self.other,'100644','a'*40)])
        with self.assertRaises(ValueError):r.process([{**self.rows[0],'sha':'f'*64}],True)
        self.assertEqual(git(self.remote,'rev-parse','main').decode().strip(),self.old)
    def test_execute_consent_and_checkpoint_cleanup(self):
        class Site:
            def __init__(self):self.states=[];self.token_calls=[]
            def call(self,path,data=None):
                if path.endswith('/config'):return {'owner':'testowner'}
                self.states.append(data);return {'ok':True}
            def token(self,slug,repo,owner,write):
                self.token_calls.append(repo);return {'branch':'main','repository_size_kib':10,'expires_at':'2099-01-01T00:00:00Z','token':'test'}
        site=Site();state=self.root/'state';actual=n.NativeRepo
        def make(cache,owner,repo,ledger,remote,auth,**kw):return actual(cache,owner,repo,ledger,str(self.remote),None,**kw)
        job={'id':'test','origin':'https://reader.example','owner':'testowner','mode':'save','jobs':[{'slug':'sample','desired':True}]}
        def plan(site,slug,write):return self.rows,'catalog'
        with patch.object(n,'NativeRepo',side_effect=make):
            n.execute(job,self.ledger,state,site=site,plan_fn=plan,before_shared=lambda slug,files:slug=='sample' and files==self.rows)
            head=git(self.remote,'rev-parse','main');self.assertEqual(site.states[-1]['status'],'verified');self.assertFalse((state/'repos/testowner/open-reader').exists())
            with patch.object(actual,'fetch',side_effect=AssertionError('No image fetch allowed')):
                n.execute({**job,'id':'next'},self.ledger,state,site=site,plan_fn=plan,before_shared=lambda *a:True)
            self.assertEqual(git(self.remote,'rev-parse','main'),head);self.assertEqual(site.states[-1]['status'],'verified')
            # Another comic rewrites its own shared paths. The first comic's
            # checkpoint HEAD changes, but its files need only a tree proof.
            other=actual(self.root/'other-cache','testowner','open-reader',self.ledger,str(self.remote));other.fetch('main')
            other_rows=[{'repo':'open-reader','path':self.other,'sha':hashlib.sha256(b'other image').hexdigest()}]
            other.authorize_shared('other',other_rows);other.process(other_rows,True)
            new_head=git(self.remote,'rev-parse','main');self.assertNotEqual(new_head,head)
            with patch.object(actual,'fetch',side_effect=AssertionError('Shared receipts should reuse metadata only')):
                n.execute({**job,'id':'after-other'},self.ledger,state,site=site,plan_fn=plan,before_shared=lambda *a:True)
            self.assertEqual(git(self.remote,'rev-parse','main'),new_head);self.assertFalse((state/'repos/testowner/open-reader').exists())
    def test_empty_unrelated_tree_preserved(self):
        empty=git(self.remote,'mktree',data=b'').strip();original_tree=git(self.remote,'rev-parse','main^{tree}').decode().strip()
        root_entries=git(self.remote,'ls-tree','-z',original_tree)
        tree=git(self.remote,'mktree','-z',data=root_entries+b'040000 tree '+empty+b'\tEMPTY\0').decode().strip()
        head=git(self.remote,'commit-tree',tree,'-p',self.old,'-m','empty directory object').decode().strip();git(self.remote,'update-ref','refs/heads/main',head)
        r=self.repo();r.process(self.rows,True)
        self.assertEqual(git(self.remote,'rev-parse','main:EMPTY').strip(),empty)

if __name__=='__main__':unittest.main()
