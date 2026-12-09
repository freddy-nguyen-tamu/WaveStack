"""Local, authorized Open Reader storage migration using native Git packfiles.

No image bytes pass through the Worker or GitHub REST blob endpoints. The
published manifest remains the source of original checksums. Dedicated archive
volumes publish lease-protected parentless snapshots, not growing image history.
"""
from __future__ import annotations
import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import struct
import threading
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

import requests
from .comic_storage_codec import restore_storage, encode_storage
from . import open_reader_verify_auth as site_auth
from .github_cooldown import response_delay, cloudflare_retry_delay, git_throttled, git_size_rejected, backoff

ROOT = Path(__file__).resolve().parents[1]
MIB = 1024**2
SHA = re.compile(r'[a-f0-9]{40}\Z')
SLUG = re.compile(r'[a-z0-9][a-z0-9-]{0,159}\Z')
OWNER = re.compile(r'[A-Za-z0-9-]{1,39}\Z')
# Same existing free-tier archive policy; GitHub's 2 GiB push limit is separate
# from REST requests. A smaller config is respected, not a larger one.
CONFIG = json.loads((ROOT/'config/default.json').read_text(encoding='utf-8'))
PUSH_BYTES = min(int(CONFIG['max_push_mib'])*MIB, 2*1024**3-64*MIB)
OBJECT_BYTES = min(int(CONFIG['github_max_file_bytes']), 100*MIB)
REPO_BYTES = 10_000_000_000
PUSH_RATE = max(1, min(4, int(CONFIG['pushes_per_minute'])))

class Paused(RuntimeError): pass


def note(message): print(message, flush=True)


def stop_check(): pass

def progress_event(**event): pass

def cooldown_event(until): pass

def cancellable_sleep(seconds):
    end=time.monotonic()+max(0,seconds)
    while time.monotonic()<end:
        stop_check();time.sleep(min(0.5,max(0,end-time.monotonic())))


def git_oid(raw):
    return hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest()


def clean_env():
    env = {k:v for k,v in os.environ.items() if not k.startswith(('GIT_', 'GCM_')) and k not in ('GH_TOKEN','GITHUB_TOKEN','SSH_ASKPASS')}
    env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
               GIT_TERMINAL_PROMPT='0', GCM_INTERACTIVE='0')
    return env


def git_executable():
    installed=shutil.which('git')
    if installed: return installed
    for name in ('cmd/git.exe','bin/git.exe'):
        p=ROOT/'.archiver_tools'/'PortableGit'/name
        if p.is_file(): return str(p)
    raise RuntimeError('Git is unavailable; run the existing setup first')


@contextmanager
def exclusive(path):
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('a+b') as f:
        f.seek(0); f.write(b'0'); f.flush(); f.seek(0)
        try:
            if os.name=='nt':
                import msvcrt
                msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(f.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError as e: raise Paused('Another native Encrypt job is running') from e
        try: yield
        finally:
            f.seek(0)
            if os.name=='nt': msvcrt.locking(f.fileno(),msvcrt.LK_UNLCK,1)
            else: fcntl.flock(f.fileno(),fcntl.LOCK_UN)


class Ledger:
    def __init__(self,path):
        self.db=sqlite3.connect(path)
        self.db.executescript('''PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS pauses(provider TEXT PRIMARY KEY, until REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS events(kind TEXT, ts REAL, cost INTEGER, scope TEXT);
        CREATE INDEX IF NOT EXISTS event_lookup ON events(kind,scope,ts);
        CREATE TABLE IF NOT EXISTS receipts(owner TEXT, repo TEXT, path TEXT, original TEXT, input TEXT, output TEXT, target INTEGER, size INTEGER, PRIMARY KEY(owner,repo,path,original,target));
        CREATE TABLE IF NOT EXISTS imported(id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS completed(job TEXT, slug TEXT, PRIMARY KEY(job,slug));
        CREATE TABLE IF NOT EXISTS browser_seen(kind TEXT, ts REAL, cost INTEGER, ordinal INTEGER, PRIMARY KEY(kind,ts,cost,ordinal));
        CREATE TABLE IF NOT EXISTS browser_daily(day INTEGER PRIMARY KEY, count INTEGER);
        CREATE TABLE IF NOT EXISTS strikes(kind TEXT PRIMARY KEY, n INTEGER);
        CREATE TABLE IF NOT EXISTS storage_reserve(owner TEXT, repo TEXT, reported INTEGER, reserved INTEGER, PRIMARY KEY(owner,repo));
        CREATE TABLE IF NOT EXISTS verified_snapshots(owner TEXT, repo TEXT, target INTEGER, catalog TEXT, branch TEXT, head TEXT, PRIMARY KEY(owner,repo,target,catalog));''')
    def pause(self,provider,delay):
        with self.db:
            self.db.execute('INSERT INTO pauses VALUES (?,?) ON CONFLICT(provider) DO UPDATE SET until=max(until,excluded.until)',(provider,time.time()+max(0,delay)))
        if provider=='github':cooldown_event(self.db.execute("SELECT until FROM pauses WHERE provider='github'").fetchone()[0])
    def wait(self,*providers):
        for p in providers:
            row=self.db.execute('SELECT until FROM pauses WHERE provider=?',(p,)).fetchone()
            if row and row[0]>time.time():
                delay=row[0]-time.time(); note(f'COOLDOWN {p}: {delay:.0f}s until {time.strftime("%Y-%m-%d %H:%M:%S",time.localtime(row[0]))}');cancellable_sleep(delay+0.1)
    def import_browser(self,job):
        """Preserve observed provider deadlines and recent browser reservations.
        Browser timestamps are milliseconds. Deduplicate repeated export IDs.
        """
        q=job.get('quota') or {}; ident=job['id']; now=time.time()
        with self.db:
            if self.db.execute('SELECT 1 FROM imported WHERE id=?',(ident,)).fetchone():return
            for key,provider in [('until','github'),('workerUntil','worker'),('d1Until','worker')]:
                t=q.get(key,0)
                if isinstance(t,(int,float)) and t/1000>now:
                    self.db.execute('INSERT INTO pauses VALUES (?,?) ON CONFLICT(provider) DO UPDATE SET until=max(until,excluded.until)',(provider,t/1000))
            # Overlapping exports from the same browser must not double count.
            seen={}
            def add(kind,t,cost):
                k=(kind,t,cost); ordinal=seen.get(k,0); seen[k]=ordinal+1
                cur=self.db.execute('INSERT OR IGNORE INTO browser_seen VALUES (?,?,?,?)',(kind,t,cost,ordinal))
                if cur.rowcount:self.db.execute('INSERT INTO events VALUES (?,?,?,?)',(kind,t,cost,'browser'))
            for key,kind,window in [('requests','api',3600),('writes','write',3600)]:
                for t in q.get(key,[]):
                    if isinstance(t,(int,float)) and now-window<t/1000<=now+5:add(kind,t/1000,1)
            for pair in q.get('points',[]):
                if isinstance(pair,list) and len(pair)==2 and all(isinstance(x,(int,float)) for x in pair) and now-60<pair[0]/1000<=now+5 and 0<pair[1]<=100:
                    add('points',pair[0]/1000,int(pair[1]))
            if q.get('workerDay')==int(now//86400) and isinstance(q.get('workerRequests'),int) and q['workerRequests']>0:
                day=int(now//86400);old=self.db.execute('SELECT count FROM browser_daily WHERE day=?',(day,)).fetchone();previous=old[0] if old else 0
                if q['workerRequests']>previous:
                    self.db.execute('INSERT INTO events VALUES (?,?,?,?)',('worker',day*86400+1,q['workerRequests']-previous,'browser'))
                    self.db.execute('INSERT OR REPLACE INTO browser_daily VALUES (?,?)',(day,q['workerRequests']))
            self.db.execute('DELETE FROM browser_seen WHERE ts<?',(now-86400,))
            self.db.execute('DELETE FROM browser_daily WHERE day<?',(int(now//86400)-1,))
            selected={x['slug'] for x in job['jobs']}
            for r in job.get('receipts',[]):
                if not isinstance(r,dict):continue
                repo,path=r.get('repo'),r.get('path')
                if not isinstance(repo,str) or not isinstance(path,str):continue
                slug=path.split('/')[1] if repo=='open-reader' and len(path.split('/'))>1 else re.sub(r'-vol-\d{3,16}$','',repo)
                if slug not in selected or type(r.get('target')) is not bool or not SHA.fullmatch(str(r.get('sha',''))) or type(r.get('size')) is not int or not 0<r['size']<OBJECT_BYTES:continue
                try:validate_plan(slug,[{'repo':repo,'path':path,'sha':r.get('original')}])
                except (ValueError,TypeError):continue
                self.db.execute('INSERT OR IGNORE INTO receipts VALUES (?,?,?,?,?,?,?,?)',(job['owner'],repo,path,r['original'],r['sha'],r['sha'],int(r['target']),r['size']))
            self.db.execute('INSERT INTO imported VALUES (?)',(ident,))
    def throttle(self,kind,provider='github',delay=0):
        with self.db:
            self.db.execute('INSERT INTO strikes VALUES (?,1) ON CONFLICT(kind) DO UPDATE SET n=n+1',(kind,))
            n=self.db.execute('SELECT n FROM strikes WHERE kind=?',(kind,)).fetchone()[0]
        self.pause(provider,max(delay,backoff(n-1)))
        return n
    def success(self,kind):
        with self.db:self.db.execute('DELETE FROM strikes WHERE kind=?',(kind,))
    def completed(self,job,slug):return bool(self.db.execute('SELECT 1 FROM completed WHERE job=? AND slug=?',(job,slug)).fetchone())
    def finish(self,job,slug):
        with self.db:self.db.execute('INSERT OR IGNORE INTO completed VALUES (?,?)',(job,slug))
    def reserve(self,kind,cost=1,scope='',limits=()):
        # Serialized process under exclusive lock. Retain all attempts, including
        # failures. Wait for a useful reserve, not one expiring request.
        while True:
            now=time.time(); deadline=now
            for window,cap,reserve in limits:
                if kind=='worker':
                    rows=self.db.execute('SELECT ts,cost FROM events WHERE kind=? AND ts>=? ORDER BY ts',(kind,int(now//86400)*86400)).fetchall()
                    if sum(r[1] for r in rows)+cost>cap:deadline=max(deadline,(int(now//86400)+1)*86400+5)
                    continue
                sql='SELECT ts,cost FROM events WHERE kind=? AND ts>?'+(' AND scope=?' if kind=='push' else '')+' ORDER BY ts'
                args=(kind,now-window,scope) if kind=='push' else (kind,now-window)
                rows=self.db.execute(sql,args).fetchall(); used=sum(r[1] for r in rows)
                if used+cost>cap:
                    need=used+max(cost,reserve)-cap
                    for ts,n in rows:
                        need-=n
                        if need<=0:deadline=max(deadline,ts+window+1);break
            if deadline>now:
                note(f'LOCAL PACING {kind}: waiting {deadline-now:.0f}s for capacity');cancellable_sleep(deadline-now);continue
            with self.db:
                self.db.execute('DELETE FROM events WHERE ts<?',(now-86400,))
                self.db.execute('INSERT INTO events VALUES (?,?,?,?)',(kind,now,cost,scope))
            return
    def api(self,write=False,cost=1):
        self.wait('github','worker')
        self.reserve('api',cost,limits=((3600,4500,128),))
        self.reserve('points',cost*(5 if write else 1),limits=((60,600,80),))
        if write:
            last=self.db.execute("SELECT max(ts) FROM events WHERE kind='write'").fetchone()[0]
            if last is not None and last+1.1>time.time():time.sleep(max(0,last+1.1-time.time()))
            self.reserve('write',cost,limits=((60,60,12),(3600,450,32)))
    def worker(self):
        self.wait('worker'); self.reserve('worker',limits=((86400,90000,100),))
    def push(self,repo):
        self.wait('github')
        # Account for recent normal run.py pushes recorded by the archiver's
        # existing per-site databases. Read-only; no site state mutations.
        now=time.time()
        dbs=[ROOT/'.archiver_state/state.sqlite',*(ROOT/'.archiver_state/sites').glob('*/state.sqlite')]
        with self.db:
            for path in dbs:
                if not path.is_file():continue
                try:
                    conn=sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True,timeout=1)
                    try: rows=conn.execute('SELECT ts FROM push_events WHERE repository=? AND ts>?',(repo,now-60)).fetchall()
                    finally:conn.close()
                except sqlite3.Error:continue
                for (ts,) in rows:
                    if not self.db.execute("SELECT 1 FROM events WHERE kind='push' AND scope=? AND ts=?",(repo,ts)).fetchone():self.db.execute('INSERT INTO events VALUES (?,?,1,?)',('push',ts,repo))
        self.reserve('push',scope=repo,limits=((60,PUSH_RATE,PUSH_RATE),))
    def lookup(self,owner,repo,row,target):
        return self.db.execute('SELECT input,output,size FROM receipts WHERE owner=? AND repo=? AND path=? AND original=? AND target=?',(owner,repo,row['path'],row['sha'],int(target))).fetchone()
    def remember(self,owner,repo,row,target,source,output,size):
        with self.db:self.db.execute('INSERT OR REPLACE INTO receipts VALUES (?,?,?,?,?,?,?,?)',(owner,repo,row['path'],row['sha'],source,output,int(target),size))

    def snapshot(self,owner,repo,target,catalog):
        return self.db.execute('SELECT branch,head FROM verified_snapshots WHERE owner=? AND repo=? AND target=? AND catalog=?',(owner,repo,int(target),catalog)).fetchone()
    def remember_snapshot(self,owner,repo,target,catalog,branch,head):
        if not SHA.fullmatch(head) or not branch.startswith('refs/heads/'):
            raise ValueError('Invalid verified snapshot identity')
        with self.db:
            self.db.execute('INSERT OR REPLACE INTO verified_snapshots VALUES (?,?,?,?,?,?)',(owner,repo,int(target),catalog,branch,head))


def volume_fingerprint(rows):
    return hashlib.sha256(json.dumps(sorted((r['path'],r['sha']) for r in rows),ensure_ascii=False,separators=(',',':')).encode()).hexdigest()


def check_cache_path(state,owner,repo):
    if not OWNER.fullmatch(owner) or not (repo=='open-reader' or re.fullmatch(r'[a-z0-9][a-z0-9-]{0,159}-vol-[0-9]{3,16}',repo)):
        raise ValueError('Refusing cleanup outside an Encrypt cache')
    cache=state/'repos'/owner.lower()/repo
    # Never traverse a redirected cache or remove an unrelated working tree.
    for path in (state,state/'repos',cache.parent,cache):
        if path.is_symlink() or (path.exists() and getattr(path.lstat(),'st_file_attributes',0)&0x400):
            raise RuntimeError('Encrypt cache contains a redirected directory: '+str(path))
    return cache


def remove_cache_tree(cache):
    """Remove a disposable Git store, including read-only loose objects."""
    def retry_readonly(function, name, exc_info):
        error=exc_info[1]
        if isinstance(error,FileNotFoundError):return
        if not isinstance(error,PermissionError) or function not in (os.unlink,os.remove,os.rmdir):
            raise error
        path=Path(name)
        try:relative=path.relative_to(cache)
        except ValueError:raise error
        # Never chmod through a symlink or redirected directory.
        for part in (cache,*(cache.joinpath(*relative.parts[:i]) for i in range(1,len(relative.parts)+1))):
            info=part.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info,'st_file_attributes',0)&0x400:
                raise error
        if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
            raise error
        if info.st_mode&stat.S_IWRITE and not getattr(info,'st_file_attributes',0)&1:
            raise error  # ACL denial or sharing violation, not read-only
        os.chmod(path,info.st_mode|stat.S_IWRITE)
        function(name)
    shutil.rmtree(cache,onerror=retry_readonly)


def release_cache(state,owner,repo):
    cache=check_cache_path(state,owner,repo)
    if not cache.exists():return
    if not (cache/'HEAD').is_file() or not (cache/'objects').is_dir() or (cache/'.git').exists():
        raise RuntimeError('Refusing to remove a non-bare Encrypt cache: '+str(cache))
    # All Git commands and readers have finished; the snapshot checkpoint is
    # already committed. Clear read-only attributes and retry sharing errors.
    for attempt in range(12):
        try:
            remove_cache_tree(cache)
            break
        except OSError as error:
            if not cache.exists():break
            if attempt==11:
                raise Paused(f'{repo}: remote snapshot already verified; local cache cleanup blocked by filesystem: {error}. Close programs using this cache and click Save to resume without another image upload.') from error
            if attempt==0:note(f'{repo}: retrying local cache cleanup after filesystem denial; verified checkpoint retained')
            time.sleep(min(2,.25*(attempt+1)))
    if cache.exists():raise RuntimeError('Completed repository cache could not be released: '+str(cache))
    note(f'{repo}: released completed local Git cache; verified receipts retained')



class Site:
    def __init__(self,origin,ledger):
        if site_auth._safe_origin(origin)!=origin:raise ValueError('Untrusted Open Reader session origin')
        self.origin=origin;self.ledger=ledger;self.session=requests.Session()
        self.cookie=site_auth._load(origin)
    def _login_post(self,url,**kwargs):
        if url!=self.origin+'/api/admin/login':raise RuntimeError('Unexpected login destination')
        self.ledger.worker()
        response=self.session.post(url,**kwargs)
        delay=response_delay(response)
        cf=cloudflare_retry_delay(response.text)
        if delay is not None or cf is not None:
            self.ledger.throttle('site-login','worker',max(x for x in (delay,cf) if x is not None))
            raise Paused('Site login throttled; saved provider cooldown. Rerun after cooldown.')
        return response
    def _login(self):
        self.cookie=site_auth._exchange_password(self.origin,post=self._login_post)
        self.ledger.success('site-login')
    def _sign_in_required(self,r):
        # A GitHub authorization 401 is NOT a site-session rejection.
        if r.status_code==401:
            try:return r.json().get('error')=='Sign-in required'
            except (ValueError,AttributeError):return False
        return site_auth._requires_login(r,self.origin)
    def call(self,path,data=None,github_cost=0):
        if not path.startswith('/api/encrypt/') or path.startswith('//'):raise ValueError('Unexpected Encrypt API path')
        method='POST' if data is not None else 'GET'
        renewed=False
        for attempt in range(6):
            while True:
                if github_cost:self.ledger.api(write=method=='POST',cost=github_cost)
                self.ledger.worker()
                note(f'{method} {path}')
                headers={'Origin':self.origin,'Cache-Control':'no-cache'}
                if self.cookie:headers['Cookie']=site_auth._cookie_header(self.cookie)
                r=self.session.request(method,self.origin+path,json=data,headers=headers,timeout=(15,120),allow_redirects=False)
                if not self._sign_in_required(r):break
                # The Worker gate rejects before executing the endpoint. Only
                # that explicit response permits replay after a fresh login.
                if renewed:raise RuntimeError('Open Reader rejected the new site session; check site configuration')
                self._login();renewed=True
            if r.status_code==200:
                cookie=r.cookies.get('reader_site')
                if cookie and cookie!=self.cookie:
                    site_auth._save(self.origin,cookie);self.cookie=cookie
                self.ledger.success('site-github' if github_cost else 'site-worker')
                return r.json()
            delay=response_delay(r,attempt)
            cf=cloudflare_retry_delay(r.text,attempt)
            if delay is not None or cf is not None:
                delay=max(x for x in (delay,cf) if x is not None)
                provider='github' if github_cost else 'worker'
                n=self.ledger.throttle('site-'+provider,provider,delay)
                if cf is not None:self.ledger.pause('worker',cf)
                if n>=6 or attempt==5:raise Paused('Repeated provider throttle; saved cooldown and progress')
                continue
            raise RuntimeError(f'{path}: HTTP {r.status_code}; check provider response and repository authorization')
        raise Paused('Provider retry limit')
    def token(self,slug,repo,owner,write):
        # Existing Worker validates catalog membership, private repo, exact
        # installation scope and branch. No account or credential rotation.
        t=self.call('/api/encrypt/token',{'slug':slug,'repo':repo,'write':write},github_cost=4)
        if t.get('owner')!=owner or t.get('repo')!=repo or not isinstance(t.get('token'),str) or not t['token'] or not isinstance(t.get('branch'),str):raise RuntimeError('Repository-scoped authorization mismatch')
        from datetime import datetime
        if datetime.fromisoformat(t['expires_at'].replace('Z','+00:00')).timestamp()<=time.time()+120:raise RuntimeError('Repository authorization expired')
        return t


def validate_plan(slug,files):
    if not SLUG.fullmatch(slug) or not isinstance(files,list):raise ValueError('Invalid archive plan')
    rows={}
    for row in files:
        repo,path,sha=(row.get(k) for k in ('repo','path','sha'))
        if not all(isinstance(x,str) for x in (repo,path,sha)) or not re.fullmatch('[a-f0-9]{64}',sha):raise ValueError('Invalid archive record')
        dedicated=bool(re.fullmatch(re.escape(slug)+r'-vol-\d{3,16}',repo))
        shared=repo=='open-reader' and any(path.startswith(p+slug+'/') for p in ('partial/','overrides/','manual-imports/'))
        if not (dedicated or shared) or any(not re.fullmatch(r'[A-Za-z0-9_.-]+',s) or s in ('.','..') for s in path.split('/')):raise ValueError('Unsafe archive path')
        if dedicated and not re.fullmatch(r'(?:chapters/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.(?:jpe?g|png|webp|gif|avif|bmp)|pages/[a-f0-9]{64}\.(?:png|jpg)|packs/[a-f0-9]{64}\.bin)',path,re.I):raise ValueError('Unsupported archive object')
        if shared and not re.search(r'\.(?:jpe?g|png|webp|gif|avif|bmp)$',path,re.I):raise ValueError('Unsupported shared object')
        k=(repo,path)
        if k in rows and rows[k]['sha']!=sha:raise ValueError('Conflicting original checksums')
        rows[k]={'repo':repo,'path':path,'sha':sha}
    if not rows:raise ValueError('Empty archive plan')
    return list(rows.values())


def plan(site,slug,write):
    # Reuse the exact JS catalog normalization and fingerprint rather than
    # approximating JavaScript localeCompare in Python.
    imported=bool(re.fullmatch(r'import-[a-f0-9]{32}',slug))
    if imported:
        payload={'slug':slug,'files':site.call('/api/encrypt/manual-plan/'+slug)['files']}
    else:
        manifest=site.call('/api/encrypt/manifest/'+slug)
        if write and any(not im.get('placeholder') and (not im.get('github') or not str(im.get('url','')).startswith('/api/github-image/')) for ch in manifest['chapters'] for im in ch['images']):raise ValueError('Comic must use GitHub streaming before conversion')
        payload={'slug':slug,'manifest':manifest,'overrides':site.call('/api/encrypt/overrides/'+slug,github_cost=3)['files']}
    node=shutil.which('node')
    if not node:raise RuntimeError('Node.js is unavailable; run setup first')
    script="import fs from 'node:fs';import {createHash} from 'node:crypto';import {nativePlan,safePlan} from './reusable/encrypt/git.mjs';const p=JSON.parse(fs.readFileSync(0,'utf8'));const files=p.files?safePlan(p.slug,p.files):nativePlan(p.slug,p.manifest,p.overrides);process.stdout.write(JSON.stringify({files,fingerprint:createHash('sha256').update(JSON.stringify(files)).digest('hex')}));"
    p=subprocess.run([node,'--input-type=module','-e',script],input=json.dumps(payload).encode(),cwd=ROOT,capture_output=True,timeout=120)
    if p.returncode:raise RuntimeError('Invalid published catalog: '+p.stderr.decode(errors='replace')[-400:])
    out=json.loads(p.stdout);return validate_plan(slug,out['files']),out['fingerprint']


class NativeRepo:
    def __init__(self,cache,owner,repo,ledger,remote,auth=None,git=None,push_bytes=PUSH_BYTES,reported_bytes=None):
        self.cache=cache; self.owner=owner;self.repo=repo;self.ledger=ledger;self.remote=remote;self.auth=auth;self.git=git or git_executable();self.push_bytes=min(push_bytes,PUSH_BYTES);self.reported_bytes=reported_bytes
        self.shared_paths=None
        self.env=clean_env();self.env.update(GIT_AUTHOR_NAME=owner,GIT_AUTHOR_EMAIL=owner+'@users.noreply.github.com',GIT_COMMITTER_NAME=owner,GIT_COMMITTER_EMAIL=owner+'@users.noreply.github.com')
        self.cache.mkdir(parents=True,exist_ok=True)
        # Repair the administrative files if an earlier cleanup was interrupted.
        if not (cache/'HEAD').is_file() or not (cache/'config').is_file() or not (cache/'objects').is_dir():
            self.run('init','--bare','--initial-branch=main')
    def remote_env(self):
        env=self.env.copy()
        if self.auth:
            token=self.auth(); header=base64.b64encode(('x-access-token:'+token).encode()).decode()
            env.update(GIT_CONFIG_COUNT='3',GIT_CONFIG_KEY_0='http.https://github.com/.extraHeader',GIT_CONFIG_VALUE_0='Authorization: Basic '+header,GIT_CONFIG_KEY_1='credential.helper',GIT_CONFIG_VALUE_1='',GIT_CONFIG_KEY_2='http.followRedirects',GIT_CONFIG_VALUE_2='false')
        return env
    def visible_git(self,args,data,remote,timeout):
        # Native messaging owns stdin. Git must not inherit that pipe.
        command=list(args)
        if remote and command[0] in ('fetch','push'):
            command.insert(1,'--progress')
        env=self.remote_env() if remote else self.env
        label=f'{self.repo}: Git {args[0]}'
        note(label+' starting')
        with tempfile.TemporaryDirectory(prefix='git-progress-') as directory, tempfile.TemporaryFile() as input_file, tempfile.TemporaryFile() as output:
            path=Path(directory)/'stderr'
            if data is not None:input_file.write(data);input_file.seek(0)
            with path.open('wb') as errors,path.open('rb') as reader:
                proc=subprocess.Popen([self.git,*command],cwd=self.cache,env=env,stdin=input_file if data is not None else subprocess.DEVNULL,stdout=output,stderr=errors)
                start=time.monotonic();last_report=start;last_change=start;tail=b'';latest=''
                try:
                    while proc.poll() is None:
                        now=time.monotonic();chunk=reader.read()
                        if chunk:
                            tail=(tail+chunk)[-16384:];last_change=now
                            # Only display numeric transfer progress, never raw URLs.
                            matches=re.findall(rb'(?:Receiving objects|Resolving deltas|Counting objects|Compressing objects|Writing objects):[ 0-9%(),./A-Za-z|+-]{1,120}',tail)
                            if matches:latest=matches[-1].decode(errors='replace')
                        if now-last_report>=5:
                            note(f'{label} · {latest or "awaiting Git output"} · {int(now-start)}s elapsed');last_report=now
                        # A push may already have been accepted: allow it to
                        # finish, then reconcile rather than replay it.
                        if args[0]!='push':stop_check()
                        if now-start>=timeout or (remote and args[0]!='push' and now-last_change>=180):
                            raise subprocess.TimeoutExpired(args[0],timeout)
                        time.sleep(.15)
                except BaseException:
                    if proc.poll() is None:
                        proc.kill();proc.wait()
                    raise
                output.seek(0);reader.seek(0)
                result=subprocess.CompletedProcess([self.git,*args],proc.returncode,output.read(),reader.read())
                note(f'{label} finished · exit {result.returncode} · {int(time.monotonic()-start)}s')
                return result
    def run(self,*args,data=None,remote=False,check=True,timeout=1800):
        for attempt in range(6):
            if remote:self.ledger.wait('github')
            if remote or args[0]=='init':
                p=self.visible_git(args,data,remote,min(timeout,45) if args[0]=='init' else timeout)
            else:
                p=subprocess.run([self.git,*args],cwd=self.cache,env=self.env,input=data,stdin=subprocess.DEVNULL if data is None else None,capture_output=True,timeout=timeout)
            if not p.returncode:
                if remote and args[0]!='push':self.ledger.success('git-read')
                return p
            if not check:return p
            err=p.stderr.decode(errors='replace')[-1400:]
            if remote and git_throttled(err):
                retry=re.search(r'retry-after[\s:=]+(\d+)',err,re.I)
                n=self.ledger.throttle('git-read',delay=int(retry[1]) if retry else 0)
                if n>=6 or attempt==5:raise Paused('Repeated Git transport rate limit; saved cooldown; resume safely')
                continue
            raise RuntimeError(f'Git {args[0]} failed: {err}')
        raise Paused('Git transport retry budget exhausted')
    def output(self,*args,**kwargs):return self.run(*args,**kwargs).stdout
    def refs(self):
        raw=self.output('ls-remote','--refs',self.remote,remote=True)
        refs={}
        for line in raw.decode().splitlines():
            oid,ref=line.split('\t',1)
            if not SHA.fullmatch(oid) or ref in refs:raise RuntimeError('Invalid remote refs')
            refs[ref]=oid
        return refs
    def fetch(self,branch):
        if self.run('check-ref-format','refs/heads/'+branch,check=False).returncode:raise ValueError('Invalid branch')
        self.branch='refs/heads/'+branch
        # Fetch all visible heads/tags in one native transfer, incremental on
        # the next run. No per-tree REST requests and no checkout.
        note(f'{self.repo}: fetching repository pack (incremental cache)')
        self.run('fetch','--no-tags','--prune',self.remote,'+refs/heads/*:refs/remotes/archive/*','+refs/tags/*:refs/tags/*',remote=True)
        raw=self.output('for-each-ref','--format=%(objectname) %(refname)','refs/remotes/archive','refs/tags').decode().splitlines()
        self.current_refs={}
        for line in raw:
            oid,ref=line.split(' ',1);ref=ref.replace('refs/remotes/archive/','refs/heads/',1) if ref.startswith('refs/remotes/archive/') else ref
            self.current_refs[ref]=oid
        if self.branch not in self.current_refs:raise RuntimeError('Default branch missing')
        self.head=self.current_refs[self.branch]
    def receipt_only_snapshot(self,rows,target,branch):
        """Upgrade old per-file receipts without pulling image blobs again.

        Only used on an empty cache. Fetch the immutable commit and trees, then
        match every catalog object to the saved output SHA. No write to remote.
        """
        expected={}
        for row in rows:
            r=self.ledger.lookup(self.owner,self.repo,row,target)
            if not r or not SHA.fullmatch(r[1]) or not 0<r[2]<OBJECT_BYTES:return False
            expected[row['path']]=r[1]
        original=self.cache
        with tempfile.TemporaryDirectory(prefix='tree-probe-',dir=original) as directory:
            self.cache=Path(directory)
            try:
                self.run('init','--bare','--initial-branch=main')
                return self._receipt_tree_matches(expected,branch)
            finally:self.cache=original
    def _receipt_tree_matches(self,expected,branch):
        if self.run('check-ref-format','refs/heads/'+branch,check=False).returncode:raise ValueError('Invalid branch')
        ref='refs/heads/'+branch;refs=self.refs()
        if set(refs)!={ref}:return False
        head=refs[ref]
        note(f'{self.repo}: checking previous receipts against remote tree (metadata only)')
        # Shared history needs all commits/trees to prove the scoped scrub,
        # but never needs image blobs when receipts match.
        depth=() if self.shared_paths is not None else ('--depth=1',)
        # Named remote is required for Git's promisor registration, notably
        # when the transport is a local path (tests) rather than a URL.
        self.output('config','remote.archive-probe.url',self.remote)
        p=self.run('fetch',*depth,'--filter=blob:none','--no-tags','archive-probe',ref,remote=True,check=False)
        if p.returncode or b'filtering not recognized' in p.stderr.lower():return False
        if self.output('rev-parse','FETCH_HEAD').decode().strip()!=head:return False
        header=self.output('cat-file','commit',head).split(b'\n\n',1)[0]
        if self.shared_paths is None and any(line.startswith(b'parent ') for line in header.splitlines()):return False
        raw=self.output('ls-tree','-r','-z',head);seen={}
        for entry in raw.split(b'\0'):
            if not entry:continue
            meta,path=entry.split(b'\t',1);mode,kind,oid=meta.decode().split();path=path.decode('utf-8')
            if path in seen:return False
            if kind!='blob' or mode not in ('100644','100755'):
                if self.shared_paths is None or path in expected:return False
                continue
            seen[path]=oid
        if any(seen.get(path)!=oid for path,oid in expected.items()):return False
        if self.shared_paths is not None and self.shared_history_contains(head,self.shared_paths):return False
        if self.refs()!=refs:return False
        self.branch=ref;self.head=head;self.current_refs=refs
        return True

    def tree(self,head=None):
        raw=self.output('ls-tree','-r','-l','-z',head or self.head);out={}
        for x in raw.split(b'\0'):
            if not x:continue
            meta,path=x.split(b'\t',1);mode,typ,oid,size=meta.decode().split();path=path.decode('utf-8')
            if path in out:raise RuntimeError('Duplicate tree path')
            out[path]=(mode,typ,oid,int(size) if size!='-' else 0)
        return out
    def check_rows(self,tree,rows):
        for row in rows:
            e=tree.get(row['path'])
            if not e or e[1]!='blob' or e[0] not in ('100644','100755') or e[3]<1:raise RuntimeError('Missing or non-regular catalog object: '+row['path']+'; check the import catalog if applicable')
            if e[3]>=OBJECT_BYTES:raise RuntimeError('Catalog object exceeds Git file guard: '+row['path'])
    def capacity(self,tree,rows,write):
        live=sum(x[3] for x in tree.values() if x[1]=='blob');unique={};width={};issues=[]
        for path,(mode,typ,oid,size) in tree.items():
            if typ!='blob' or mode not in ('100644','100755'):issues.append('Non-regular repository entry: '+path)
            if size>=OBJECT_BYTES:issues.append('Git object exceeds file guard: '+path)
            parts=path.split('/')
            if len(parts)-1>50:issues.append('Directory depth exceeds recommendation: '+path)
            for i in range(len(parts)):width.setdefault('/'.join(parts[:i]),set()).add(parts[i])
        if self.repo!='open-reader' and (live>700*MIB or len(tree)>=18000):issues.append('Repository exceeds existing volume target; redistribute before changing storage')
        if any(len(x)>3000 for x in width.values()):issues.append('Directory width exceeds recommendation')
        try:self.check_rows(tree,rows)
        except RuntimeError as e:issues.append(str(e))
        # All reachable objects, one local walk + one batched metadata process.
        revs='\n'.join(sorted(set(self.current_refs.values())))+'\n'
        ids=self.output('rev-list','--objects','--no-object-names','--stdin',data=revs.encode())
        meta=self.output('cat-file','--batch-check=%(objectname) %(objecttype) %(objectsize)',data=ids)
        commits=0;known_objects={}
        for line in meta.decode().splitlines():
            parts=line.split()
            if len(parts)!=3 or not SHA.fullmatch(parts[0]) or not parts[2].isdigit():raise RuntimeError('Incomplete reachable Git object inventory')
            known_objects[parts[0]]=int(parts[2])
            if parts[1]=='blob':unique[parts[0]]=int(parts[2])
            elif parts[1]=='commit':commits+=1
        if any(size>=OBJECT_BYTES for size in unique.values()):issues.append('Historical object exceeds file guard')
        reachable=sum(unique.values())
        if reachable>=REPO_BYTES:issues.append('Repository history exceeds measured 10 GB capacity guard')
        self.reachable=unique;self.reachable_bytes=reachable
        # Include all observed Git object types, not just live image sizes.
        # Never credit old objects as freed during this job: server GC is not
        # observable through a successful reference update.
        self.known_objects=set(known_objects)
        self.capacity_bytes=max(sum(n+128+n//1000 for n in known_objects.values()),self.reported_bytes or 0)
        old=self.ledger.db.execute("SELECT reported,reserved FROM storage_reserve WHERE owner=? AND repo=?",(self.owner,self.repo)).fetchone()
        if old:
            observed_drop=max(0,old[0]-self.reported_bytes) if old[0] is not None and self.reported_bytes is not None else 0
            self.capacity_bytes=max(self.capacity_bytes,old[1]-observed_drop)
        if self.capacity_bytes>=REPO_BYTES:issues.append('Repository exceeds conservative 10 GB storage estimate')
        note(f'{self.repo}: {len(tree)} files; {live/MIB:.1f} MiB live; {reachable/MIB:.1f} MiB reachable; {len(rows)} catalog files')
        if write and issues:raise RuntimeError('; '.join(issues))
        current_blobs={x[2] for x in tree.values() if x[1]=='blob'}
        return {'repo':self.repo,'head':self.head,'files':len(tree),'liveBytes':live,'reachableBlobBytes':reachable,'reportedBytes':self.reported_bytes,'historicalOnlyBytes':sum(size for oid,size in unique.items() if oid not in current_blobs),'commits':commits,'indexed':len(rows),'issues':issues}
    @contextmanager
    def reader(self):
        proc=subprocess.Popen([self.git,'cat-file','--batch'],cwd=self.cache,env=self.env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        def read(oid):
            proc.stdin.write((oid+'\n').encode());proc.stdin.flush();parts=proc.stdout.readline().decode().split()
            if len(parts)!=3 or parts[0]!=oid or parts[1]!='blob' or not parts[2].isdigit():raise RuntimeError('Git blob unavailable')
            size=int(parts[2]);raw=proc.stdout.read(size)
            if len(raw)!=size or proc.stdout.read(1)!=b'\n' or git_oid(raw)!=oid:raise RuntimeError('Local Git object integrity mismatch')
            return raw
        try:yield read
        finally:
            proc.stdin.close();proc.stdout.close();proc.wait(timeout=15)
    def write_objects(self,prepared):
        # Hash and write the entire prepared batch with one local Git command.
        paths=[x[3].as_posix() for x in prepared]
        if any('\n' in p or '\r' in p for p in paths):raise ValueError('Invalid staging filename')
        actual=self.output('hash-object','-w','--no-filters','--stdin-paths',data=('\n'.join(paths)+'\n').encode('utf-8')).decode().splitlines()
        if actual!=[x[2] for x in prepared]:raise RuntimeError('Local Git batch hash mismatch')
    def require_snapshot_scope(self):
        # Never discard unrelated source-code history or delete other refs.
        if not (self.repo=='open-reader' and self.shared_paths) and not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,159}-vol-[0-9]{3,16}',self.repo):
            raise RuntimeError('Shared/non-volume repository: refusing automatic history rewrite; use a dedicated archive volume')
        if self.current_refs!={self.branch:self.head} or self.refs()!=self.current_refs:
            raise RuntimeError('Remote refs changed or extra refs exist; refusing history rewrite')
    def has_history(self):
        if self.shared_paths is not None:
            return self.shared_history_contains(self.head,self.shared_paths)
        header=self.output('cat-file','commit',self.head).split(b'\n\n',1)[0]
        return any(line.startswith(b'parent ') for line in header.splitlines())
    def authorize_shared(self,slug,rows):
        # Only an explicit, catalog-scoped browser approval may enable this.
        if self.repo!='open-reader' or not rows or validate_plan(slug,rows)!=rows or any(r['repo']!=self.repo for r in rows):
            raise RuntimeError('Invalid shared archive scope')
        self.shared_paths=frozenset(r['path'] for r in rows)

    def tree_entries(self,tree):
        """Read one tree level, preserving byte paths and explicit empty trees."""
        entries={}
        for line in self.output('ls-tree','-z',tree).split(b'\0'):
            if not line:continue
            meta,path=line.split(b'\t',1)
            if path in entries:raise RuntimeError('Duplicate historical tree path')
            entries[path]=meta
        return entries

    @staticmethod
    def shared_trie(paths):
        trie={}
        for path in paths:
            node=trie
            parts=path.encode('utf-8').split(b'/')
            for part in parts[:-1]:
                node=node.setdefault(part,{})
                if not isinstance(node,dict):raise RuntimeError('Conflicting shared path scope')
            if parts[-1] in node:raise RuntimeError('Conflicting shared path scope')
            node[parts[-1]]=None
        return trie

    def shared_history_contains(self,head,paths):
        trie=self.shared_trie(paths)
        memo={}
        def contains(tree,node,prefix):
            key=(tree,prefix)
            if key in memo:return memo[key]
            found=False
            for name,meta in self.tree_entries(tree).items():
                if name not in node:continue
                _,kind,oid=meta.split(b' ')
                child=node[name]
                if child is None:
                    # A historical directory at this path is not the selected file.
                    if kind!=b'tree':found=True;break
                elif kind==b'tree' and contains(oid.decode(),child,prefix+name+b'/'):
                    found=True;break
            memo[key]=found
            return found
        for line in self.output('log','--format=%H %T','--no-show-signature',head).splitlines():
            stop_check()
            oid,tree=line.decode().split()
            if not SHA.fullmatch(oid) or not SHA.fullmatch(tree):raise RuntimeError('Invalid shared history inventory')
            if oid!=head and contains(tree,trie,b''):return True
        return False

    def rewrite_shared(self,items):
        """Rebuild ONLY selected paths; retain all unrelated trees and parent edges.

        Historical copies at exact paths are removed, never substituted with
        new content. The head retains the current paths and modes. Rewritten
        commits retain original metadata/message and parent order. Signatures
        covering changed commits cannot remain valid. Remove only those
        signature headers, and merge tags whose signed target parent changed.
        Unchanged commits and unaffected merge tags remain byte-identical.
        """
        old=self.head
        paths={path for path,_,_ in items} if items else set(self.shared_paths)
        if not paths or not paths.issubset(self.shared_paths):raise RuntimeError('Unapproved shared image path')
        trie=self.shared_trie(paths)
        replacements={path.encode('utf-8'):f'{mode} blob {oid}'.encode() for path,mode,oid in items}
        # Tree-level rewriting avoids checking out files and retains unrelated
        # directory/tree objects byte-for-byte, including explicit empty trees.
        memo={}
        applied=set()
        def edit(tree,node,prefix,live=False):
            key=(tree,prefix,live)
            if key in memo:return memo[key]
            previous=self.tree_entries(tree)
            expected=previous.copy()
            for name,child in node.items():
                if name not in previous:continue
                meta=previous[name];mode,kind,oid=meta.split(b' ')
                path=prefix+name
                if child is None:
                    if live:
                        if path in replacements:
                            if kind!=b'blob' or mode not in (b'100644',b'100755'):raise RuntimeError('Non-regular shared head path')
                            expected[name]=replacements[path];applied.add(path)
                    elif kind!=b'tree':expected.pop(name)
                elif kind==b'tree':
                    rewritten=edit(oid.decode(),child,path+b'/',live)
                    if rewritten!=oid.decode():
                        # An affected directory that becomes empty is removed;
                        # pre-existing unrelated empty trees remain untouched.
                        if rewritten is None:expected.pop(name)
                        else:expected[name]=mode+b' tree '+rewritten.encode()
            if previous==expected:result=tree
            elif not expected and prefix and not live:result=None
            else:
                data=b''.join(meta+b'\t'+name+b'\0' for name,meta in expected.items())
                result=self.output('mktree','-z',data=data).decode().strip()
                if not SHA.fullmatch(result) or self.tree_entries(result)!=expected:raise RuntimeError('Shared tree integrity mismatch')
            memo[key]=result
            return result
        ids=self.output('rev-list','--topo-order','--reverse',old).decode().splitlines()
        if not ids or ids[-1]!=old or len(ids)!=len(set(ids)):raise RuntimeError('Incomplete shared commit inventory')
        mapping={}
        unsigned_commits=removed_signatures=removed_merge_tags=0
        for i,oid in enumerate(ids):
            stop_check()
            if not SHA.fullmatch(oid):raise RuntimeError('Invalid historical commit')
            raw=self.output('cat-file','commit',oid)
            header,sep,body=raw.partition(b'\n\n')
            if not sep:raise RuntimeError('Invalid historical commit header')
            lines=header.split(b'\n')
            if not lines or not lines[0].startswith(b'tree '):raise RuntimeError('Invalid historical tree')
            parents=[line[7:].decode() for line in lines if line.startswith(b'parent ')]
            if any(parent not in mapping for parent in parents):raise RuntimeError('Incomplete historical parent inventory')
            original=lines[0][5:].decode()
            if not SHA.fullmatch(original):raise RuntimeError('Invalid historical tree identity')
            tree=edit(original,trie,b'',oid==old)
            if not tree:raise RuntimeError('Missing shared root tree')
            updated=[b'tree '+tree.encode()]+[b'parent '+mapping[line[7:].decode()].encode() if line.startswith(b'parent ') else line for line in lines[1:]]
            new_header=b'\n'.join(updated)
            if new_header==header:mapping[oid]=oid
            else:
                # Git commit signatures cover the exact unsigned commit bytes,
                # including tree and parent IDs. Never copy stale signatures
                # onto a changed commit or fabricate a replacement signature.
                # Parse entire header blocks, including folded continuation
                # lines, so no orphaned signature data enters the new header.
                blocks=[]
                for line in updated:
                    if line.startswith(b' '):
                        if not blocks:raise RuntimeError('Malformed historical commit continuation')
                        blocks[-1].append(line)
                    else:blocks.append([line])
                retained=[]
                stripped=0
                for block in blocks:
                    field,_,value=block[0].partition(b' ')
                    if field in (b'gpgsig',b'gpgsig-sha256'):
                        stripped+=1
                        continue
                    if field==b'mergetag':
                        # Embedded annotated tag signatures cover the tagged
                        # object, not the containing merge commit. Preserve a
                        # tag only when its original parent target survives.
                        if not value.startswith(b'object '):
                            raise RuntimeError('Malformed historical merge tag')
                        tagged=value[7:].decode('ascii')
                        if not SHA.fullmatch(tagged) or tagged not in parents:
                            raise RuntimeError('Historical merge tag does not identify a merge parent')
                        if mapping[tagged]!=tagged:
                            removed_merge_tags+=1
                            continue
                    retained.extend(block)
                if stripped:
                    unsigned_commits+=1
                    removed_signatures+=stripped
                new_header=b'\n'.join(retained)
                new=self.output('hash-object','-t','commit','-w','--stdin',data=new_header+sep+body).decode().strip()
                if not SHA.fullmatch(new) or self.output('cat-file','commit',new)!=new_header+sep+body:raise RuntimeError('Shared commit integrity mismatch')
                mapping[oid]=new
            if (i+1)%100==0:note(f'{self.repo}: preserved unrelated history in {i+1}/{len(ids)} commits')
        head=mapping[old]
        if applied!=set(replacements):raise RuntimeError('Some selected shared head files were not replaced')
        if self.shared_history_contains(head,paths):raise RuntimeError('Selected image path remains in shared historical commits')
        if int(self.output('rev-list','--count',head))!=len(ids):raise RuntimeError('Shared commit topology changed unexpectedly')
        if removed_signatures or removed_merge_tags:
            note(f'{self.repo}: prepared shared rewrite: {unsigned_commits} rewritten signed commits become unsigned ({removed_signatures} signature headers removed); {removed_merge_tags} invalidated merge tags removed. Unchanged signatures retained; no replacement signatures created.')
        return head

    @staticmethod
    def transfer_bound(objects):
        return 64+sum(n+128+n//1000 for n in objects.values())

    def measure_shared_pack(self,old,commit,expected_count):
        """Count a real native Git pack without saving another large file.

        Use non-thin packs and the larger REF_DELTA representation for the
        preflight. The actual send-pack can use OFS_DELTA. The independent
        raw-object bound remains mandatory; this is an additional validation,
        not a replacement for the configured push ceiling.
        """
        stop_check()
        note(f'{self.repo}: measuring bitmap-optimized Git pack locally')
        args=[self.git,'pack-objects','--stdout','--revs','--use-bitmap-index','-q']
        count=[0];header=bytearray();errors=[]
        with tempfile.TemporaryFile() as revisions,tempfile.TemporaryFile() as stderr:
            revisions.write(('^'+old+'\n'+commit+'\n').encode());revisions.seek(0)
            proc=subprocess.Popen(args,cwd=self.cache,env=self.env,stdin=revisions,stdout=subprocess.PIPE,stderr=stderr)
            def drain():
                try:
                    with proc.stdout as stream:
                        while True:
                            chunk=stream.read(1024*1024)
                            if not chunk:break
                            if len(header)<12:header.extend(chunk[:12-len(header)])
                            count[0]+=len(chunk)
                            if count[0]>self.push_bytes:break
                except BaseException as exc:errors.append(exc)
            reader=threading.Thread(target=drain,daemon=True);reader.start()
            start=time.monotonic();last=start
            try:
                while reader.is_alive() or proc.poll() is None:
                    stop_check();now=time.monotonic()
                    if count[0]>self.push_bytes:raise OverflowError('Shared history rewrite pack exceeds configured push budget; no push performed')
                    if now-start>=1800:raise RuntimeError('Shared pack preflight timed out; no push performed')
                    if now-last>=5:
                        note(f'{self.repo}: local pack preflight · {count[0]/MIB:.1f} MiB measured · {int(now-start)}s elapsed');last=now
                    reader.join(.15)
                if count[0]>self.push_bytes:raise OverflowError('Shared history rewrite pack exceeds configured push budget; no push performed')
                if errors or proc.returncode or len(header)!=12 or header[:4]!=b'PACK' or struct.unpack('>I',header[4:8])[0] not in (2,3) or struct.unpack('>I',header[8:12])[0]!=expected_count:
                    raise RuntimeError('Bitmap pack inventory could not be verified; no push performed')
            finally:
                if proc.poll() is None:proc.kill();proc.wait()
                reader.join()
        note(f'{self.repo}: verified native pack preflight · {count[0]/MIB:.2f} MiB · {expected_count} objects (limit {self.push_bytes/MIB:.2f} MiB)')
        return count[0]

    def optimize_shared_transfer(self,old,commit,objects,previous_count):
        """Avoid resending old reachable objects across divergent histories.

        A normal negative revision walk can conservatively retain old blobs
        when no commits are shared. A reachability bitmap performs an exact
        set subtraction. Build it only in the disposable local Git cache.
        Verify the selected inventory independently before trusting it.
        """
        known=set(self.output('rev-list','--objects','--no-object-names',old).decode().splitlines())
        expected=set(objects)-known
        if not expected or not all(SHA.fullmatch(oid) for oid in known):raise RuntimeError('Incomplete old shared history inventory')
        for key,value in (('pack.useBitmaps','true'),('push.useBitmaps','true'),('push.negotiate','false'),('pack.useBitmapBoundaryTraversal','false'),('pack.allowPackReuse','false'),('pack.threads','1')):
            self.output('config',key,value)
        def bitmap_matches():
            p=self.run('rev-list','--objects','--no-object-names','--use-bitmap-index',commit,'^'+old,check=False)
            return not p.returncode and set(p.stdout.decode().splitlines())==expected
        if not bitmap_matches():
            note(f'{self.repo}: building local reachability bitmap to avoid redundant historical objects')
            # A fetched pack usually already contains the complete old graph.
            # Multi-pack-index adds only metadata rather than another pack.
            self.visible_git(('multi-pack-index','write','--bitmap'),None,False,1800)
            if not bitmap_matches():
                stop_check()
                # Older Git or loose-object caches may need an ordinary bitmap
                # repack. Do NOT delete existing packs: prepared objects from
                # a failed earlier batch might still be needed for recovery.
                p=self.visible_git(('repack','-a','-b'),None,False,1800)
                if p.returncode:raise RuntimeError('Unable to build local reachability bitmap; no push performed')
                if not bitmap_matches():
                    self.visible_git(('multi-pack-index','write','--bitmap'),None,False,1800)
                if not bitmap_matches():raise RuntimeError('Exact bitmap inventory unavailable; no push performed')
        transfer={oid:objects[oid] for oid in expected}
        bound=self.transfer_bound(transfer)
        note(f'{self.repo}: optimized shared pack inventory · {previous_count} → {len(transfer)} objects · conservative bound {bound/MIB:.2f} MiB')
        if bound>self.push_bytes:raise OverflowError('Shared history rewrite pack exceeds configured push budget; no push performed')
        self.measure_shared_pack(old,commit,len(transfer))
        return bound

    def publish(self,items):
        # Same snapshot strategy as repository_maintenance: exactly one
        # reachable commit per dedicated archive volume after every push.
        # Preserve the complete live tree, including non-catalog metadata.
        self.require_snapshot_scope()
        old=self.head
        expected_tree=self.tree(old)
        for path,mode,oid in items:
            if path not in expected_tree:raise RuntimeError('Unexpected new archive path')
            previous=expected_tree[path]
            expected_tree[path]=(mode,'blob',oid,previous[3])
        if self.shared_paths is not None:
            commit=self.rewrite_shared(items)
            if commit==old:return
        else:
            self.output('read-tree',self.head)
            records=b''.join(f'{mode} {oid}\t{path}'.encode()+b'\0' for path,mode,oid in items)
            self.output('update-index','-z','--index-info',data=records)
            tree=self.output('write-tree').decode().strip()
            commit=self.output('commit-tree',tree,'-m','Update verified private archive snapshot').decode().strip()
            if not SHA.fullmatch(commit):raise RuntimeError('Invalid local commit')
            if self.output('rev-list','--parents','-n','1',commit).decode().split()!=[commit]:raise RuntimeError('Snapshot has an unexpected parent')
        if self.tree(commit)!=expected_tree:raise RuntimeError('Snapshot changed an unexpected path or file size')
        # Inventory all objects for storage capacity. Dedicated snapshots
        # conservatively bound the full push; shared history uses its old tip
        # as a verified negotiation boundary below.
        ids=self.output('rev-list','--objects','--no-object-names',commit)
        meta=self.output('cat-file','--batch-check=%(objectname) %(objectsize)',data=ids).splitlines()
        objects={}
        for line in meta:
            parts=line.decode().split()
            if len(parts)!=2 or not SHA.fullmatch(parts[0]) or not parts[1].isdigit():raise RuntimeError('Incomplete push object inventory')
            objects[parts[0]]=int(parts[1])
        if set(objects)!={line.decode() for line in ids.splitlines()}:raise RuntimeError('Incomplete push object inventory')
        # Dedicated parentless roots retain the existing conservative full
        # snapshot bound. The shared graph retains unrelated history; the
        # advertised and lease-checked old tip proves which objects Git can
        # omit from the negotiated push. Count all objects reachable from the
        # proposed graph that are not reachable from that exact old tip.
        transfer=objects
        if self.shared_paths is not None:
            needed={line.decode() for line in self.output('rev-list','--objects','--no-object-names',commit,'^'+old).splitlines()}
            if not needed or not needed.issubset(objects):raise RuntimeError('Incomplete shared push inventory')
            transfer={oid:objects[oid] for oid in needed}
        bound=self.transfer_bound(transfer)
        optimized=False
        if bound>self.push_bytes:
            if self.shared_paths is None:raise RuntimeError('Complete snapshot exceeds configured push budget; redistribute the archive before compaction. No push performed')
            bound=self.optimize_shared_transfer(old,commit,objects,len(transfer))
            optimized=True
        new_capacity=sum(n+128+n//1000 for oid,n in objects.items() if oid not in self.known_objects)
        if self.capacity_bytes+new_capacity>=REPO_BYTES:raise RuntimeError('Snapshot would exceed conservative repository capacity estimate; no push performed')
        expected={self.branch:commit}
        # Reserve before the first write, including uncertain publication.
        with self.ledger.db:self.ledger.db.execute("INSERT OR REPLACE INTO storage_reserve VALUES (?,?,?,?)",(self.owner,self.repo,self.reported_bytes,self.capacity_bytes+new_capacity))
        for attempt in range(6):
            stop_check()
            self.ledger.push(self.repo)
            if self.refs()!=self.current_refs:raise RuntimeError('Remote refs changed; retry without overwriting changes')
            note(f'{self.repo}: pushing {len(items)} changed files in one Git pack')
            try:
                p=self.run('push',*(('--no-thin',) if optimized else ()), '--force-with-lease='+self.branch+':'+old,self.remote,commit+':'+self.branch,remote=True,check=False)
                err=p.stderr.decode(errors='replace')[-1400:]; failed=bool(p.returncode)
            except (subprocess.TimeoutExpired,OSError):
                # Ambiguous write: reconcile but NEVER replay on uncertainty.
                err='Git transport interrupted';failed=True
            throttled=failed and git_throttled(err)
            if throttled:
                retry=re.search(r'retry-after[\s:=]+(\d+)',err,re.I)
                n=self.ledger.throttle('git-push',delay=int(retry[1]) if retry else 0)
                self.ledger.wait('github')
            for delay in (0,1,2,4,8,16,32,57):
                if delay:time.sleep(delay)
                seen=self.refs()
                if seen==expected:
                    self.current_refs=expected; self.head=commit
                    actual=self.tree(commit)
                    if actual!=expected_tree:raise RuntimeError('Committed tree identity mismatch')
                    self.output('update-ref','refs/remotes/archive/'+self.branch[len('refs/heads/'):],commit)
                    self.known_objects.update(objects);self.capacity_bytes+=new_capacity
                    self.ledger.success('git-push')
                    note(f'{self.repo}: verified path-scoped shared history {commit[:12]} (unrelated history retained)' if self.shared_paths is not None else f'{self.repo}: remote root snapshot verified {commit[:12]} (one reachable commit)');return
                if seen!=self.current_refs:raise RuntimeError('Remote ref conflict; lease-protected update stopped')
                if failed and git_size_rejected(err):raise OverflowError('GitHub rejected pack size')
                # An explicitly rejected rate-limited push can be retried
                # only after cooldown AND proof that the old ref is unchanged.
                if throttled:break
                if failed and re.search(r'permission denied|authentication failed|repository not found|protected branch|non-fast-forward|403',err,re.I):raise RuntimeError('Git push refused; no retry: '+err)
            if throttled:
                if n>=6 or attempt==5:raise Paused('Repeated Git push throttling; cooldown retained')
                continue
            raise RuntimeError('Push not verified; no automatic replay: '+err)
        raise Paused('Git push retry budget exhausted')
    def process(self,rows,target):
        tree=self.tree();self.check_rows(tree,rows)
        if target is not None:
            self.require_snapshot_scope()
            measured=self.capacity(tree,rows,False)
            hard=[x for x in measured['issues'] if not x.startswith(('Historical object exceeds','Repository history exceeds','Repository exceeds conservative'))]
            if hard:raise RuntimeError('; '.join(hard))
            # A previous broken Save may have filled history. If a compacting
            # root fits within the known storage budget, repair automatically
            # before trying to upload new bytes. Never assume server-side GC.
            if self.capacity_bytes>=REPO_BYTES:raise RuntimeError('Repository capacity exhausted; cannot safely publish until provider storage is reclaimed')
            if self.has_history() and self.capacity_bytes+max((tree[r['path']][3] for r in rows),default=0)>=REPO_BYTES:
                self.publish([])
            if any(x.startswith(('Repository history exceeds','Repository exceeds conservative')) for x in measured['issues']):raise RuntimeError('Repository capacity exhausted; provider storage must be reclaimed')
        encrypted=0;done=0;changed=0;reused=0;pending=[];pending_bytes=0
        batch_bytes=min(self.push_bytes,700*MIB)
        progress_event(repo=self.repo,stage='Investigating local Git pack',total=len(rows),processed=0,checkpoint=0)
        # Keep spool on the same device and use measured raw object bytes. The
        # configured pack margin covers trees/headers and incompressible data.
        with tempfile.TemporaryDirectory(prefix='batch-',dir=self.cache) as stage,self.reader() as read:
            def flush():
                nonlocal pending,pending_bytes,changed
                if not pending:return
                stop_check()
                # Only genuinely new unique objects increase reachable storage.
                additions={oid:size for _,_,oid,_,_,size in pending if oid not in self.reachable}
                if self.capacity_bytes+sum(additions.values())>=REPO_BYTES:raise RuntimeError('New batch would exceed conservative repository capacity estimate; no push performed')
                self.write_objects(pending)
                for row,mode,oid,file,source,size in pending:self.ledger.remember(self.owner,self.repo,row,target,source,oid,size)
                def push_group(group):
                    try:self.publish([(row['path'],mode,oid) for row,mode,oid,*_ in group])
                    except OverflowError as exc:
                        if len(group)==1:raise RuntimeError(str(exc) if self.shared_paths is not None else 'Single-file pack rejected; provider limit requires manual resolution') from exc
                        # Split by measured file bytes, not merely item count.
                        total=sum(item[-1] for item in group);prefix=0;mid=1
                        for i,item in enumerate(group[:-1],1):
                            prefix+=item[-1];mid=i
                            if prefix*2>=total:break
                        note(f'{self.repo}: splitting over-budget batch into {mid} and {len(group)-mid} files')
                        push_group(group[:mid]);push_group(group[mid:])
                push_group(pending);changed+=len(pending)
                self.reachable.update(additions);self.reachable_bytes+=sum(additions.values())
                for _,_,_,f,*_ in pending:f.unlink(missing_ok=True)
                pending=[];pending_bytes=0
                progress_event(repo=self.repo,stage='Remote snapshot verified',total=len(rows),processed=done,checkpoint=done)
            for row in rows:
                stop_check()
                mode,_,oid,size=tree[row['path']]
                targets=(False,True) if target is None else (target,)
                known=None
                for flag in targets:
                    r=self.ledger.lookup(self.owner,self.repo,row,flag)
                    if r and r[1]==oid and r[2]==size:known=flag;break
                if known is not None:
                    encrypted+=int(known);reused+=1;done+=1;continue
                if target is not None:
                    prior=self.ledger.lookup(self.owner,self.repo,row,target)
                    if prior and prior[0]==oid and prior[1]!=oid and prior[2]==size and SHA.fullmatch(prior[1]) and not self.run('cat-file','-e',prior[1]+'^{blob}',check=False).returncode:
                        prepared=read(prior[1]);plain=restore_storage(prepared,row['sha'])
                        if len(prepared)==size and (prepared!=plain)==target:
                            if pending and pending_bytes+size>batch_bytes:flush()
                            f=Path(stage)/str(done);f.write_bytes(prepared)
                            pending.append((row,mode,prior[1],f,oid,size));pending_bytes+=size;encrypted+=int(target);done+=1;reused+=1;continue
                raw=read(oid);plain=restore_storage(raw,row['sha']);is_encoded=raw!=plain
                if target is None or is_encoded==target:
                    self.ledger.remember(self.owner,self.repo,row,is_encoded,oid,oid,size);encrypted+=int(is_encoded)
                else:
                    result=encode_storage(plain,row['sha']) if target else plain
                    if len(result)!=size or restore_storage(result,row['sha'])!=plain:raise RuntimeError('Storage round-trip failed')
                    if size>=OBJECT_BYTES or size>self.push_bytes:raise RuntimeError('File exceeds Git transfer guard')
                    if pending and pending_bytes+size>batch_bytes:flush()
                    new=git_oid(result);f=Path(stage)/str(done);f.write_bytes(result)
                    pending.append((row,mode,new,f,oid,size));pending_bytes+=size;encrypted+=int(target)
                done+=1
                if done%100==0:
                    note(f'{self.repo}: {done}/{len(rows)} processed locally, {reused} receipts reused')
                    progress_event(repo=self.repo,stage='Checking original hashes and preparing batch locally',total=len(rows),processed=done)
            flush()
            # Previously converted archives may already contain duplicate
            # versions in older commits. Compact even on a no-op migration.
            if target is not None and self.has_history():
                note(f'{self.repo}: scrubbing selected paths from older shared commits without changing live files' if self.shared_paths is not None else f'{self.repo}: compacting existing history without changing live files')
                try:self.publish([])
                except OverflowError as e:raise RuntimeError(str(e) if self.shared_paths is not None else 'Metadata-only snapshot exceeds push guard; no rewrite performed') from e
            if target is not None and self.has_history():raise RuntimeError('Selected image history remains reachable' if self.shared_paths is not None else 'Archive snapshot still has historical parents')
        # Verify unchanged/no-op results against the remote refs too. If a
        # concurrent writer modified the tree, do not mark the comic verified.
        if self.refs()!=self.current_refs:raise RuntimeError('Remote changed during verification')
        progress_event(repo=self.repo,stage='Repository verified',total=len(rows),processed=done,checkpoint=done)
        note(f'{self.repo}: {done} verified; {changed} changed; {reused} reused')
        return {'verified':done,'encrypted':encrypted,'changed':changed,'reused':reused}


def checked_job(path):
    job=json.loads(path.read_text(encoding='utf-8-sig'))
    if job.get('version')!=1 or job.get('mode') not in ('save','verify','audit') or not re.fullmatch(r'[a-f0-9-]{36}',str(job.get('id',''))) or not OWNER.fullmatch(str(job.get('owner',''))):raise ValueError('Invalid native Encrypt job')
    u=urlsplit(job.get('origin',''));registry=json.loads((ROOT/'.archiver_state/open_reader_registry.json').read_text(encoding='utf-8'))
    if u.scheme!='https' or u.username or u.password or u.path or u.query or u.fragment or job['origin']!=str(registry.get('worker_url','')).rstrip('/'):raise ValueError('Job origin does not match the locally registered Open Reader deployment')
    if not isinstance(job.get('jobs'),list) or not job['jobs']:raise ValueError('Empty job')
    seen=set()
    for r in job['jobs']:
        if not SLUG.fullmatch(str(r.get('slug',''))) or r['slug'] in seen or type(r.get('desired')) is not bool:raise ValueError('Invalid job comic selection')
        seen.add(r['slug'])
    return job


def execute(job,ledger,state,site=None,before_comic=lambda slug:None,before_repo=lambda repo:None,plan_fn=None,before_shared=lambda slug,files:False):
    ledger.import_browser(job);site=site or Site(job['origin'],ledger);owner=job['owner'];mode=job['mode'];plan_fn=plan_fn or plan
    if site.call('/api/encrypt/config').get('owner')!=owner:raise RuntimeError('Configured GitHub owner changed')
    blocked=[]
    for selection in job['jobs']:
        stop_check();slug=selection['slug'];target=selection['desired'] if mode=='save' else None
        # Old native jobs recorded completion while retaining history. Never
        # trust those completion flags for the new snapshot invariant.
        completion_id=job['id']+':snapshot-v1' if mode=='save' else job['id']
        if ledger.completed(completion_id,slug):note(f'QUEUE_SKIP_VERIFIED {slug}: completed in this job');continue
        before_comic(slug)
        note(f'Preparing {slug}')
        rows,fingerprint=plan_fn(site,slug,mode=='save')
        if mode=='save':site.call('/api/encrypt/state',{'slug':slug,'desired':target,'status':'pending','fingerprint':fingerprint})
        groups={}
        for row in rows:groups.setdefault(row['repo'],[]).append(row)
        encrypted=verified=0;shared_blocked=False
        for repo,files in sorted(groups.items(),key=lambda item:item[0]=='open-reader'):
            if mode=='save' and repo=='open-reader' and not before_shared(slug,files):
                shared_blocked=True;blocked.append(slug)
                note(f'{slug}: shared image history rewrite not approved; shared paths remain pending')
                continue
            before_repo(repo)
            # Cache scoped authorization in memory only; renew only near expiry.
            from datetime import datetime,timezone
            note(f'{repo}: requesting scoped Git authorization'); token=site.token(slug,repo,owner,mode=='save'); branch=token['branch']; note(f'{repo}: authorization received; opening local Git cache')
            def auth():
                nonlocal token
                expiry=datetime.fromisoformat(token['expires_at'].replace('Z','+00:00')).timestamp()
                if expiry<time.time()+120:
                    token=site.token(slug,repo,owner,mode=='save')
                    if token['branch']!=branch:raise RuntimeError('Default branch changed')
                    if datetime.fromisoformat(token['expires_at'].replace('Z','+00:00')).timestamp()<time.time()+120:raise RuntimeError('Expired repository authorization')
                return token['token']
            reported=token.get('repository_size_kib')
            if type(reported) is not int or reported<0:raise RuntimeError('GitHub repository size unavailable; refresh deployment before Save')
            cache=check_cache_path(state,owner,repo) if mode=='save' else state/'repos'/owner.lower()/repo
            had_cache=(cache/'HEAD').is_file()
            g=NativeRepo(cache,owner,repo,ledger,f'https://github.com/{owner}/{repo}.git',auth,reported_bytes=reported*1024 if reported is not None else None)
            if mode=='save':
                if repo=='open-reader':g.authorize_shared(slug,files)
                catalog=volume_fingerprint(files)
                if repo=='open-reader':catalog='shared-path-v1:'+catalog
                saved=ledger.snapshot(owner,repo,target,catalog)
                match=bool(saved and saved[0]=='refs/heads/'+branch and SHA.fullmatch(saved[1]) and g.refs()=={saved[0]:saved[1]})
                if not match and not had_cache:
                    # Older versions persisted file receipts but no repo-level
                    # checkpoint. A metadata-only probe upgrades those safely.
                    # The probe uses a separate temporary bare store.
                    match=g.receipt_only_snapshot(files,target,branch)
                    if match:ledger.remember_snapshot(owner,repo,target,catalog,g.branch,g.head)
                if match:
                    verified+=len(files);encrypted+=len(files) if target else 0
                    progress_event(repo=repo,stage='Verified remote snapshot checkpoint reused',total=len(files),processed=len(files),checkpoint=len(files))
                    note(f'{repo}: {len(files)} verified; 0 changed; {len(files)} reused (no image download)')
                    release_cache(state,owner,repo)
                    continue
            g.fetch(branch)
            note(f'{repo}: pack received; inspecting local repository objects')
            if mode=='audit':
                audit=g.capacity(g.tree(),files,False)
                if g.refs()!=g.current_refs:raise RuntimeError('Repository changed during audit')
                note(json.dumps(audit));continue
            result=g.process(files,target);encrypted+=result['encrypted'];verified+=result['verified']
            if mode=='save':
                if result['verified']!=len(files) or result['encrypted']!=(len(files) if target else 0):raise RuntimeError('Incomplete repository verification; local cache retained')
                # Commit proof and receipts before deleting downloaded objects.
                ledger.remember_snapshot(owner,repo,target,catalog,g.branch,g.head)
                release_cache(state,owner,repo)
        if shared_blocked:continue  # Keep this comic pending; other comics may proceed.
        if mode!='audit':
            # Re-read only this comic's plan to detect concurrent catalog edits.
            _,latest=plan_fn(site,slug,mode=='save')
            if latest!=fingerprint or verified!=len(rows):raise RuntimeError('Catalog changed during processing; retry')
            all_encoded=encrypted==len(rows);none=encrypted==0
            site.call('/api/encrypt/state',{'slug':slug,'desired':target if mode=='save' else all_encoded,'status':'verified' if all_encoded or none else 'mixed','fingerprint':fingerprint})
        ledger.finish(completion_id,slug)
        note(f'COMIC COMPLETE: {slug}')
    if blocked:raise RuntimeError('Dedicated archive work retained; shared history not rewritten for: '+', '.join(blocked))


def downloads_folder():
    if os.name=='nt':
        # Honor Windows' redirected Downloads known folder, if configured.
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER,r'Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') as key:
                value,_=winreg.QueryValueEx(key,'{374DE290-123F-4565-9164-39C4925E467B}')
            return Path(os.path.expandvars(value)).expanduser()
        except OSError:pass
    return Path.home()/'Downloads'


def compact_job(path=None,folder=None):
    # Do not accidentally execute Verify, Audit, or a Save that restores images.
    # Old exports did not distinguish compact from ordinary all-checked Save.
    # Accept only the newest legacy job and display its exact identity before
    # the existing explicit history-rewrite authorization prompt.
    if path is None:
        folder=folder or downloads_folder()
        candidates=sorted(folder.glob('open-reader-encrypt-job-*.json'),key=lambda p:(p.stat().st_mtime_ns,p.name),reverse=True)
        if not candidates:raise ValueError('No downloaded Encrypt job found. Click Compact checked comics in Open Reader first.')
        path=candidates[0]
    job=checked_job(path)
    if job['mode']!='save' or not all(r['desired'] is True for r in job['jobs']) or job.get('operation') not in (None,'compact-checked'):
        raise ValueError('This is not a checked-comics compaction job. Export Compact checked comics again before running compact.py.')
    note(f'COMPACTION JOB: {path.name} ({len(job["jobs"])} checked comics)')
    if job.get('operation') is None:note('Legacy job: compact and all-checked Save exports were identical. Confirm this is the downloaded job you intend to run.')
    return job


def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('job',type=Path,nargs='?');p.add_argument('--authorized',action='store_true');p.add_argument('--compact',action='store_true');a=p.parse_args(argv)
    try:
        if a.compact:
            job=compact_job(a.job)
            if job.get('operation') is None and a.authorized:raise ValueError('Legacy compaction job requires interactive confirmation; omit --authorized')
        elif a.job is None:p.error('a job file is required (or run python compact.py)')
        else:job=checked_job(a.job)
        if job['mode']=='save':note('NOTICE: Save rewrites dedicated archive default branches to parentless snapshots; prior commit history is removed from that branch. Other refs and shared repositories are not rewritten. GitHub garbage collection is provider-controlled.')
        if not a.authorized and input('Type I HAVE RIGHTS to confirm authorization (including archive history compaction for Save): ')!='I HAVE RIGHTS':return 2
        state=ROOT/'.archiver_state'/'encrypt_native';state.mkdir(parents=True,exist_ok=True)
        with exclusive(state/'job.lock'):
            ledger=Ledger(state/'state.sqlite')
            try:execute(job,ledger,state)
            finally:ledger.db.close()
        note('NATIVE ENCRYPT COMPLETE. Refresh the Encrypt route to see verified state.');return 0
    except KeyboardInterrupt:note('Stopped; local Git cache and verified receipts retained.');return 130
    except (Paused,RuntimeError,ValueError,OSError,EOFError,subprocess.TimeoutExpired,requests.RequestException) as e:note('STOPPED SAFELY: '+str(e));return 1

if __name__=='__main__':raise SystemExit(main())
