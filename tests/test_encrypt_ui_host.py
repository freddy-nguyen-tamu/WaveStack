"""Real native-message subprocess + real bare Git repo; mocked authorized site."""
import hashlib, json, os, subprocess, sys, tempfile, unittest, uuid, threading, sqlite3
from pathlib import Path
from reusable.encrypt_ui_host import read_message,write_message
from reusable.comic_storage_codec import restore_storage
from reusable.encrypt_native import clean_env

ROOT=Path(__file__).resolve().parents[1]
ORIGIN='https://open-reader.av-chatbot1.workers.dev'

def git(path,*args):
    env=clean_env();env.update(GIT_AUTHOR_NAME='test',GIT_AUTHOR_EMAIL='test@example.invalid',GIT_COMMITTER_NAME='test',GIT_COMMITTER_EMAIL='test@example.invalid')
    return subprocess.run(['git',*args],cwd=path,env=env,check=True,capture_output=True).stdout

class NativeHostTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
        self.remote=self.root/'remote.git';self.remote.mkdir();git(self.remote,'init','--bare','--initial-branch=main');git(self.remote,'config','uploadpack.allowFilter','true')
        work=self.root/'work';work.mkdir();git(work,'init','--initial-branch=main')
        self.rows=[]
        for i in range(3):
            name=f'chapters/1/{i}.png';p=work/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b'old image '+bytes([i]));
            self.rows.append((name,os.urandom(2048+i*101)))
        (work/'README.md').write_bytes(b'unchanged')
        git(work,'add','.');git(work,'commit','-m','old image history');git(work,'push',str(self.remote),'main')
        for name,raw in self.rows:(work/name).write_bytes(raw)
        git(work,'add','.');git(work,'commit','-m','current images');git(work,'push',str(self.remote),'main')
        (self.root/'.archiver_state').mkdir();(self.root/'.archiver_state/open_reader_registry.json').write_text(json.dumps({'worker_url':ORIGIN}))
    def run_host(self,stop=False,origin=ORIGIN,shared=False,approve=True):
        code="""from pathlib import Path
import sys
from reusable import encrypt_native as n, encrypt_ui_host as h
n.ROOT=Path(sys.argv[1]); actual=n.NativeRepo
# Only transport endpoint is replaced: all pack, hash, capacity, lease and
# checkpoint logic is production code. No remote account access in this test.
def repo(cache,owner,name,ledger,remote,auth,**kw):return actual(cache,owner,name,ledger,Path(sys.argv[2]).as_uri(),None,**kw)
n.NativeRepo=repo
raise SystemExit(h.main())"""
        p=subprocess.Popen([sys.executable,'-c',code,str(self.root),str(self.remote)],cwd=ROOT,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        timer=threading.Timer(30,p.kill);timer.start();self.addCleanup(timer.cancel)
        job={'version':1,'id':str(uuid.uuid4()),'mode':'save','authorized':True,'origin':origin,'owner':'testowner','jobs':[{'slug':'sample','desired':True}]}
        write_message(p.stdin,{'type':'start','job':job});messages=[];states=[]
        try:
            while True:
                m=read_message(p.stdout)
                if m is None: self.fail('Host exited unexpectedly: '+p.stderr.read().decode(errors='replace'))
                messages.append(m)
                if m['type']=='done':break
                if m['type']!='request':continue
                if stop:write_message(p.stdin,{'type':'stop'});stop=False;continue
                op=m.get('operation');path=m.get('path');data=m.get('data')
                if op=='receipts':result={'rows':[],'more':False}
                elif op=='capacity':result=None
                elif op=='shared-consent':
                    self.assertTrue(shared);self.assertEqual(m['slug'],'sample');self.assertEqual(m['count'],len(self.rows));result={'authorized':approve}
                elif op=='plan':
                    rows=[{'repo':'open-reader' if shared else 'sample-vol-001','path':name,'sha':hashlib.sha256(raw).hexdigest()} for name,raw in self.rows]
                    result={'rows':rows[m['offset']:m['offset']+1000],'fingerprint':hashlib.sha256(json.dumps(rows,separators=(',',':')).encode()).hexdigest(),'more':False}
                elif path=='/api/encrypt/config':result={'owner':'testowner'}
                elif path=='/api/encrypt/manifest/sample':result={'chapters':[{'images':[{'github':{'repo':'sample-vol-001','path':name},'url':'/api/github-image/sample/'+name,'sha256':hashlib.sha256(raw).hexdigest()} for name,raw in self.rows]}]}
                elif path=='/api/encrypt/overrides/sample':result={'files':[]}
                elif path=='/api/encrypt/state':states.append(data);result={'ok':True}
                elif path=='/api/encrypt/token':
                    repo='open-reader' if shared else 'sample-vol-001';self.assertEqual(data,{'slug':'sample','repo':repo,'write':True});result={'repo':repo,'owner':'testowner','token':'fake-scoped-test-token','branch':'main','expires_at':'2099-01-01T00:00:00Z','repository_size_kib':10}
                else:self.fail('Unexpected RPC '+str(m))
                write_message(p.stdin,{'type':'reply','id':m['id'],'ok':True,'result':result})
        finally:
            p.stdin.close();p.wait(timeout=10);p.stdout.close();p.stderr.close();timer.cancel()
        return messages,states,p.returncode
    def test_click_save_protocol_with_real_git_and_resume(self):
        m,states,code=self.run_host();self.assertEqual(code,0,m);self.assertTrue(m[-1]['ok']);self.assertEqual([x['status'] for x in states],['pending','verified'])
        self.assertEqual(git(self.remote,'rev-list','--count','--all').strip(),b'1')
        self.assertEqual(git(self.remote,'show','main:README.md'),b'unchanged')
        for name,raw in self.rows:
            encoded=git(self.remote,'show','main:'+name);self.assertNotEqual(encoded,raw);self.assertEqual(restore_storage(encoded,hashlib.sha256(raw).hexdigest()),raw)
        self.assertEqual(sum('pushing 3 changed files in one Git pack' in x.get('text','') for x in m),1)
        head=git(self.remote,'rev-parse','main');m,_,code=self.run_host();self.assertEqual(code,0,m);self.assertEqual(git(self.remote,'rev-parse','main'),head);self.assertFalse(any('pushing ' in x.get('text','') for x in m))
        state=self.root/'.archiver_state/encrypt_native';cache=state/'repos/testowner/sample-vol-001'
        self.assertFalse(cache.exists());self.assertFalse(any('Git fetch starting' in x.get('text','') for x in m))
        self.assertTrue(any('no image download' in x.get('text','') for x in m))
        with sqlite3.connect(state/'state.sqlite') as db:
            self.assertEqual(db.execute('SELECT count(*) FROM receipts').fetchone()[0],3)
            # Simulate a pre-patch repository with receipts but no head checkpoint.
            db.execute('DELETE FROM verified_snapshots')
        m,_,code=self.run_host();self.assertEqual(code,0,m);self.assertFalse(cache.exists())
        self.assertTrue(any('metadata only' in x.get('text','') for x in m));self.assertFalse(any('fetching repository pack' in x.get('text','') or 'pushing ' in x.get('text','') for x in m))
        self.assertEqual(git(self.remote,'rev-parse','main'),head)

    def test_shared_consent_over_actual_native_message_pipe(self):
        work=self.root/'work';new=[]
        for name,raw in self.rows:
            path='overrides/sample/1/'+Path(name).name;dst=work/path;dst.parent.mkdir(parents=True,exist_ok=True);dst.write_bytes(b'old override');new.append((path,raw))
        git(work,'add','.');git(work,'commit','-m','old overrides')
        for path,raw in new:(work/path).write_bytes(raw)
        git(work,'add','.');git(work,'commit','-m','current overrides');git(work,'push',str(self.remote),'main');self.rows=new
        original=git(self.remote,'rev-parse','main');count=git(self.remote,'rev-list','--count','main')
        m,states,code=self.run_host(shared=True,approve=False);self.assertNotEqual(code,0);self.assertEqual(states[-1]['status'],'pending');self.assertEqual(git(self.remote,'rev-parse','main'),original);self.assertFalse(any(x.get('path')=='/api/encrypt/token' for x in m))
        m,states,code=self.run_host(shared=True);self.assertEqual(code,0,m);self.assertEqual(states[-1]['status'],'verified');self.assertEqual(git(self.remote,'rev-list','--count','main'),count)
        self.assertTrue(any('verified path-scoped shared history' in x.get('text','') for x in m))
        for name,raw in self.rows:
            encoded=git(self.remote,'show','main:'+name);self.assertNotEqual(encoded,raw);self.assertEqual(restore_storage(encoded,hashlib.sha256(raw).hexdigest()),raw)
        self.assertFalse((self.root/'.archiver_state/encrypt_native/repos/testowner/open-reader').exists())

    def test_resume_after_partial_cleanup(self):
        m,_,code=self.run_host();self.assertEqual(code,0,m)
        state=self.root/'.archiver_state/encrypt_native'
        cache=state/'repos/testowner/sample-vol-001'
        # Model a previous rmtree which removed the administrative files but
        # left read-only loose objects behind after a verified push.
        loose=cache/'objects/00/remnant';loose.parent.mkdir(parents=True)
        loose.write_bytes(b'previous completed cache remnant');loose.chmod(0o444)
        (cache/'HEAD').write_text('ref: refs/heads/main\n')
        head=git(self.remote,'rev-parse','main')
        m,states,code=self.run_host();self.assertEqual(code,0,m)
        self.assertFalse(cache.exists());self.assertEqual(git(self.remote,'rev-parse','main'),head)
        self.assertTrue(any('no image download' in x.get('text','') for x in m))
        self.assertFalse(any('Git fetch starting' in x.get('text','') or 'pushing ' in x.get('text','') for x in m))
        self.assertEqual(states[-1]['status'],'verified')

    def test_stop_and_origin_gate(self):
        head=git(self.remote,'rev-parse','main');m,_,code=self.run_host(stop=True);self.assertNotEqual(code,0);self.assertIn('Stopped',m[-1]['error']);self.assertEqual(git(self.remote,'rev-parse','main'),head)
        m,_,code=self.run_host(origin='https://other.invalid');self.assertNotEqual(code,0);self.assertIn('origin',m[-1]['error']);self.assertFalse(any(x['type']=='request' for x in m))

if __name__=='__main__':unittest.main()
