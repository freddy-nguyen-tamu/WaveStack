"""Local Git snapshot maintenance for dedicated private archive volumes.

Run from the project root: python -m reusable.repository_maintenance
No credentials are sent to the browser. Git's explicit force-with-lease protects
against concurrent default-branch updates. Other refs and shared repos are never
rewritten. Provider-side garbage collection is outside this tool's control.
"""
from __future__ import annotations
import argparse, json, os, re, secrets, subprocess, tempfile, threading, hmac, sys, time
from pathlib import Path
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

PORT=18767
PROTOCOL_VERSION="snapshot-audit-resume-v2"
ORIGIN='https://open-reader.av-chatbot1.workers.dev'
OID=re.compile(r'[0-9a-f]{40}\Z')
VOLUME=re.compile(r'[a-z0-9][a-z0-9-]{0,159}-vol-[0-9]{3,16}\Z')

def require(ok,message):
    if not ok: raise RuntimeError(message)


def transient_git(message):
    return bool(re.search(r'\b(?:http|error:|returned error|status)\s*(?:408|500|502|503|504)\b|timed out|timeout|connection reset|failed to connect|could not resolve host|remote end hung up|early eof|unexpected disconnect',str(message).lower()))


_activity = threading.local()
def activity(message):
    callback=getattr(_activity,'callback',None)
    if callback: callback(message)

def git_call(work, env, *args, data=None):
    from .github_cooldown import git_throttled, backoff, wait
    attempt=0
    while True:
        started=time.monotonic(); activity('git '+args[0]+' started'+(f' (retry {attempt})' if attempt else ''))
        p=subprocess.run(['git','-c','user.name=Open Reader maintenance','-c','user.email=maintenance@localhost','-c','core.autocrlf=false',*args],cwd=work,env=env,input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=1800)
        activity(f'git {args[0]} finished in {time.monotonic()-started:.1f}s (exit {p.returncode})')
        if not p.returncode:return p.stdout
        msg=p.stderr.decode('utf-8','replace')[-600:]
        if args[0] in ('ls-remote','fetch') and git_throttled(msg):
            delay=backoff(attempt);activity(f'GitHub Git transport throttled; wait {delay}s');wait(delay,'GitHub Git transport throttled');attempt+=1;continue
        if args[0] in ('ls-remote','fetch') and transient_git(msg) and attempt<8:
            attempt+=1;delay=min(300,2**attempt);activity(f'GitHub Git transport unavailable; retry in {delay}s');wait(delay,'GitHub Git transport unavailable');continue
        raise RuntimeError('Git '+args[0]+' failed: '+msg)


def refs(work,env):
    out=git_call(work,env,'ls-remote','--refs','origin').decode('ascii').splitlines()
    return {ref:sha for sha,ref in (line.split('\t',1) for line in out)}


def compact_snapshot(remote, branch, expected, tree, env, *, filter_blobs=True, rows=None, desired=None):
    """Publish a parentless snapshot, optionally converting selected verified blobs."""
    require(OID.fullmatch(expected or '') and OID.fullmatch(tree or ''),'Invalid expected snapshot')
    ref='refs/heads/'+branch
    require(branch and not branch.startswith('-'),'Invalid default branch')
    with tempfile.TemporaryDirectory(prefix='or-volume-') as work:
        git_call(work,env,'init','--bare','-q')
        git_call(work,env,'remote','add','origin',remote)
        require(refs(work,env)=={ref:expected},'Other refs exist or branch changed; refusing history rewrite')
        options=['--depth=1','--no-tags']
        if filter_blobs and rows is None:
            git_call(work,env,'config','remote.origin.promisor','true')
            git_call(work,env,'config','remote.origin.partialclonefilter','blob:none')
            options.append('--filter=blob:none')
        git_call(work,env,'fetch',*options,'origin',ref)
        actual=git_call(work,env,'rev-parse','FETCH_HEAD').decode().strip()
        require(actual==expected,'Branch changed during fetch')
        actual_tree=git_call(work,env,'rev-parse','FETCH_HEAD^{tree}').decode().strip()
        require(actual_tree==tree,f'Snapshot tree mismatch: expected {tree}; fetched {actual_tree}. No changes made; refresh audit.')
        changed=0
        if rows is not None:
            from .comic_storage_codec import restore_storage, encode_storage
            import hashlib
            require(isinstance(desired,bool) and isinstance(rows,list) and 0<len(rows)<=18000,'Invalid conversion plan')
            index={}
            for item in git_call(work,env,'ls-tree','-r','-z',expected).split(b'\0'):
                if not item:continue
                meta,path=item.split(b'\t',1);mode,kind,oid=meta.decode('ascii').split(' ')
                index[path.decode('utf-8','surrogateescape')]=(mode,kind,oid)
            git_call(work,env,'read-tree',tree)
            seen=set()
            for row in rows:
                path=row.get('path','');sha=row.get('sha','')
                require(isinstance(path,str) and re.fullmatch(r'(?:chapters/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.(?:jpe?g|png|webp|gif|avif|bmp)|pages/[a-f0-9]{64}\.(?:png|jpg)|packs/[a-f0-9]{64}\.bin)',path,re.I) and all(p not in ('.','..') for p in path.split('/')) and path not in seen and re.fullmatch(r'[a-f0-9]{64}',sha or ''),'Invalid conversion file')
                seen.add(path);require(path in index,'Indexed file missing: '+path)
                mode,kind,oid=index[path];require(kind=='blob' and mode=='100644','Unexpected file mode: '+path)
                raw=git_call(work,env,'cat-file','blob',oid)
                plain=restore_storage(raw,sha)
                next_bytes=encode_storage(plain,sha) if desired else plain
                require(len(next_bytes)==len(raw) and hashlib.sha256(restore_storage(next_bytes,sha)).hexdigest()==sha,'Storage verification failed: '+path)
                if raw==next_bytes:continue
                blob=git_call(work,env,'hash-object','-w','--stdin',data=next_bytes).decode().strip()
                git_call(work,env,'update-index','--cacheinfo',mode+','+blob+','+path)
                changed+=1
            if not changed:
                # Shallow fetches hide ancestry from rev-list. The raw commit
                # header still records its parents; do not skip history repair
                # just because the selected bytes already match.
                header=git_call(work,env,'cat-file','-p',expected).split(b'\n\n',1)[0]
                if not any(line.startswith(b'parent ') for line in header.splitlines()):
                    return {'head':expected,'tree':tree,'compacted':False,'processed':len(rows),'changed':0}
            else:
                tree=git_call(work,env,'write-tree').decode().strip()
        # A root snapshot is the equivalent of squashing all old history,
        # whereas ordinary git rebase would still retain old binary objects.
        new=git_call(work,env,'commit-tree',tree,data=b'Compact archive history; preserve current tree\n').decode().strip()
        require(git_call(work,env,'rev-parse',new+'^{tree}').decode().strip()==tree,'New tree mismatch')
        require(refs(work,env)=={ref:expected},'Remote changed; retry audit')
        from .github_cooldown import git_throttled, backoff, wait
        attempt=0
        while True:
            try:
                git_call(work,env,'push','--force-with-lease='+ref+':'+expected,'origin',new+':'+ref)
                break
            except (RuntimeError,subprocess.TimeoutExpired) as e:
                observed=refs(work,env)
                if observed=={ref:new}:break
                require(observed=={ref:expected},'Remote changed; lease-protected rewrite stopped')
                if git_throttled(str(e)):
                    delay=backoff(attempt);activity(f'GitHub Git push throttled; wait {delay}s');wait(delay,'GitHub Git push throttled')
                elif (isinstance(e,subprocess.TimeoutExpired) or transient_git(str(e))) and attempt<8:
                    delay=min(300,2**(attempt+1));activity(f'Git push interrupted; verified original ref; retry in {delay}s');wait(delay,'Git push interrupted; verified original ref')
                else:raise
                attempt+=1
        require(refs(work,env)=={ref:new},'Remote verification failed; check refs before retry')
        return {'head':new,'tree':tree,'compacted':True,'processed':len(rows or []),'changed':changed}


def run_service(origin):
    from .local_comic_uploader import credentials
    gh=credentials(); code=secrets.token_urlsafe(24); lock=threading.Lock()
    events=deque(maxlen=20000);event_lock=threading.Lock();sequence=0;active=None;active_since=0
    def emit(message,*,working=True):
        nonlocal sequence,active,active_since
        # Never send command arguments, credentials, or raw subprocess output.
        message=re.sub(r'(?:github_pat_|gh[opusr]_)[A-Za-z0-9_]+','[redacted]',str(message))[:1000]
        with event_lock:
            sequence+=1;events.append({'id':sequence,'message':message})
            active=message if working else None;active_since=time.monotonic()
        print('MAINTENANCE:',message,flush=True)
    def read_events(after):
        with event_lock:
            if after>sequence:after=0
            return {'cursor':sequence,'events':[e for e in events if e['id']>after], 'active':f'{active} ({int(time.monotonic()-active_since)}s)' if active else None}
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args): pass
        def reply(self,status,body):
            data=json.dumps(body,separators=(',',':')).encode()
            try:
                self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store')
                self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Vary','Origin');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
            except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):
                print('Maintenance client disconnected before response; check verified remote state before retrying.',flush=True)
        def allowed(self):
            return self.headers.get('Origin')==origin and self.headers.get('Host')==f'127.0.0.1:{PORT}'
        def do_OPTIONS(self):
            if not self.allowed(): self.send_error(403);return
            self.send_response(204);self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Access-Control-Allow-Methods','POST, OPTIONS');self.send_header('Access-Control-Allow-Headers','Content-Type, X-OR-Maintenance');self.send_header('Access-Control-Allow-Private-Network','true');self.end_headers()
        def do_POST(self):
            if not self.allowed() or not hmac.compare_digest(self.headers.get('X-OR-Maintenance',''),code): self.send_error(403);return
            try:
                n=int(self.headers.get('Content-Length','0'));require(0<n<=8*1024*1024,'Invalid request length')
                body=json.loads(self.rfile.read(n));require(self.path in ('/health','/events','/pending','/compact','/convert','/redistribute'),'Unknown operation')
                require(str(body.get('owner','')).casefold()==gh.owner.casefold(),'GitHub account mismatch')
                if self.path=='/health':self.reply(200,{'ok':True,'protocol':PROTOCOL_VERSION});return
                if self.path=='/events':self.reply(200,read_events(max(0,int(body.get('after',0)))));return
                repo=body.get('repo','');require(isinstance(repo,str) and VOLUME.fullmatch(repo),'Only dedicated comic volumes can be compacted')
                if self.path=='/pending':
                    journal=Path(__file__).resolve().parents[1]/'.archiver_state'/'repository-rebalance'/f'{repo}.json'
                    self.reply(200,{'exists':journal.is_file()});return
                if self.path=='/convert':require(isinstance(body.get('rows'),list) and isinstance(body.get('desired'),bool),'Invalid conversion request')
                with lock:
                    _activity.callback=lambda m:emit(repo+' · '+m)
                    emit(repo+' · '+self.path[1:]+' started')
                    try:
                        emit(repo+' · checking repository authorization and current branch')
                        info=gh.repo_info(repo);require(info and not info.get('archived') and not info.get('disabled') and info.get('name')==repo,'Repository is unavailable')
                        require(info['default_branch']==body.get('branch'),'Default branch mismatch')
                        # Existing authenticated local Git identity; URL contains no token.
                        if self.path=='/redistribute':
                            from .volume_redistribution import redistribute
                            result=redistribute(gh,origin,repo,info['default_branch'],body.get('head'),body.get('tree'))
                        else: result=compact_snapshot(f'https://github.com/{gh.owner}/{repo}.git',info['default_branch'],body.get('head'),body.get('tree'),gh.env,rows=body.get('rows') if self.path=='/convert' else None,desired=body.get('desired'))
                        emit(repo+' · '+self.path[1:]+' completed',working=False)
                    except Exception as e:
                        emit(repo+' · '+self.path[1:]+' failed: '+str(e)[:500],working=False)
                        raise
                    finally:
                        _activity.callback=None
                self.reply(200,result)
            except Exception as e:self.reply(409,{'error':str(e)[:800]})
    server=ThreadingHTTPServer(('127.0.0.1',PORT),Handler)
    print('Open Reader local history maintenance ready ('+PROTOCOL_VERSION+'). Pairing code:',code,flush=True)
    print('Keep this terminal open. Only the configured Open Reader origin can request compaction.',flush=True)
    server.serve_forever()


if __name__=='__main__':
    root=Path(__file__).resolve().parents[1]; venv=root/'.venv'
    if Path(sys.prefix).resolve()!=venv.resolve():
        py=next((p for p in (venv/'Scripts/python.exe',venv/'bin/python') if p.is_file()),None)
        if py: raise SystemExit(subprocess.call([str(py),'-m','reusable.repository_maintenance',*sys.argv[1:]],cwd=root))
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--origin',default=ORIGIN);args=parser.parse_args()
    u=urlsplit(args.origin);require(u.scheme=='https' and u.hostname and not u.username and not u.password and not u.path and not u.query and not u.fragment,'Expected HTTPS origin')
    run_service(args.origin)
