"""Chrome native messaging host; no job files, passwords or arbitrary commands."""
import json, struct, sys, threading, queue, re, uuid, os, hashlib
from . import encrypt_native as native

MAX_IN=64*1024*1024
MAX_OUT=1024*1024

def read_exact(stream,n):
    chunks=[]
    while n:
        chunk=stream.read(n)
        if not chunk:break
        chunks.append(chunk);n-=len(chunk)
    return b''.join(chunks)

def read_message(stream):
    header=read_exact(stream,4)
    if not header:return None
    if len(header)!=4:raise ValueError('Truncated native message')
    n=struct.unpack('=I',header)[0]
    if not 0<n<=MAX_IN:raise ValueError('Invalid native message length')
    data=read_exact(stream,n)
    if len(data)!=n:raise ValueError('Truncated native message body')
    result=json.loads(data)
    if not isinstance(result,dict):raise ValueError('Invalid native message')
    return result

def write_message(stream,message):
    data=json.dumps(message,ensure_ascii=True,separators=(',',':')).encode()
    if len(data)>MAX_OUT:raise ValueError('Native response exceeds browser message limit')
    pending=memoryview(struct.pack('=I',len(data))+data)
    while pending:
        n=stream.write(pending)
        if not n:raise BrokenPipeError('Native message pipe closed')
        pending=pending[n:]
    stream.flush()

class Bridge:
    def __init__(self,source,sink):
        self.source=source;self.sink=sink;self.stopped=threading.Event();self.replies=queue.Queue();self.lock=threading.Lock()
    def send(self,m):
        with self.lock:
            try:write_message(self.sink,m)
            except (BrokenPipeError,OSError):self.stopped.set()
    def read_loop(self):
        try:
            while True:
                m=read_message(self.source)
                if m is None or m.get('type')=='stop':self.stopped.set();self.replies.put(None);return
                if m.get('type')=='reply':self.replies.put(m)
        except Exception:self.stopped.set();self.replies.put(None)
    def check(self):
        if self.stopped.is_set():raise native.Paused('Stopped; verified snapshots and local receipts retained')
    def rpc(self,path=None,data=None,**extra):
        self.check();ident=str(uuid.uuid4());self.send({'type':'request','id':ident,'path':path,'data':data,**extra})
        # The browser may be waiting for a legitimate provider cooldown. Stop
        # or closed port interrupts this wait; no blind replays of writes.
        while True:
            self.check()
            try:r=self.replies.get(timeout=1)
            except queue.Empty:continue
            if r is None:self.check();raise native.Paused('Browser disconnected')
            if r.get('id')!=ident:raise ValueError('Unexpected browser reply')
            if not r.get('ok'):raise RuntimeError(str(r.get('error','Browser request failed'))[:500])
            return r.get('result')
    def log(self,text):
        # Never emit credentials or response bodies in the browser log.
        text=re.sub(r'(?:github_pat_|gh[opusr]_)[A-Za-z0-9_]+','[redacted]',str(text))
        self.send({'type':'log','text':text[:4000]})

class BrowserSite(native.Site):
    def __init__(self,bridge):self.bridge=bridge
    def call(self,path,data=None,github_cost=0):return self.bridge.rpc(path,data)


def validate(job):
    if not isinstance(job,dict) or job.get('version')!=1 or job.get('mode')!='save' or not native.OWNER.fullmatch(str(job.get('owner',''))):raise ValueError('Invalid Encrypt Save job')
    if not re.fullmatch(r'[a-f0-9-]{36}',str(job.get('id',''))):raise ValueError('Invalid job identity')
    origin=job.get('origin','');registry=json.loads((native.ROOT/'.archiver_state/open_reader_registry.json').read_text(encoding='utf-8'))
    if native.site_auth._safe_origin(origin)!=origin or origin!=str(registry.get('worker_url','')).rstrip('/') or origin!='https://open-reader.av-chatbot1.workers.dev':raise ValueError('Open Reader origin does not match local registry')
    rows=job.get('jobs');seen=set()
    if not isinstance(rows,list) or not rows:raise ValueError('No selected comics')
    for row in rows:
        if not isinstance(row,dict) or not native.SLUG.fullmatch(str(row.get('slug',''))) or type(row.get('desired')) is not bool or row['slug'] in seen:raise ValueError('Invalid comic selection')
        seen.add(row['slug'])
    if job.get('authorized') is not True:raise ValueError('History rewrite authorization required')
    return job


def main():
    if os.name=='nt':
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(),os.O_BINARY);msvcrt.setmode(sys.stdout.fileno(),os.O_BINARY)
    bridge=Bridge(os.fdopen(os.dup(sys.stdin.fileno()),'rb',buffering=0),os.fdopen(os.dup(sys.stdout.fileno()),'wb',buffering=0))
    try:
        first=read_message(bridge.source)
        if not first or first.get('type')!='start':raise ValueError('Expected Save request')
        job=validate(first.get('job'))
        threading.Thread(target=bridge.read_loop,daemon=True).start()
        native.note=bridge.log
        native.stop_check=bridge.check
        native.progress_event=lambda **event:bridge.send({'type':'progress',**event})
        native.cooldown_event=lambda until:bridge.send({'type':'cooldown','until':int(until*1000)})
        bridge.log('Local Git companion connected')
        state=native.ROOT/'.archiver_state'/'encrypt_native';state.mkdir(parents=True,exist_ok=True)
        with native.exclusive(state/'job.lock'):
            ledger=native.Ledger(state/'state.sqlite')
            try:
                native.execute(job,ledger,state,site=BrowserSite(bridge),before_comic=lambda slug: prepare(bridge,ledger,job,slug),before_repo=lambda repo:import_capacity(bridge,ledger,job['owner'],repo),plan_fn=browser_plan,before_shared=lambda slug,files: bridge.rpc(operation='shared-consent',slug=slug,count=len(files)).get('authorized') is True)
            finally:
                deadline=ledger.db.execute("SELECT until FROM pauses WHERE provider='github'").fetchone()
                if deadline:bridge.send({'type':'cooldown','until':int(deadline[0]*1000)})
                ledger.db.close()
        bridge.send({'type':'done','ok':True});return 0
    except Exception as e:
        bridge.send({'type':'done','ok':False,'error':re.sub(r'(?:github_pat_|gh[opusr]_)[A-Za-z0-9_]+','[redacted]',str(e))[:600]});return 1


def browser_plan(site,slug,write):
    # Use the UI's exact normalized catalog and fingerprint. Chunk only the
    # metadata passed over native messaging, not Git's binary packfile data.
    rows=[];fingerprint=None
    while True:
        r=site.bridge.rpc(operation='plan',slug=slug,write=write,offset=len(rows))
        if not isinstance(r,dict) or not isinstance(r.get('rows'),list) or not re.fullmatch(r'[a-f0-9]{64}',str(r.get('fingerprint',''))) or (fingerprint is not None and fingerprint!=r['fingerprint']):raise ValueError('Invalid or changing browser catalog')
        fingerprint=r['fingerprint'];part=r['rows']
        if len(part)>1000 or (r.get('more') and not part):raise ValueError('Invalid browser catalog chunk')
        rows.extend(part)
        if not r.get('more'):break
    checked=native.validate_plan(slug,rows)
    if len(checked)!=len(rows) or hashlib.sha256(json.dumps(checked,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()!=fingerprint:raise ValueError('Browser catalog fingerprint mismatch')
    return checked,fingerprint


def prepare(bridge,ledger,job,slug):
    bridge.check()
    if slug.startswith('import-'):bridge.rpc(operation='catalog',slug=slug)
    # Transfer existing verified metadata only, in bounded messages. No image
    # bytes, passwords or tokens stored in the browser handoff.
    cursor=0
    while True:
        r=bridge.rpc(operation='receipts',slug=slug,offset=cursor)
        rows=r.get('rows',[])
        if not rows:break
        ledger.import_browser({'id':job['id']+':'+slug+':'+str(cursor),'owner':job['owner'],'jobs':[{'slug':slug}],'receipts':rows})
        cursor+=len(rows)
        if not r.get('more'):break

def import_capacity(bridge,ledger,owner,repo):
    old=bridge.rpc(operation='capacity',repo=repo)
    if not isinstance(old,dict):return
    reported,reserved=old.get('reported'),old.get('reserved')
    if type(reported) is not int or type(reserved) is not int or not 0<=reported<=reserved:return
    current=ledger.db.execute('SELECT reserved FROM storage_reserve WHERE owner=? AND repo=?',(owner,repo)).fetchone()
    if not current or reserved>current[0]:
        with ledger.db:ledger.db.execute('INSERT OR REPLACE INTO storage_reserve VALUES (?,?,?,?)',(owner,repo,reported,reserved))

if __name__=='__main__':raise SystemExit(main())
